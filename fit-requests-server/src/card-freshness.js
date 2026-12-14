import {apiId,makeEnrichmentApi} from "./enrichment-api.js";

export const BOARDS=["898832","1591371","1620763"];
export const REFERENCE_CARDS=["60061361","60197660","60197684","60197694","60197698","64579162","71146332","71154594"];
const LOCK=332384517;
const LIMIT=8;
const after=(a,b)=>a!=null&&(b==null||new Date(a)>new Date(b));

export async function freshnessContext(db,space) {
 const {rows:[schema]}=await db.query(`SELECT to_regclass('kaiten_enrichment_sources') IS NOT NULL
  AND to_regclass('kaiten_dictionary_versions') IS NOT NULL AS ready`);
 if(!schema.ready) return null;
 const {rows:sources}=await db.query(`SELECT subject,source,result,http_status,last_attempt_at,last_success_at,payload
  FROM kaiten_enrichment_sources WHERE space_id=$1 AND (source='card_freshness' OR
   (subject='dictionary' AND (source='boards' OR source LIKE 'columns:%' OR source LIKE 'lanes:%')))`,[space]);
 const {rows:entries}=await db.query(`SELECT source,entity_id FROM kaiten_dictionary_versions
  WHERE space_id=$1 AND replaced_at IS NULL AND (source='boards' OR source LIKE 'columns:%' OR source LIKE 'lanes:%')`,[space]);
 return {
  checks:new Map(sources.filter(x=>x.source==="card_freshness").map(x=>[x.subject,x])),
  dictionaries:new Map(sources.filter(x=>x.subject==="dictionary").map(x=>[x.source,x.last_success_at])),
  entries:new Set(entries.map(x=>x.source+"/"+x.entity_id))
 };
}

export function withFreshness(card,context) {
 if(!context) return card;
 const check=context.checks.get(String(card.id));
 const confirmed=check?.payload;
 const useConfirmed=confirmed&&after(check.last_success_at,card.synced_at);
 const current=useConfirmed?{...card,...confirmed}:card;
 if(useConfirmed&&confirmed.board_id===null) {
  // Detached archived/deleted cards still belong to the last known board for reporting.
  for(const field of ["board_id","column_id","lane_id"]) current[field]=card[field];
 }
 const lastObserved=useConfirmed?check.last_success_at:card.synced_at;
 const references=[["boards",current.board_id,"доска"],["columns:"+current.board_id,current.column_id,"колонка"],
  ["lanes:"+current.board_id,current.lane_id,"дорожка"]];
 const missing=references.filter(([source,id])=>id!=null&&context.dictionaries.get(source)&&
  !context.entries.has(source+"/"+id));
 const result=chartResult(current);
 const explicitOutsideOrDeleted=useConfirmed&&["outside","deleted"].includes(result);
 const unconfirmedReference=!explicitOutsideOrDeleted&&
  missing.some(([source])=>!useConfirmed||after(context.dictionaries.get(source),check.last_success_at));
 const failure=after(check?.last_attempt_at,lastObserved)&&check.result!=="ok"?check.result:null;
 const status=failure??(unconfirmedReference?"unconfirmed":result);
 return {...card,currentPlace:{board_id:current.board_id,column_id:current.column_id,lane_id:current.lane_id,
  subcolumn_id:current.subcolumn_id??current.data?.subcolumn_id??null,archived:current.archived,
  condition:current.condition??current.data?.condition??null,state:current.state,position_at:lastObserved},
  freshness:{status,checkedAt:check?.last_attempt_at??null,http:check?.http_status??null,
   result:check?.result??null,confirmedAt:check?.last_success_at??null,confirmed:confirmed??null,
   missing:missing.map(([,id,kind])=>({id,kind}))}};
}

function chartResult(card) {
 const condition=String(card.condition??card.data?.condition??"");
 if(condition==="3") return "deleted";
 if(condition==="2"||card.archived) return "archived";
 return !card.outsideSpace&&BOARDS.includes(String(card.board_id))?"active":"outside";
}

export const unresolved=card=>["unconfirmed","forbidden","not_found","error"].includes(card.freshness?.status);
export const exportable=card=>!unresolved(card)&&!["outside","deleted"].includes(card.freshness?.status);

function readPlacement(data,id,space) {
 const board=apiId(data?.board_id??data?.board?.id);
 const condition=Number(data?.condition);
 const cardSpace=apiId(data?.space_id??data?.board?.space_id);
 if(apiId(data?.id)!==String(id)||(!board&&![2,3].includes(condition)&&data?.archived!==true)||
   (![1,2,3].includes(condition)&&typeof data?.archived!=="boolean"))
  throw Error("Invalid card response");
 const outsideSpace=cardSpace!==null&&cardSpace!==String(space);
 return {board_id:board,column_id:apiId(data.column_id??data.column?.id),
  lane_id:apiId(data.lane_id??data.lane?.id),subcolumn_id:apiId(data.subcolumn_id),
  condition:[1,2,3].includes(condition)?condition:null,archived:condition===2||data.archived===true,
  state:data.state==null?null:String(data.state),outsideSpace};
}

export async function readFreshnessReport(db,space) {
 const context=await freshnessContext(db,space);
 if(!context) return null;
 const {rows}=await db.query(`SELECT id,title,board_id,column_id,lane_id,archived,synced_at,data->>'condition' AS condition
  FROM kaiten_cards WHERE space_id=$1 ORDER BY id`,[space]);
 const cards=rows.map(card=>withFreshness(card,context));
 const candidates=cards.filter(c=>c.freshness.missing.length||unresolved(c));
 return {cards,candidates,unconfirmed:cards.filter(unresolved).length};
}

export async function checkCardBatch({pool,config,reference=false,fetcher=fetch,wait}) {
 const db=await pool.connect();
 let locked=false;
 try {
  const {rows:[lock]}=await db.query("SELECT pg_try_advisory_lock($1) AS acquired",[LOCK]);
  if(!lock.acquired) return {busy:true};
  locked=true;
  const report=await readFreshnessReport(db,config.spaceId);
  if(!report) return {unavailable:true};
  const ids=(reference&&String(config.spaceId)==="332384"?report.cards.filter(c=>REFERENCE_CARDS.includes(c.id)):reference?[]:report.candidates)
   .filter(c=>!c.freshness.checkedAt||Date.now()-new Date(c.freshness.checkedAt)>=60000)
   .sort((a,b)=>(new Date(a.freshness.checkedAt??0))-(new Date(b.freshness.checkedAt??0)))
   .slice(0,LIMIT).map(c=>c.id);
  const signal=AbortSignal.timeout(14000);
  const api=makeEnrichmentApi({config,fetcher,wait,maxRequests:LIMIT*3,maxAttempts:3,signal});
  let checked=0;
  for(const id of ids) {
   if(signal.aborted) break;
   const started=new Date();
   let payload=null,status=null,result="ok";
   try {
    const response=await api.get("/cards/"+id,{broken_api:false});
    status=response.status;
    payload=readPlacement(response.data,id,config.spaceId);
   } catch(error) {
    status=error.status??status;
    result=status===403?"forbidden":status===404?"not_found":"error";
   }
   await db.query(`INSERT INTO kaiten_enrichment_sources
    (space_id,subject,source,payload,last_success_at,last_attempt_at,result,http_status)
    VALUES($1,$2,'card_freshness',$3::jsonb,CASE WHEN $4='ok' THEN $5::timestamptz END,$5,$4,$6)
    ON CONFLICT(space_id,subject,source) DO UPDATE SET
     payload=COALESCE(excluded.payload,kaiten_enrichment_sources.payload),
     last_success_at=COALESCE(excluded.last_success_at,kaiten_enrichment_sources.last_success_at),
     last_attempt_at=excluded.last_attempt_at,result=excluded.result,http_status=excluded.http_status
    WHERE kaiten_enrichment_sources.last_attempt_at<=excluded.last_attempt_at`,
    [config.spaceId,id,payload?JSON.stringify(payload):null,result,started,status]);
   checked++;
   if(status===401||status===429) break;
  }
  return {checked};
 } finally {
  let discard=false;
  if(locked) {
   try {await db.query("SELECT pg_advisory_unlock($1)",[LOCK]);}
   catch {discard=true;}
  }
  db.release(discard);
 }
}
