import {CARD_SOURCES,runEnrichment,scheduledSourcePredicate} from "./enrichment.js";
import {refreshHistory,HISTORY_LOCK} from "./history.js";

const RUN_LOCK=332384507;
const HOUR=3600000;
const DAY=24*HOUR;
const phases={
 daily:["changed","history_changed","repair","history","authors","checklists","dictionaries","reconcile"],
 urgent:["changed","history_changed"],
 manual:["changed","history_changed","dictionaries","reconcile"],
 checklists:["checklists"],
 authors:["authors"]
};
const historyPhase=phase=>["history","history_changed","authors"].includes(phase);

export function dailySlot(now=new Date()){
 const boundary=Math.floor((now.getTime()+HOUR)/DAY)*DAY-HOUR;
 return {slot:new Date(boundary+7*HOUR).toISOString().slice(0,10),next:new Date(boundary+DAY)};
}

export function elapsedRunSeconds(row,now=new Date()){
 const end=row.finished_at??(row.outcome?.operatorPaused?
  row.outcome.operatorPausedAt??row.started_at:now);
 const historicalActive=row.outcome?.operatorPaused&&!row.outcome.operatorPausedAt&&!row.finished_at
  ? Object.values(row.outcome).reduce((sum,value)=>sum+(value?.activeMs??0),0) : null;
 const elapsed=historicalActive??(+new Date(end)-+new Date(row.started_at)-(row.outcome?.operatorPauseMs??0));
 return Math.max(0,Math.round(elapsed/1000));
}

async function captureSnapshots(db,space,ids){
 await db.query(`WITH current AS (
  SELECT c.id,jsonb_strip_nulls(jsonb_build_object(
   'owner',c.owner_id,'member_ids',c.member_ids,'due_date',COALESCE(c.data->'due_date',c.data->'due'),
   'estimate',c.estimate_raw,'estimate_unit',c.estimate_unit,'estimate_workload',c.data->'estimate_workload','type',c.data->'type_id',
   'priority',c.data->'priority','rr_priority',COALESCE(d.payload->'properties'->'id_428033',d.payload->'properties'->'428033',c.data->'properties'->'id_428033',c.data->'properties'->'428033'),
   'parents',COALESCE(d.payload->'parents_ids',c.data->'parents_ids'),
   'children',c.data->'children_ids','board',c.board_id,'column',c.column_id,'lane',c.lane_id
  )) || COALESCE(s.values,'{}') AS value
  FROM kaiten_cards c LEFT JOIN kaiten_enrichment_sources d ON d.space_id=c.space_id AND d.subject=c.id::text AND d.source='detail'
  LEFT JOIN LATERAL (
   SELECT jsonb_object_agg(source,CASE
    WHEN source='children' AND payload='[]' AND NOT EXISTS (
     SELECT FROM kaiten_enrichment_sources m WHERE m.space_id=k.space_id AND m.subject=k.subject
      AND m.source='children_confirmed' AND m.last_success_at=k.last_success_at AND m.source_version=k.source_version
    ) THEN COALESCE(c.data->'children_ids','[]')
    ELSE payload END) AS values
   FROM kaiten_enrichment_sources k WHERE space_id=c.space_id AND subject=c.id::text
     AND source IN ('members','children','blockers','checklists') AND last_success_at IS NOT NULL
  ) s ON TRUE WHERE c.space_id=$1 AND c.id=ANY($2::bigint[])
 ), changes AS (
  INSERT INTO kaiten_observed_changes(space_id,card_id,old_values,new_values)
  SELECT $1,c.id,p.value,c.value FROM current c JOIN kaiten_observed_snapshots p ON p.space_id=$1 AND p.card_id=c.id
  WHERE c.value IS DISTINCT FROM p.value
 )
 INSERT INTO kaiten_observed_snapshots(space_id,card_id,value) SELECT $1,id,value FROM current
 ON CONFLICT(space_id,card_id) DO UPDATE SET value=excluded.value
 WHERE kaiten_observed_snapshots.value IS DISTINCT FROM excluded.value`,[space,ids]);
}

async function selectCards(db,space,phase,checkpoint,limit=6){
 if (historyPhase(phase)) {
  const {rows}=await db.query(`SELECT c.id FROM kaiten_cards c
   LEFT JOIN kaiten_history_loads h ON h.space_id=c.space_id AND h.card_id=c.id
   WHERE c.space_id=$1 AND (h.last_attempt_at IS NULL OR h.last_attempt_at<$2)
    AND (h.http_status IS NULL OR h.http_status NOT IN (403,404) OR h.last_attempt_at < now()-interval '30 days')
    AND (($3 AND EXISTS (SELECT FROM kaiten_location_events e WHERE e.space_id=c.space_id AND e.card_id=c.id
                          AND e.author_id IS NULL AND e.author_checked_at IS NULL AND e.author_field_present IS DISTINCT FROM true))
     OR (NOT $3 AND (h.last_success_at IS NULL AND h.last_attempt_at IS NULL OR (h.result IN ('loaded','empty') AND c.updated_at>h.last_success_at) OR ($4 AND h.result='error')
                       OR ($4 AND h.last_success_at < now()-interval '30 days'))))
   ORDER BY h.last_attempt_at NULLS FIRST,c.id LIMIT $5`,[space,checkpoint,phase==="authors",phase==="history",limit]);
  return rows.map(row=>row.id);
 }
 const {rows}=await db.query(`SELECT c.id FROM kaiten_cards c
  CROSS JOIN unnest($4::text[]) AS k(source)
  LEFT JOIN kaiten_enrichment_sources e ON e.space_id=c.space_id AND e.subject=c.id::text AND e.source=k.source
  WHERE c.space_id=$1 AND (e.last_attempt_at IS NULL OR e.last_attempt_at<$2)
   AND ${scheduledSourcePredicate("$3::text")}
  GROUP BY c.id ORDER BY bool_or(e.last_success_at IS NOT NULL) DESC,
   min(e.last_attempt_at) NULLS FIRST,c.id LIMIT $5`,
 [space,checkpoint,phase,phase==="checklists"?["checklists"]:CARD_SOURCES,limit]);
 return rows.map(row=>row.id);
}

export function makeKaitenReliability({pool,config,blocked=()=>false,
 enabled=process.env.KAITEN_SYNC_DAILY==="true",databaseLimit=Number(process.env.KAITEN_SYNC_DATABASE_LIMIT_BYTES),fetcher=fetch,wait,now=()=>new Date(),pollMs=60000,continuationMs=1500,urgentCards=Number(process.env.KAITEN_SYNC_URGENT_CARDS)}){
 const space=config.spaceId;
 const urgentLimit=Number.isInteger(urgentCards)&&urgentCards>=6&&urgentCards<=12?urgentCards:6;
 let active;
 let timer;
 let continuation;
 let stopping=false;
 let manualContinuations=false;
 async function available(db=pool){
  const {rows:[row]}=await db.query("SELECT to_regclass('kaiten_reliability_runs') IS NOT NULL AS ready");
  return row.ready;
 }
 function scheduleFlag(row){
  return row?.outcome?.scheduleEnabled??enabled;
 }
 async function setSchedule(value){
  // Reuse the daily run row. Phase -1 denotes settings before the first run.
  await pool.query(`INSERT INTO kaiten_reliability_runs(space_id,kind,phase,started_at,finished_at,database_before,outcome)
   VALUES($1,'daily',-1,clock_timestamp(),clock_timestamp(),pg_database_size(current_database()),
    jsonb_build_object('scheduleEnabled',$2::boolean))
   ON CONFLICT(space_id,kind) DO UPDATE SET outcome=kaiten_reliability_runs.outcome
    ||jsonb_build_object('scheduleEnabled',$2::boolean)`,[space,value]);
 }
 async function status(){
  if (!await available()) return {available:false};
  const {rows:runs}=await pool.query(`SELECT *,slot::text AS slot FROM kaiten_reliability_runs
   WHERE space_id=$1 ORDER BY started_at DESC`,[space]);
  const scheduleEnabled=scheduleFlag(runs.find(row=>row.kind==="daily"));
  const visible=runs.filter(row=>row.phase!==-1);
  for (const row of visible) row.seconds=elapsedRunSeconds(row,now());
  const run=visible.find(row=>!row.finished_at)??visible[0];
  const reference=visible.find(row=>row.finished_at&&["manual","daily"].includes(row.kind))?.started_at??null;
  const counts=await queueCounts();
  return {available:true,enabled:scheduleEnabled,reference,next:scheduleEnabled?dailySlot(now()).next:null,run,runs:visible,...counts,urgentLimit,busy:!!active,
   resourceLimit:Number.isSafeInteger(databaseLimit)&&databaseLimit>0};
 }
 async function queueCounts(){
  const [changed,history,repair]=await Promise.all(["changed","history_changed","repair"].map(phase=>
   selectCards(pool,space,phase,new Date(),null).then(ids=>ids.length)));
  const {rows:[split]}=await pool.query(`WITH sources AS (
   SELECT c.id, bool_or(e.source IS NULL) AS missing, bool_or(e.last_attempt_at IS NOT NULL) AS attempted,
    bool_or(e.result IN ('ok','empty') AND e.source_version IS DISTINCT FROM COALESCE(extract(epoch FROM c.updated_at)::text,'')) AS changed
   FROM kaiten_cards c CROSS JOIN unnest($2::text[]) k(source)
   LEFT JOIN kaiten_enrichment_sources e ON e.space_id=c.space_id AND e.subject=c.id::text AND e.source=k.source
   WHERE c.space_id=$1 GROUP BY c.id
  )
  SELECT count(*) FILTER(WHERE NOT attempted)::int AS new,
   count(*) FILTER(WHERE attempted AND missing)::int AS initial,
   count(*) FILTER(WHERE attempted AND NOT missing AND changed)::int AS updated FROM sources`,[space,CARD_SOURCES]);
  return {changed,history,repair,...split};
 }
 async function pause(){
  await pool.query(`UPDATE kaiten_reliability_runs SET outcome=outcome||jsonb_build_object('operatorPaused',true,'operatorPausedAt',clock_timestamp())
   WHERE space_id=$1 AND finished_at IS NULL AND NOT COALESCE((outcome->>'operatorPaused')::boolean,false)`,[space]);
 }
 async function tick(requested=null,automatic=false){
  if (active || blocked() || stopping) return;
  active=execute(requested,automatic);
  try {
   const result=await active;
   if (timer && !stopping && result==="progress") {
    clearTimeout(continuation);
    continuation=setTimeout(()=>resume().catch(()=>{}),continuationMs);
   }
   return result;
  } finally {active=null;}
 }
 async function execute(requested,automatic){
  const lock=await pool.connect();
  let acquired=false;
  let discard=false;
  try {
   if (!await available(lock)) return "migration_required";
   acquired=(await lock.query("SELECT pg_try_advisory_lock($1) AS acquired",[RUN_LOCK])).rows[0].acquired;
   if (!acquired) return "busy";
   if (!Number.isSafeInteger(databaseLimit) || databaseLimit<=0) return "resource_limit_required";
   const {slot}=dailySlot(now());
   const {rows:runs}=await lock.query("SELECT *,slot::text AS slot FROM kaiten_reliability_runs WHERE space_id=$1",[space]);
   const previousDaily=runs.find(row=>row.kind==="daily");
   const scheduleEnabled=scheduleFlag(previousDaily);
   if (automatic&&!scheduleEnabled&&!manualContinuations) return;
   let run=runs.find(row=>!row.finished_at);
   if (run?.kind==="daily"&&!scheduleEnabled) return "schedule_off";
   if (run && requested && run.kind!==requested && requested!=="resume") return "busy";
   if (requested==="resume" && !run) return "idle";
   if (run?.outcome?.operatorPaused) {
    if (!requested) return "operator_paused";
    await lock.query(`UPDATE kaiten_reliability_runs SET outcome=(outcome-'operatorPaused'-'operatorPausedAt')
     || jsonb_build_object('operatorPauseMs', COALESCE((outcome->>'operatorPauseMs')::bigint,0)+
      GREATEST(0,extract(epoch FROM clock_timestamp()-COALESCE((outcome->>'operatorPausedAt')::timestamptz,clock_timestamp()))*1000)::bigint)
     WHERE space_id=$1 AND kind=$2`,[space,run.kind]);
   }
   if (run && !requested && ["401","403"].includes(run.outcome?.paused)) return "authorization";
   if (!run) {
    const kind=requested ?? (!scheduleEnabled?null:previousDaily?.slot!==slot?"daily":null);
    if (!kind) return;
    const {rows:[gate]}=await lock.query("SELECT pg_try_advisory_lock($1) AS free",[HISTORY_LOCK]);
    if (!gate.free) return "busy";
    await lock.query("SELECT pg_advisory_unlock($1)",[HISTORY_LOCK]);
    ({rows:[run]}=await lock.query(`INSERT INTO kaiten_reliability_runs
      (space_id,kind,slot,started_at,database_before) VALUES($1,$2,$3,clock_timestamp(),pg_database_size(current_database()))
     ON CONFLICT(space_id,kind) DO UPDATE SET slot=excluded.slot,started_at=excluded.started_at,
      phase=0,batches=0,finished_at=NULL,outcome=CASE WHEN kaiten_reliability_runs.outcome?'scheduleEnabled'
       THEN jsonb_build_object('scheduleEnabled',kaiten_reliability_runs.outcome->'scheduleEnabled') ELSE '{}'::jsonb END,requests=0,database_before=excluded.database_before,database_after=NULL
     RETURNING *`,[space,kind,slot]));
   }
   const {rows:[resources]}=await lock.query(`SELECT pg_database_size(current_database()) AS bytes,
    pg_total_relation_size('kaiten_observed_changes') + pg_total_relation_size('kaiten_observed_snapshots') AS observed_bytes,
    (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND state='active' AND pid<>pg_backend_pid()) AS active`);
   if (Number(resources.bytes)>=databaseLimit || Number(resources.active)>=5 || Number(resources.observed_bytes)>=64*1024*1024) {
    await lock.query("UPDATE kaiten_reliability_runs SET outcome=outcome||jsonb_build_object('paused','resource_limit') WHERE space_id=$1 AND kind=$2",[space,run.kind]);
    return "resource_limit";
   }
   if (Number(run.outcome?.retryAfter)>+now()) return "deferred";
   const runPhases=phases[run.kind];
   const phase=runPhases[run.phase];
   let requests=0;
   const batchStarted=performance.now();
   const countedFetch=(...args)=>{requests++;return fetcher(...args);};
   try {
    let outcome={};
    let selected=0;
    if (phase==="dictionaries") {
     outcome=await runEnrichment({pool,config,mode:phase,fetcher:countedFetch,wait,checkpoint:run.started_at,maxRequests:90,stopOnForbidden:true});
    } else {
     // Keep persisted phase numbering. Legacy checklist repair is explicit only.
     const ids=run.kind==="daily"&&phase==="checklists"?[]:
      await selectCards(lock,space,phase,run.started_at,historyPhase(phase)?12:urgentLimit);
     selected=ids.length;
     if (ids.length && historyPhase(phase)) {
      let fatal;
      let retryAfter;
      let denied=0;
      outcome=await refreshHistory({pool,config,ids,fetcher:countedFetch,wait,stopOnRateLimit:true,
       shouldStop:()=>stopping||!!fatal,onProgress:state=>{
        if ([401,429].includes(state.status) || state.status===403&&++denied>=5) {fatal=state.status;retryAfter=state.retryAfter;}
       }});
      if (fatal) throw Object.assign(new Error("History API paused"),{status:fatal,retryAfter});
     } else if (ids.length) {
      outcome=await runEnrichment({pool,config,ids,fetcher:countedFetch,wait,mode:"pending",force:phase!=="changed",
       sources:phase==="checklists"?["checklists"]:CARD_SOURCES,checkpoint:run.started_at,maxRequests:90,stopOnForbidden:true,scheduledPhase:phase});
      if (!outcome.skipped) await captureSnapshots(lock,space,ids);
     }
    }
    if (outcome.skipped) return "busy";
    if (selected) outcome.selected=selected;
    outcome.activeMs=Math.round(performance.now()-batchStarted);
    const previous=run.outcome?.[phase]??{};
    for (const key of Object.keys(outcome)) outcome[key]+=previous[key]??0;
    outcome={...previous,...outcome};
    const advance=phase==="dictionaries"||selected===0||run.batches>=(run.kind==="urgent"?0:3);
    await lock.query(`UPDATE kaiten_reliability_runs SET phase=phase+$5::int,
     batches=CASE WHEN $5::int=1 THEN 0 ELSE batches+1 END,
     requests=requests+$6, database_after=pg_database_size(current_database()),
     outcome=(outcome-'paused'-'retryAfter')||CASE WHEN outcome->>'operatorPaused'='true'
      THEN jsonb_build_object('operatorPausedAt',clock_timestamp()) ELSE '{}'::jsonb END||jsonb_build_object($2::text,COALESCE(outcome->$2::text,'{}')||$3::jsonb),
     finished_at=CASE WHEN phase=$4 AND $5::int=1 THEN clock_timestamp() END,
     last_success_at=CASE WHEN phase=$4 AND $5::int=1 AND NOT EXISTS(
      SELECT FROM jsonb_each(outcome||jsonb_build_object($2::text,$3::jsonb)) e
      WHERE COALESCE((e.value->>'error')::int,0)+COALESCE((e.value->>'forbidden')::int,0)+COALESCE((e.value->>'not_found')::int,0)>0) THEN clock_timestamp() ELSE last_success_at END
     WHERE space_id=$1 AND kind=$7`,[space,phase,JSON.stringify(outcome),runPhases.length-1,advance?1:0,requests,run.kind]);
    const finished=advance&&run.phase===runPhases.length-1;
    if (run.kind==="daily") console.info("Kaiten daily batch completed",{
     slot,phase,selected,requests,finished,errors:outcome.error??0});
    return finished?"finished":"progress";
   } catch(error){
    const reason=[401,403,429].includes(error.status)?String(error.status):error.budget?"budget":"error";
    await lock.query("UPDATE kaiten_reliability_runs SET outcome=outcome||jsonb_build_object('paused',$2::text,'retryAfter',$3::bigint), requests=requests+$5,database_after=pg_database_size(current_database()) WHERE space_id=$1 AND kind=$4",[space,reason,+now()+Math.max(60000,error.retryAfter??0),run.kind,requests]);
    if (run.kind==="daily") console.warn("Kaiten daily batch paused",{slot,phase,reason,requests});
    return reason;
   }
  } finally {
   if (acquired) {
    try {await lock.query("SELECT pg_advisory_unlock($1)",[RUN_LOCK]);}
    catch {discard=true;}
   }
   lock.release(discard);
  }
 }
 async function start(kind="manual"){
  if (!["manual","checklists","authors","resume"].includes(kind)) throw new Error("Invalid run kind");
  manualContinuations=true;
  const result=await tick(kind);
  if (!result) return "busy";
  return result;
 }
 return {status,queueCounts,pause,setSchedule,busy:()=>!!active,tick,start,
  schedule(){timer=setInterval(()=>resume().catch(()=>{}),pollMs);resume().catch(()=>{});},
  async stop(){stopping=true;clearInterval(timer);clearTimeout(continuation);await active;}
 };
 async function resume(){await tick(null,true);}
}
