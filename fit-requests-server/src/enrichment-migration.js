import {createHash,randomBytes} from "node:crypto";
import {setupEnrichment,setupReliability} from "./db.js";
import {HISTORY_LOCK} from "./history.js";

const FREE_MIB=128;
const TTL=5*60*1000;
const reject=(message,status=409)=>Object.assign(new Error(message),{status});
const fingerprint=cookie=>createHash("sha256").update(String(cookie??"")).digest("hex");

async function schema(db){
 const {rows:[row]}=await db.query(`WITH objects AS (
  SELECT to_regclass('kaiten_location_events') AS events,to_regclass('kaiten_history_loads') AS loads
 ), added AS (
  SELECT count(*)::int AS columns,
   count(*) FILTER(WHERE NOT attnotnull AND NOT atthasdef AND
    ((attname='author_id' AND atttypid='bigint'::regtype) OR
     (attname='authors_checked_at' AND atttypid='timestamptz'::regtype)))::int AS compatible
  FROM pg_attribute,objects WHERE NOT attisdropped AND
   ((attrelid=events AND attname='author_id') OR (attrelid=loads AND attname='authors_checked_at'))
 )
 SELECT events IS NOT NULL AND loads IS NOT NULL AS "baseReady",
  COALESCE((SELECT bool_and(pg_has_role(relowner,'USAGE')) FROM pg_class WHERE oid IN (events,loads)),false)
   AND has_schema_privilege(current_schema(),'CREATE') AS permission,
  NOT current_setting('transaction_read_only')::boolean AND NOT pg_is_in_recovery() AS writable,
  added.columns + (to_regclass('kaiten_dictionary_versions') IS NOT NULL)::int +
   (to_regclass('kaiten_enrichment_sources') IS NOT NULL)::int +
   (to_regclass('kaiten_enrichment_workflow') IS NOT NULL)::int +
   (to_regclass('kaiten_dictionary_current') IS NOT NULL)::int AS existing,
  added.compatible=2 AND
   to_regclass('kaiten_dictionary_versions') IS NOT NULL AND
   to_regclass('kaiten_enrichment_sources') IS NOT NULL AND
   to_regclass('kaiten_enrichment_workflow') IS NOT NULL AND EXISTS(
    SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('kaiten_dictionary_current')
     AND indrelid=to_regclass('kaiten_dictionary_versions') AND indisvalid AND indisunique
   ) AS applied
 FROM objects,added`);
 return row;
}
async function reliabilitySchema(db){
 const preceding=await schema(db);
 const {rows:[objects]}=await db.query(`WITH added AS (
  SELECT count(*)::int AS found,count(*) FILTER(WHERE NOT attnotnull AND NOT atthasdef AND
   ((attname='author_checked_at' AND atttypid='timestamptz'::regtype) OR
    (attname='author_field_present' AND atttypid='boolean'::regtype)))::int AS compatible
  FROM pg_attribute WHERE attrelid=to_regclass('kaiten_location_events') AND NOT attisdropped
   AND attname IN ('author_checked_at','author_field_present')
 ), tables AS (
  SELECT count(*)::int AS found FROM unnest(ARRAY[
   to_regclass('kaiten_reliability_runs'),to_regclass('kaiten_observed_snapshots'),to_regclass('kaiten_observed_changes')
  ]) name WHERE name IS NOT NULL
 )
 SELECT added.found+tables.found AS existing,added.compatible=2 AND tables.found=3 AS applied FROM added,tables`);
 return {...preceding,...objects,historyReady:preceding.baseReady,baseReady:preceding.applied};
}

function requireReady(state){
 if (!state.baseReady) throw reject("Таблицы существующей истории не найдены. Миграция не выполнялась.");
 if (state.existing&&!state.applied) throw reject("Найдена частично изменённая схема. Нужна отдельная проверка.");
 if (!state.applied&&(!state.permission||!state.writable)) throw reject("Подключение PostgreSQL не может применить миграцию.");
}
export function makeEnrichmentMigration({pool,space,blocked,reliability=false}){
 const checkSchema=reliability?reliabilitySchema:schema;
 const setup=reliability?setupReliability:setupEnrichment;
 const confirmations=new Map();
 let active=false;
 async function prepare(cookie){
  const busy=active||blocked();
  if (busy&&!reliability) throw reject("Сначала дождитесь завершения текущей операции Kaiten.");
  const state=await checkSchema(pool);
  if (!reliability) requireReady(state);
  const {rows:[counts]}=state.historyReady===false ? await pool.query("SELECT pg_database_size(current_database()) AS bytes") : await pool.query(`SELECT
   (SELECT count(*)::int FROM kaiten_location_events WHERE space_id=$1) AS events,
   (SELECT count(*)::int FROM kaiten_history_loads WHERE space_id=$1 AND last_success_at IS NOT NULL) AS histories,
   pg_database_size(current_database()) AS bytes`,[space]);
  const readiness=reliability?{state, blockers:[]}:undefined;
  if (state.applied) return {applied:true,counts,readiness};
  const {rows:[availability]}=await pool.query("SELECT pg_try_advisory_xact_lock($1) AS ready",[HISTORY_LOCK]);
  if (readiness) {
   try {requireReady(state);} catch(error) {readiness.blockers.push(error.message);}
   if (busy) readiness.blockers.push("Дождитесь завершения текущей операции Kaiten.");
   if (!availability.ready) readiness.blockers.push("Загрузчик истории ещё работает.");
   const {rows:[locks]}=await pool.query(`SELECT count(*)::int AS total FROM pg_locks
    WHERE locktype='relation' AND relation=to_regclass('kaiten_location_events')
     AND pid<>pg_backend_pid()`);
   if (locks.total) readiness.blockers.push("Таблица событий сейчас занята. Повторите проверку после завершения операций.");
   if (readiness.blockers.length) return {applied:false,counts,readiness};
  } else if (!availability.ready) throw reject("Загрузчик истории ещё работает. Повторите проверку позже.");
  const now=Date.now();
  for (const [key,value] of confirmations) if (value.until<=now) confirmations.delete(key);
  const token=randomBytes(24).toString("base64url");
  confirmations.set(fingerprint(cookie),{token,until:now+TTL});
  return {applied:false,counts,token,readiness};
 }
 async function apply(cookie,token,confirmed,freeMiB){
  const session=fingerprint(cookie);
  const grant=confirmations.get(session);
  if (!confirmed||!grant||grant.until<=Date.now()||grant.token!==token)
   throw reject("Сначала пройдите проверку готовности и подтвердите миграцию.",403);
  if (active||blocked()) throw reject("Сначала дождитесь завершения текущей операции Kaiten.");
  if (reliability&&(!Number.isInteger(freeMiB)||freeMiB<FREE_MIB)) throw reject("Подтвердите минимум 128 МиБ свободного места по метрикам тома Railway.");
  confirmations.delete(session);
  active=true;
  let counts;
  const count=async db=>(await db.query(`SELECT
   (SELECT count(*)::int FROM kaiten_location_events WHERE space_id=$1) AS events,
   (SELECT count(*)::int FROM kaiten_history_loads WHERE space_id=$1 AND last_success_at IS NOT NULL) AS histories`,[space])).rows[0];
  try {
   await setup(pool,{
    before:async db=>{
     const {rows:[lock]}=await db.query("SELECT pg_try_advisory_xact_lock($1) AS ready",[HISTORY_LOCK]);
     if (!lock.ready) throw reject("Загрузчик истории уже работает. Повторите проверку позже.");
     requireReady(await checkSchema(db));
     counts=await count(db);
    },
    after:async db=>{
     const state=await checkSchema(db);
     const after=await count(db);
     if (!state.applied||after.events!==counts.events||after.histories!==counts.histories)
      throw reject("Контроль схемы или счётчиков не пройден. Миграция отменена.");
    }
   });
   return {applied:true,counts};
  } catch(error) {
   if(error.status)throw error;
   throw reject(error.code==="55P03"||error.code==="57014"?
    "PostgreSQL не освободил таблицы вовремя. Миграция отменена.": "PostgreSQL не подтвердил применение миграции. Обновите проверку готовности.");
  } finally {active=false;}
 }
 return {prepare,apply,busy:()=>active};
}

export function migrationResult({applied,counts,token,readiness},escape,reliability=false){
 const number=reliability?"003":"002";
 const route=reliability?"kaiten-reliability-migration":"enrichment-migration";
 const anchor=reliability?"kaiten-sync":"kaiten-enrichment";
 return `<main><h1>Миграция ${number}</h1>
 <section class="card"><p>${applied?`Миграция ${number} применена. Загрузка данных не запускалась.`:readiness?.blockers.length?"Проверка готовности выявила блокеры.":"Проверка готовности пройдена. Миграция добавляет поля и таблицы загрузки."}</p>
 <p>Событий истории ${escape(counts.events)}. Успешно загруженных историй ${escape(counts.histories)}.</p>
 ${readiness?`<p>Схема 002 ${readiness.state.baseReady?"готова":"не подтверждена"} · Схема 003 ${applied?"применена":readiness.state.existing?"частично присутствует":"ещё не применена"} · Размер базы ${(Number(counts.bytes)/1048576).toFixed(1)} МиБ.</p>
 <p>Необходимый запас тома — минимум ${FREE_MIB} МиБ. Проверьте свободное место в Railway. Размер базы выше показывает объём PostgreSQL без WAL и прочих файлов тома.</p>
 ${readiness.blockers.length?`<ul>${readiness.blockers.map(message=>`<li>${escape(message)}</li>`).join("")}</ul>`:""}`:""}
 ${token?`<form action="/app/analytics/${route}" method="post">
 <input type="hidden" name="token" value="${escape(token)}">
 <p><label><input type="checkbox" name="confirmed" value="yes" required> Подтверждаю применение добавочной миграции ${number}.</label></p>
 ${reliability?`<p><label>Свободно на томе PostgreSQL, МиБ <input type="number" name="free" min="${FREE_MIB}" inputmode="numeric" required></label></p>`:""}
 <button class="button" name="action" value="apply">Применить миграцию ${number}</button>
 </form><p>Подтверждение действует пять минут.</p>`:""}
 <p><a href="/app/settings/integrations#${anchor}">Вернуться к интеграциям</a></p></section></main>`;
}
