import {createHash, randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import {isDeepStrictEqual} from "node:util";
import {HISTORY_LOCK} from "./history.js";

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const manifest = JSON.parse(read("./migration-schema.json"));
const catalog = read("./migration-catalog.sql");
const journal = read("./migration-journal.sql");
const sha = value => createHash("sha256").update(value).digest("hex");
const journalName = "fit_migration_attempts";
const seedIds = ["76987130", "76997070", "77025087"];

export const migrations = [
 {version:"001", title:"История Kaiten", file:"001-kaiten-history.sql", hash:"34a20a5cd66fdd1d4ec81e856c5e45f83c3c81d4ba778c902e803bbcb1484e95", after:[]},
 {version:"002", title:"Дополнительные источники", file:"002-kaiten-enrichment.sql", hash:"675b043859c7547c69a77f1e259d0d6023802e2078474961808d4f50213b64a9", after:["001"]},
 {version:"003", title:"Надёжность синхронизации", file:"003-kaiten-reliability.sql", hash:"f4cb15185420e7d41ce806d70e0226a1e4fe6e70c23f36e411f810c069ea2d8d", after:["001","002"]},
 {version:"004", title:"Контрольные снимки и административные перемещения", file:"004-kaiten-control.sql", hash:"ba77a044e61fda641618f68166ed777f634920684ac121dc2ae31aa68d30cefe", after:["001","002","003"], managed:true, wrapped:true, verifyData:verifySeeds}
].map(entry=>Object.freeze(entry));
Object.freeze(migrations);
const legacyColumns = {
 "002":{kaiten_location_events:[["author_id","bigint",false,"",null]],
  kaiten_history_loads:[["authors_checked_at","timestamp with time zone",false,"",null]]},
 "003":{kaiten_location_events:[["author_checked_at","timestamp with time zone",false,"",null],
  ["author_field_present","boolean",false,"",null]]}
};

const includes = (actual, expected) => expected.every(want=>actual.some(have=>isDeepStrictEqual(have,want)));
function matches(actual,want,exact) {
 if (!actual || actual.kind!==want.kind) return false;
 return ["columns","constraints","indexes"].every(key=>
  includes(actual[key],want[key]) && (!exact || actual[key].length===want[key].length));
}

async function inspectRelations(db,names) {
 const {rows}=await db.query(catalog,[names]);
 return new Map(rows.map(row=>[row.name,row]));
}

function verifyGroup(rows,version) {
 const expected=manifest[version];
 const common=Object.entries(legacyColumns[version]??{});
 if (expected.every(want=>matches(rows.get(want.name),want,version==="004"||version==="journal")) &&
     common.every(([name,columns])=>includes(rows.get(name)?.columns??[],columns))) return "verified";
 const any=expected.some(want=>rows.has(want.name)) ||
  common.some(([name,columns])=>columns.some(column=>rows.get(name)?.columns.some(have=>have[0]===column[0])));
 return any?"incompatible":"missing";
}

async function verifySeeds(db) {
 const {rows:[row]}=await db.query(`SELECT count(DISTINCT card_id)::int AS total
  FROM kaiten_control_actions WHERE space_id=332384 AND kind='test' AND enabled
  AND actor='migration:004' AND card_id=ANY($1::bigint[])`,[seedIds]);
 return row.total===seedIds.length;
}

export async function controlSchemaReady(db) {
 const rows=await inspectRelations(db,manifest["004"].map(row=>row.name));
 return verifyGroup(rows,"004")==="verified" && await verifySeeds(db);
}

const fixedError=(code,message,status=409)=>Object.assign(new Error(message),{publicCode:code,status});
const errorMessages={
 lock:"Миграция или загрузчик истории уже выполняется.",
 timeout:"Истекло время ожидания PostgreSQL. Проверьте состояние перед повтором.",
 permission:"Роль приложения не может изменять целевую схему или журнал.",
 failed:"PostgreSQL не подтвердил миграцию. Проверьте состояние перед повтором.",
 interrupted:"Предыдущая попытка прервалась до подтверждения результата."
};
function publicError(error) {
 if (error.publicCode) return error;
 const code=["55P03","57014"].includes(error.code)?"timeout":error.code==="42501"?"permission":"failed";
 return fixedError(code,errorMessages[code]);
}

async function migrationStatus(db) {
 const rows=await inspectRelations(db,Object.values(manifest).flatMap(group=>group.map(r=>r.name)));
 const journalState=verifyGroup(rows,"journal");
 const {rows:[permissions]}=await db.query(`SELECT
  COALESCE(has_schema_privilege(current_schema(),'USAGE') AND has_schema_privilege(current_schema(),'CREATE'),false) AS "canCreate",
  NOT pg_is_in_recovery() AND NOT current_setting('default_transaction_read_only')::boolean AS writable,
  CASE WHEN to_regclass('fit_migration_attempts') IS NULL THEN true
   ELSE has_table_privilege(to_regclass('fit_migration_attempts'),'SELECT')
    AND has_table_privilege(to_regclass('fit_migration_attempts'),'INSERT')
    AND has_table_privilege(to_regclass('fit_migration_attempts'),'UPDATE') END AS "canUseJournal"`);
 const attempts=journalState==="verified" && permissions.canUseJournal ?
  (await db.query(`SELECT DISTINCT ON (version,state='applied') version,hash,actor,state,started_at,finished_at,error_code
   FROM fit_migration_attempts ORDER BY version,(state='applied'),id DESC`)).rows : [];
 const versions=[];
 for(const entry of migrations) {
  let state=verifyGroup(rows,entry.version);
  if(entry.verifyData&&state==="verified"&&!await entry.verifyData(db)) state="incompatible";
  const applied=attempts.find(r=>r.version===entry.version&&r.state==="applied");
  const last=attempts.find(r=>r.version===entry.version&&r.state!=="applied");
  let fileOK=false;
  try {fileOK=sha(read("../migrations/"+entry.file))===entry.hash;} catch {}
  const blockers=[];
  if(!fileOK) blockers.push("Файл отсутствует или контрольная сумма отличается.");
  if(state==="incompatible" || applied&&state!=="verified") blockers.push("Схема частичная или несовместимая.");
  if(applied && applied.hash!==entry.hash) blockers.push("Контрольная сумма в журнале отличается.");
  if(entry.after.some(number=>!versions.find(r=>r.version===number)?.verified)) blockers.push("Предыдущие миграции требуют проверки.");
  const verified=state==="verified"&&!blockers.length;
  if(entry.managed&&state==="missing"){
   if(!permissions.canCreate||!permissions.canUseJournal||!permissions.writable) blockers.push(errorMessages.permission);
   if(journalState==="incompatible") blockers.push("Схема журнала несовместима.");
  }
  versions.push({version:entry.version,title:entry.title,hash:entry.hash,after:entry.after,managed:entry.managed,schema:state,verified,applied:verified?applied:null,last,blockers,
   eligible:entry.managed&&state==="missing"&&!blockers.length});
 }
 return {versions,journalState};
}

async function readStatus(pool) {
 const db=await pool.connect();
 let discard=false, locked=false;
 const connectionLost=()=>{discard=true;};
 db.on("error",connectionLost);
 try {
  // Take the guard before PostgreSQL establishes the snapshot used to read the outcome.
  const {rows:[lock]}=await db.query("SELECT pg_try_advisory_lock_shared($1) AS acquired",[HISTORY_LOCK]);
  locked=lock.acquired;
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await db.query("SET LOCAL statement_timeout='10s'");
  const status=await migrationStatus(db);
  for(const entry of status.versions) {
   if(!entry.eligible||entry.last?.state!=="started") continue;
   if(lock.acquired) entry.last={...entry.last,state:"interrupted",error_code:"interrupted"};
   else {
    entry.eligible=false;
    entry.blockers.push("Дождитесь подтверждения результата предыдущей попытки.");
   }
  }
  await db.query("COMMIT");
  return status;
 } catch(error) {
  try {await db.query("ROLLBACK");} catch {discard=true;}
  throw error;
 } finally {
  if(locked&&!discard) {
   try {await db.query("SELECT pg_advisory_unlock_shared($1)",[HISTORY_LOCK]);}
   catch {discard=true;}
  }
  db.removeListener("error",connectionLost);
  db.release(discard);
 }
}

function transactionBody(sql) {
 // Only the pinned migration is eligible. Its outer transaction is owned by the runner.
 const wrapper=/^BEGIN;\s*([\s\S]+?)\s*COMMIT;\s*$/;
 const match=wrapper.exec(sql);
 if(!match) throw fixedError("format","Формат транзакции миграции не поддерживается.");
 return match[1];
}

export function makeMigrationAdmin({pool, now=()=>Date.now(), busy=()=>false}) {
 const tokens=new Map();
 const key=(actor,session)=>sha(JSON.stringify([actor,session]));
 function pick(status,version,hash) {
  const entry=status.versions.find(r=>r.version===version&&r.managed);
  if(!entry||entry.hash!==hash) throw fixedError("version","Версия или контрольная сумма не совпадает.",400);
  if(!entry.eligible&&!entry.verified)
   throw fixedError("preflight",entry.blockers.join(" ")||"Миграция недоступна.");
  return entry;
 }
 async function prepare(actor,session,version,hash) {
  const status=await readStatus(pool);
  const entry=pick(status,version,hash);
  if(entry.verified) return {status};
  const timestamp=now();
  for(const [id,grant] of tokens) if(grant.until<=timestamp) tokens.delete(id);
  const token=randomBytes(32).toString("base64url");
  tokens.set(key(actor,session),{version,hash,token,until:timestamp+300000});
  return {status,grant:{version,hash,token}};
 }
 async function apply(actor,session,version,hash,token,confirmed) {
  const id=key(actor,session);
  const grant=tokens.get(id);
  if(!confirmed || !grant || grant.until<=now() || grant.version!==version || grant.hash!==hash || grant.token!==token)
   throw fixedError("confirmation","Повторите проверку готовности и подтвердите миграцию.",403);
  tokens.delete(id);
  if(busy()) throw fixedError("lock",errorMessages.lock);
  const db=await pool.connect();
  let locked=false, attempt=null, discard=false, committing=false;
  const connectionLost=()=>{discard=true;};
  db.on("error",connectionLost);
  try {
   const {rows:[lock]}=await db.query("SELECT pg_try_advisory_lock($1) AS acquired",[HISTORY_LOCK]);
   if(!lock.acquired) throw fixedError("lock",errorMessages.lock);
   locked=true;
   const current=await migrationStatus(db);
   if(pick(current,version,hash).verified) return;
   const entry=migrations.find(row=>row.version===version);
   const sql=read("../migrations/"+entry.file);
   if(sha(sql)!==entry.hash) throw fixedError("hash","Контрольная сумма файла изменилась.");
   const body=entry.wrapped?transactionBody(sql):sql;

   // Persist the attempt first. Commit the success marker together with the schema.
   await db.query("BEGIN");
   await db.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='10s'");
   if(current.journalState==="missing") await db.query(journal);
   await db.query(`UPDATE fit_migration_attempts SET state='interrupted',finished_at=clock_timestamp(),error_code='interrupted'
    WHERE version=$1 AND state='started'`,[version]);
   const {rows:[created]}=await db.query(`INSERT INTO fit_migration_attempts(version,hash,actor,state)
    VALUES($1,$2,$3,'started') RETURNING id`,[version,hash,actor]);
   committing=true;
   await db.query("COMMIT");
   committing=false;
   attempt=created.id;

   await db.query("BEGIN");
   await db.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='10s'");
   if(!pick(await migrationStatus(db),version,hash).eligible) throw fixedError("preflight","Состояние схемы изменилось.");
   await db.query(body);
   if(!pick(await migrationStatus(db),version,hash).verified) throw fixedError("postcheck","Проверка схемы или контрольных данных не пройдена.");
   const {rowCount}=await db.query(`UPDATE fit_migration_attempts SET state='applied',finished_at=clock_timestamp()
    WHERE id=$1 AND state='started'`,[attempt]);
   if(rowCount!==1) throw fixedError("journal","Журнал миграции не подтверждён.");
   committing=true;
   await db.query("COMMIT");
   committing=false;
  } catch(error) {
   if(committing) {
    // COMMIT may have completed even when the connection returns no acknowledgement.
    discard=true;
   } else {
    const safe=publicError(error);
    try {
     await db.query("ROLLBACK");
     if(attempt) await db.query(`UPDATE fit_migration_attempts SET state='failed',finished_at=clock_timestamp(),error_code=$2
      WHERE id=$1 AND state='started'`,[attempt,safe.publicCode]);
    } catch {discard=true;}
    throw safe;
   }
  } finally {
   if(locked&&!discard) {
    try {await db.query("SELECT pg_advisory_unlock($1)",[HISTORY_LOCK]);}
    catch {discard=true;}
   }
   db.removeListener("error",connectionLost);
   db.release(discard);
  }
  if(committing) {
   const recovered=await readStatus(pool).catch(()=>null);
   const entry=recovered?.versions.find(row=>row.version===version);
   if(entry?.applied?.hash===hash) return;
   if(entry?.eligible && entry.last?.state==="interrupted")
    throw fixedError("interrupted","Транзакция не сохранилась. Пройдите проверку готовности перед новой попыткой.");
   throw fixedError("commit_unknown","Подтверждение COMMIT не получено. Проверьте схему и журнал перед повтором.");
  }
 }
 return {status:()=>readStatus(pool),prepare,apply};
}

export function describeAttempt(attempt) {
 if(!attempt) return "";
 return errorMessages[attempt.error_code]??(attempt.state==="started"?
  "Запуск зарегистрирован. Если он прервался, повторная проверка и запуск уточнят состояние.":"");
}
