import {BOARDS,freshnessContext,withFreshness,exportable} from "./card-freshness.js";
import {readFileSync} from "node:fs";
import {controlSchemaReady} from "./migration-admin.js";
import {makeEnrichmentApi} from "./enrichment-api.js";

export {BOARDS};
const inFlight = new Set();
const lastCompare = new Map();
const processMap = JSON.parse(readFileSync(new URL("./kaiten-process.json",import.meta.url)));
export const validId = value => /^[1-9]\d{0,17}$/.test(String(value ?? ""));
export const samePlace = (a,b) => ["board_id","column_id","lane_id"].every(key => String(a?.[key]??"") === String(b?.[key]??""));
export function invalid(message) { return Object.assign(new Error(message),{status:400}); }

export async function transaction(pool, write, action) {
 const db = await pool.connect();
 try {
  await db.query(write ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await db.query("SET LOCAL statement_timeout='15s'");
  const result = await action(db);
  await db.query("COMMIT");
  return result;
 } catch(error) {
  await db.query("ROLLBACK");
  throw error;
 } finally { db.release(); }
}

export const ready = controlSchemaReady;
export async function flags(db,space) {
 const tests = new Set();
 const moves = new Set();
 if (await ready(db)) {
  const {rows} = await db.query(`SELECT DISTINCT ON (kind,card_id,event_id) kind,card_id,event_id,enabled
   FROM kaiten_control_actions WHERE space_id=$1 ORDER BY kind,card_id,event_id,id DESC`,[space]);
  for (const row of rows) {
   if (row.kind === "move" && row.enabled) moves.add(row.card_id+"/"+row.event_id);
   if (row.kind === "test") {
    if (row.enabled) tests.add(String(row.card_id));
    else tests.delete(String(row.card_id));
   }
  }
 }
 return {tests,moves};
}
export async function dictionaries(db,space,history=false) {
 return (await db.query(`SELECT source,entity_id,value,first_observed_at,last_observed_at,replaced_at
  FROM kaiten_dictionary_versions WHERE space_id=$1 AND ($2 OR replaced_at IS NULL)
  ORDER BY source,entity_id,first_observed_at,version_id`,[space,history])).rows;
}
function index(rows) {
 return new Map(rows.map(row=>[row.source+"/"+row.entity_id,row.value]));
}
function sourceState(row,updatedAt) {
 if (!row) return {status:"не загружено",stale:false,at:null,http:null};
 const status = {empty:"подтверждено пусто",ok:"получено",field_unavailable:"недоступно",
  forbidden:"недоступно",not_found:"недоступно",error:"ошибка"}[row.result]??row.result;
 const stale = Boolean(row.last_success_at && updatedAt && new Date(row.last_success_at) < new Date(updatedAt));
 return {status:stale && row.result==="ok"?"устарело":status,stale,at:row.last_success_at,http:row.http_status};
}

export function filters(params, defaults=true) {
 const out={};
 for (const key of ["board","column","lane","type","owner"]) {
  const values=params.getAll(key);
  if(values.length>200 || values.some(id=>!validId(id) || key==="board"&&!BOARDS.includes(id))) throw invalid("Некорректный фильтр");
  out[key]=values;
 }
 if(!out.board.length) out.board=BOARDS;
 out.archive=params.get("archive")==="1";
 out.test=params.get("test")==="1";
 if (!defaults) {out.archive=true;out.test=true;out.includeUnconfirmed=true;}
 return out;
}
function cardValue(card,sources,dict,test,base) {
 const d=card.data??{};
 const payload = source=>sources[source]?.last_success_at ? sources[source].payload : undefined;
 const label = (source,id)=>dict.get(source+"/"+id)?.title??dict.get(source+"/"+id)?.name??null;
 const column=dict.get("columns:"+card.board_id+"/"+card.column_id);
 const blockers=payload("blockers");
 const active=Array.isArray(blockers)?blockers.filter(b=>b.released===false):null;
 const blockerState=sourceState(sources.blockers,card.updated_at);
 const blockerListCurrent=active!==null&&!blockerState.stale&&["получено","подтверждено пусто"].includes(blockerState.status);
 const blocked=typeof d.blocked==="boolean"?d.blocked:null;
 const blockerCount=blockerListCurrent&&blockers.every(b=>typeof b.released==="boolean")?active.length:null;
 // A current card flag and an older auxiliary snapshot can disagree.
 const consistentCount=blockerCount!==null&&(blocked===null||blocked===(blockerCount>0))?blockerCount:null;
 const roles=payload("members");
 const members=Array.isArray(roles)?roles.map(r=>r.id):card.member_ids;
 const rolesById=new Map((Array.isArray(roles)?roles:[]).map(r=>[String(r.id),r]));
 const captured=(source,fallback)=>{
  const current=payload(source);
  if(!Array.isArray(current)||current.length) return current??fallback??null;
  const proof=sources[source+"_confirmed"];
  return proof?.last_success_at && +new Date(proof.last_success_at)===+new Date(sources[source].last_success_at) &&
   proof.source_version===sources[source].source_version?current:fallback??null;
 };
 const tags=captured("tags",d.tag_ids??d.tags);
 const properties=d.properties||payload("detail")?.properties?{...d.properties,...payload("detail")?.properties}:null;
 const rr=properties?.id_428033??properties?.["428033"];
 const sub=card.currentPlace?card.subcolumn_id:d.subcolumn_id??null;
 const states=Object.fromEntries(["detail","members","tags","children","links","blockers","comments","checklists"]
  .map(source=>[source,sourceState(sources[source],card.updated_at)]));
 return {
  id:card.id,url:base+"/card/"+card.id,title:card.title,description:payload("detail")?.description??d.description??null,
  type_id:d.type_id??null,type:label("types",d.type_id),state:card.state,archived:card.archived,test,
  board_id:card.board_id,board:label("boards",card.board_id),column_id:card.column_id,column:column?.title??null,column_type:column?.type??null,
  subcolumn_id:sub,subcolumn:label("subcolumns:"+card.column_id,sub),lane_id:card.lane_id,lane:label("lanes:"+card.board_id,card.lane_id),
  owner_id:card.owner_id,owner:label("users",card.owner_id),member_ids:members,
  members:Array.isArray(members)?members.map(id=>({id,name:label("users",id),role:rolesById.get(String(id))?.type??null})):null,
  created:d.created??null,updated:card.updated_at,due:d.due_date??d.due??null,
  completed:d.completed_at??d.completed_on??null,priority:{system:d.priority??null,rr:rr??null},
  size:card.estimate_raw,unit:card.estimate_unit,size_text:card.estimate_text,tags:Array.isArray(tags)?tags.map(id=>({id,name:label("tags",id)})):null,
  properties,parents:payload("detail")?.parents_ids??d.parents_ids??null,
  children:captured("children",d.children_ids),relations:d.related_card_ids??(Array.isArray(d.related_cards)?d.related_cards.map(r=>r?.id??r):null),external_links:payload("links")??null,
  blocked:blocked??(consistentCount===null?null:consistentCount>0),
  active_blockers:blocked===false?0:consistentCount,
  blockers:blocked===false?[]:blockerListCurrent?active:null,all_blockers:blockers??null,synced_at:card.synced_at,history:card.history??null,sources:states,freshness:card.freshness
 };
}
export function snapshotCoverage(cards) {
 return {
  withoutHistory:cards.filter(c=>!c.history?.last_success_at).length,
  historyNeedsReview:cards.filter(c=>c.history?.last_success_at&&
   (!["loaded","empty"].includes(c.history.result)||new Date(c.updated)>new Date(c.history.last_attempt_at))).length,
  incompleteSources:cards.filter(c=>Object.values(c.sources).some(x=>x.stale||
   !["получено","подтверждено пусто"].includes(x.status))).length
 };
}
export async function dataset(db,config,f,cardId=null) {
 const space=config.spaceId;
 const dict=await dictionaries(db,space);
 const {tests}=await flags(db,space);
 const freshness=await freshnessContext(db,space);
 const {rows}=await db.query(`SELECT c.*,to_jsonb(h) AS history FROM kaiten_cards c
 LEFT JOIN kaiten_history_loads h ON h.space_id=c.space_id AND h.card_id=c.id
 WHERE c.space_id=$1 AND ($2::bigint IS NULL OR c.id=$2)
 ORDER BY c.id LIMIT 10001`,[space,cardId]);
 if(rows.length>10000) throw invalid("Слишком много карточек. Уточните фильтр.");
 const workingExport=!cardId&&!f.includeUnconfirmed;
 const matching=rows.map(row=>{
  const c=withFreshness(row,freshness);
  // A card outside the monitored boards is shown under its last stored location for exclusion counts.
  const outside=workingExport&&c.freshness?.status==="outside";
  return {...c,...c.currentPlace,...(outside?{board_id:row.board_id,column_id:row.column_id,lane_id:row.lane_id}:{})};
 }).filter(c=>cardId||(f.board.includes(String(c.board_id))&&
  (f.archive||!c.archived)&&(f.test||!tests.has(String(c.id)))&&
  [["column",c.column_id],["lane",c.lane_id],["type",c.data?.type_id],["owner",c.owner_id]]
  .every(([key,id])=>!f[key].length||f[key].includes(String(id)))));
 const excludedByReason={};
 const selected=workingExport?matching.filter(card=>{
  if(exportable(card)) return true;
  const reason=card.freshness.status;
  excludedByReason[reason]=(excludedByReason[reason]??0)+1;
  return false;
 }):matching;
 const exportSummary=workingExport?{matching:matching.length,available:selected.length,excludedByReason}:undefined;
 const {rows:extras}=await db.query(`SELECT source,subject,result,http_status,last_success_at,last_attempt_at,source_version,
 CASE WHEN source NOT IN ('comments','checklists') THEN payload END AS payload
 FROM kaiten_enrichment_sources WHERE space_id=$1 AND subject=ANY($2::text[])`,
  [space,selected.map(c=>String(c.id))]);
 const groups=Map.groupBy(extras,row=>row.subject);
 const lookup=index(dict);
 const cards=selected.map(c=>cardValue(c,Object.fromEntries((groups.get(String(c.id))??[]).map(s=>[s.source,s])),lookup,tests.has(String(c.id)),config.kaitenBase));
 const {rows:[sync]}=await db.query("SELECT last_success_at,last_started_at,last_error IS NOT NULL AS failed FROM kaiten_sync_state WHERE space_id=$1",[space]);
 const structure=dict.filter(r=>r.source==="boards"?f.board.includes(r.entity_id):
  /^(columns|lanes|subcolumns):/.test(r.source) && (f.board.includes(r.source.split(":")[1]) ||
   dict.some(c=>f.board.includes(c.source.split(":")[1])&&c.source.startsWith("columns:")&&r.source==="subcolumns:"+c.entity_id)));
 return {version:1,at:new Date().toISOString(),structure,timeZone:"Asia/Novosibirsk",boards:f.board,cards,dict,sync,coverage:snapshotCoverage(cards),...(exportSummary?{exportSummary}:{})};
}

export async function cardDiagnostic(db,config,id) {
 if (!validId(id)) throw invalid("Укажите ID карточки");
 const f=filters(new URLSearchParams(),false);
 const data=await dataset(db,config,f,id);
 if (!data.cards.length) throw Object.assign(new Error("Карточка не сохранена"),{status:404});
 const args=[config.spaceId,id];
 const {rows:events}=await db.query("SELECT * FROM kaiten_location_events WHERE space_id=$1 AND card_id=$2 ORDER BY changed_at,event_id LIMIT 5001",args);
 const {rows:changes}=await db.query("SELECT observed_at,event_at,old_values,new_values FROM kaiten_observed_changes WHERE space_id=$1 AND card_id=$2 ORDER BY observed_at,id LIMIT 1001",args);
 const {rows:[snapshot]}=await db.query("SELECT value FROM kaiten_observed_snapshots WHERE space_id=$1 AND card_id=$2",args);
 const dict=index(data.dict);
 const named=events.slice(0,5000).map(e=>({...e,
  board:dict.get("boards/"+e.board_id)?.title??null,column:dict.get("columns:"+e.board_id+"/"+e.column_id)?.title??null,
  lane:dict.get("lanes:"+e.board_id+"/"+e.lane_id)?.title??null,author:dict.get("users/"+e.author_id)?.name??null}));
 return {card:data.cards[0],events:named,changes:changes.slice(0,1000),snapshot:snapshot?.value??null,
  truncated:events.length>5000||changes.length>1000};
}

export function compare(board,saved,live) {
 const previous = new Map(saved.filter(row=>!row.replaced_at).map(row=>[row.source+"/"+row.entity_id,row.value]));
 const values=Object.entries(live).flatMap(([section,rows])=>rows.map(row=>{
  const id=String(row.id);
  const key=(section==="boards"?"boards":section+":"+board)+"/"+id;
  const before=previous.get(key);
  previous.delete(key);
  return {section,id,title:row.title,type:row.type??null,
   status:!before?"Новое":Object.keys(before).some(k=>Object.hasOwn(row,k)&&JSON.stringify(before[k])!==JSON.stringify(row[k]))?"Изменилось":"Совпадает",
   stage:section==="columns"?processMap.stages.find(s=>s.boardId===board&&s.columnId===id&&!s.to)?.stage??null:undefined};
 }));
 return values.concat([...previous].map(([key,value])=>({id:key,title:value.title,status:"Отсутствует в текущем ответе"})));
}

const dateFormat=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Novosibirsk",dateStyle:"short",timeStyle:"medium"});
const local=value=>value?dateFormat.format(new Date(value)):null;
const headings={
 id:"ID карточки",url:"Ссылка",title:"Название",description:"Описание",type_id:"ID типа",type:"Тип",state:"Состояние",
 archived:"Архив",test:"Тестовая",board_id:"ID доски",board:"Доска",column_id:"ID колонки",column:"Колонка",
 column_type:"Тип колонки",subcolumn_id:"ID подколонки",subcolumn:"Подколонка",lane_id:"ID дорожки",lane:"Дорожка",
 owner_id:"ID ответственного",owner:"Ответственный",member_ids:"ID участников",members:"Участники",
 created:"Создана",updated:"Обновлена",due:"Срок",completed:"Системная дата завершения Kaiten",priority:"Приоритет",
 size:"Исходный размер",unit:"Единица размера",size_text:"Размер (текст)",tags:"Метки",properties:"Пользовательские поля",
 parents:"Родители",children:"Дочерние",relations:"Связанные карточки",external_links:"Внешние ссылки",
 blocked:"Активная блокировка",active_blockers:"Число активных блокировок",blockers:"Активные блокировки (ID, причины, даты, карточки-блокеры)",
 synced_at:"Дата снимка карточки",history_at:"Последняя успешная загрузка истории",sources:"Актуальность источников",
 at:"Выгрузка сформирована (НСК)"
};
export function csv(rows) {
 return "\uFEFF"+rows.map(row=>row.map(value=>{
  let str=value==null?"Нет данных":typeof value==="object"?JSON.stringify(value):String(value);
  if (/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(str)) str="'"+str;
  return '"'+str.replaceAll('"','""')+'"';
 }).join(";")).join("\r\n")+"\r\n";
}
function exportDate(value) {
 return value!=null && Number.isFinite(Date.parse(value)) &&
  !(typeof value==="string"&&/^\d{4}-\d\d-\d\d$/.test(value))?local(value):value;
}
export function exportCsv(snapshot) {
 const keys=Object.keys(headings);
 const dates=new Set(["created","updated","due","completed","synced_at","history_at","at"]);
 return csv([Object.values(headings),...snapshot.cards.map(c=>keys.map(k=>{
  if(k==="blockers"&&Array.isArray(c.blockers)) return c.blockers.map(blocker=>
   Object.fromEntries(Object.entries(blocker).map(([key,value])=>
    [key,["created","updated","released_at"].includes(key)?exportDate(value):value])));
  if(k==="sources") return Object.fromEntries(Object.entries(c.sources).map(([source,state])=>
   [source,{...state,at:exportDate(state.at)}]));
  const value=k==="at"?snapshot.at:k==="history_at"?c.history?.last_success_at:c[k];
  return dates.has(k)?exportDate(value):value;
 }))]);
}
export const planHeaders=["ID карточки","Целевая доска ID","Целевая колонка ID","Целевая дорожка ID","Причина"];
export function planCsv(snapshot) {
 return csv([planHeaders,...snapshot.cards.map(c=>[c.id,"","","",""])]);
}
export function parseCsv(value) {
 const rows=[];
 let row=[], field="", quoted=false, closed=false;
 for(let i=0;i<value.length;i++) {
  const ch=value[i];
  if(quoted) {
   if(ch==='"' && value[i+1]==='"') {field+='"';i++;}
   else if(ch==='"') {quoted=false;closed=true;}
   else field+=ch;
  } else if(ch===';'||ch==='\n'||ch==='\r') {
   row.push(field);field="";closed=false;
   if(ch!==';') {if(ch==='\r'&&value[i+1]==='\n') i++;rows.push(row);row=[];}
  } else if(ch==='"'&&!field&&!closed) quoted=true;
  else if(closed||ch==='"') throw invalid("Неверные кавычки в CSV");
  else field+=ch;
 }
 if(quoted) throw invalid("Незакрытые кавычки в CSV");
 if(row.length||field||closed) rows.push([...row,field]);
 return rows;
}
export function planEntries(input,snapshot,current) {
 const rows=parseCsv(input.replace(/^\uFEFF/,""));
 if(JSON.stringify(rows.shift())!==JSON.stringify(planHeaders)) throw invalid("Используйте заголовки шаблона CSV");
 if(rows.length>10000) throw invalid("Слишком много строк");
 const saved=new Map(snapshot.cards.map(c=>[String(c.id),c]));
 const latest=new Map(current.cards.map(c=>[String(c.id),c]));
 const dict=index(current.dict);
 const seen=new Set(), entries=[],errors=[];
 for(const [n,row] of rows.entries()) {
  const [id,board,column,lane,reason]=row.map(v=>v.trim());
  if(row.length===5&&id&&!board&&!column&&!lane&&!reason) continue;
  let problem;
  if(row.length!==5||!id||!board||!column||!lane||!reason||reason.length>1000) problem="заполните обязательные поля";
  else if(seen.has(id)) problem="повтор карточки";
  else if(!saved.has(id)) problem="карточки нет в снимке";
  else if(!BOARDS.includes(board)||!dict.has("boards/"+board)||!dict.has("columns:"+board+"/"+column)||!dict.has("lanes:"+board+"/"+lane)) problem="целевое расположение отсутствует в справочнике доски";
  else if(!samePlace(saved.get(id),latest.get(id))) problem="текущее расположение отличается от снимка";
  const to={board_id:board,column_id:column,lane_id:lane};
  if(!problem&&samePlace(saved.get(id),to)) problem="положение не меняется";
  if(problem) errors.push("Строка "+(n+2)+": "+problem);
  else {
   const from=Object.fromEntries(["board_id","column_id","lane_id"].map(k=>[k,saved.get(id)[k]]));
   entries.push({id,from,to,reason});
  }
  seen.add(id);
 }
 if(errors.length) throw invalid(errors.slice(0,30).join("\n"));
 if(!entries.length) throw invalid("Нет заполненных строк плана");
 return entries;
}
export function candidates(entry,events,plan) {
 return events.filter((event,i)=>i>0 && new Date(events[i-1].changed_at)<new Date(event.changed_at) &&
  new Date(event.changed_at)>=new Date(plan.starts_at)&&new Date(event.changed_at)<new Date(plan.ends_at)&&
  samePlace(events[i-1],entry.from)&&samePlace(event,entry.to));
}
export async function liveCompare(db,config,board,fetcher=fetch) {
 if(!BOARDS.includes(board)) throw invalid("Выберите доску WEB");
 const key=config.spaceId+"/"+board;
 if(inFlight.has(key)||Date.now()-(lastCompare.get(key)??0)<5000) throw Object.assign(new Error("Повторите сверку через несколько секунд"),{status:429});
 inFlight.add(key);
 lastCompare.set(key,Date.now());
 try {
  const api=makeEnrichmentApi({config,fetcher,maxRequests:3,maxAttempts:1,signal:AbortSignal.timeout(16000)});
  const {data}=await api.get("/spaces/"+config.spaceId+"/boards/"+board);
  if(String(data?.id)!==board||!Array.isArray(data.columns)||!Array.isArray(data.lanes)) throw invalid("Kaiten не вернул полную структуру доски");
  const saved=(await dictionaries(db,config.spaceId)).filter(r=>r.source==="boards"&&r.entity_id===board ||
  r.source==="columns:"+board||r.source==="lanes:"+board);
  return compare(board,saved,{boards:[data],columns:data.columns,lanes:data.lanes});
 } finally {inFlight.delete(key);}
}

export async function controlRecord(db,table,space,id) {
 if(!validId(id)) throw invalid("Некорректный ID");
 const tables={snapshots:"kaiten_control_snapshots",plans:"kaiten_control_plans"};
 const {rows:[row]}=await db.query("SELECT * FROM "+tables[table]+" WHERE space_id=$1 AND id=$2",[space,id]);
 if(!row) throw Object.assign(new Error("Запись не найдена"),{status:404});
 return row;
}
export async function planEvents(db,space,plan) {
 const {rows}=await db.query(`SELECT card_id,event_id,changed_at,board_id,column_id,lane_id
 FROM kaiten_location_events WHERE space_id=$1 AND card_id=ANY($2::bigint[]) AND changed_at<$3
 ORDER BY card_id,changed_at,event_id LIMIT 50001`,[space,plan.entries.map(e=>e.id),plan.ends_at]);
 if(rows.length>50000) throw invalid("История плана слишком велика для одной проверки");
 return Map.groupBy(rows,e=>String(e.card_id));
}
function required(form,key,max) {
 const value=String(form.get(key)??"").trim();
 if(!value||value.length>max) throw invalid("Проверьте обязательные поля");
 return value;
}
function periodDate(form,key) {
 const value=required(form,key,16);
 if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) throw invalid("Укажите время по Новосибирску");
 const date=new Date(value+"+07:00");
 if(!Number.isFinite(+date)) throw invalid("Некорректная дата");
 return date;
}
export async function controlWrite(db,config,actor,form) {
 const space=config.spaceId;
 if(!await ready(db)) throw invalid("Не применена миграция 004");
 const op=form.get("action");
 if(op==="snapshot") {
  const snapshot=await dataset(db,config,filters(form,false));
  if(!snapshot.cards.length) throw invalid("В выбранных досках нет сохранённых карточек");
  const json=JSON.stringify(snapshot);
  if(Buffer.byteLength(json)>32*1024*1024) throw invalid("Выберите меньше досок для снимка");
  const {rows:[row]}=await db.query(`INSERT INTO kaiten_control_snapshots(space_id,actor,title,reason,comment,content)
   VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[space,actor,required(form,"title",200),required(form,"reason",1000),
   String(form.get("comment")??"").slice(0,2000),json]);
  return "?snapshot="+row.id;
 }
 if(op==="test") {
  const card=form.get("card");
  if(!validId(card)) throw invalid("Некорректный ID карточки");
  const {rowCount}=await db.query("SELECT 1 FROM kaiten_cards WHERE space_id=$1 AND id=$2",[space,card]);
  if(!rowCount) throw invalid("Карточка не сохранена");
  await db.query("INSERT INTO kaiten_control_actions(space_id,card_id,actor,kind,enabled) VALUES($1,$2,$3,'test',$4)",
   [space,card,actor,form.get("enabled")==="1"]);
  return "?card="+card;
 }
 if(op==="import") {
  const snapshot=await controlRecord(db,"snapshots",space,form.get("snapshot"));
  const starts=periodDate(form,"starts"),ends=periodDate(form,"ends");
  if(ends<=starts||starts<new Date(snapshot.content.at)||ends-starts>31*86400000) throw invalid("Период должен начаться после снимка и длиться не более 31 дня");
  const current=await dataset(db,config,filters(new URLSearchParams(),false));
  const entries=planEntries(form.get("csv")??"",snapshot.content,current);
  const {rows:[row]}=await db.query(`INSERT INTO kaiten_control_plans(space_id,snapshot_id,actor,starts_at,ends_at,entries)
   VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[space,snapshot.id,actor,starts,ends,JSON.stringify(entries)]);
  return "?plan="+row.id;
 }
 const plan=await controlRecord(db,"plans",space,form.get("plan"));
 if(op==="approve") {
  await db.query("UPDATE kaiten_control_plans SET approved_at=now() WHERE space_id=$1 AND id=$2 AND approved_at IS NULL",[space,plan.id]);
 } else if(op==="confirm"||op==="revoke") {
  const card=form.get("card"),event=form.get("event");
  const entry=plan.entries.find(e=>e.id===card);
  if(!plan.approved_at||!entry||!validId(event)) throw invalid("Выберите событие согласованного плана");
  const {rows:[previous]}=await db.query(`SELECT enabled,plan_id FROM kaiten_control_actions
   WHERE space_id=$1 AND card_id=$2 AND event_id=$3 AND kind='move' ORDER BY id DESC LIMIT 1`,[space,card,event]);
  if(op==="confirm") {
   if(previous?.enabled) throw invalid("Событие уже подтверждено");
   const history=await planEvents(db,space,plan);
   if(!candidates(entry,history.get(card)??[],plan).some(e=>String(e.event_id)===event)) throw invalid("Событие не соответствует плану");
  } else if(!previous?.enabled||String(previous.plan_id)!==String(plan.id)) throw invalid("Нет подтверждения для отмены");
  await db.query(`INSERT INTO kaiten_control_actions(space_id,card_id,actor,kind,enabled,event_id,plan_id)
   VALUES($1,$2,$3,'move',$4,$5,$6)`,[space,card,actor,op==="confirm",event,plan.id]);
 } else throw invalid("Неизвестная операция");
 return "?plan="+plan.id;
}

export async function overview(db,space) {
 const {rows:[stats]}=await db.query(`SELECT
  (SELECT count(*) FROM kaiten_cards WHERE space_id=$1) AS cards,
  (SELECT count(*) FROM kaiten_history_loads WHERE space_id=$1 AND last_success_at IS NOT NULL) AS histories,
  (SELECT count(*) FROM kaiten_location_events WHERE space_id=$1) AS events,
  (SELECT count(*) FROM kaiten_dictionary_versions WHERE space_id=$1) AS versions,
  (SELECT count(*) FROM kaiten_observed_snapshots WHERE space_id=$1) AS observed,
  (SELECT count(*) FROM kaiten_observed_changes WHERE space_id=$1) AS changes,
  (SELECT last_success_at FROM kaiten_sync_state WHERE space_id=$1) AS main,
  (SELECT last_success_at FROM kaiten_reliability_runs WHERE space_id=$1 AND kind='daily') AS daily`,[space]);
 const {rows:sources}=await db.query(`SELECT source,result,count(*) AS count,max(last_success_at) AS last_success
  FROM kaiten_enrichment_sources WHERE space_id=$1 GROUP BY source,result ORDER BY source,result`,[space]);
 return {stats,sources};
}
