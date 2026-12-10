import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import pg from "pg";
import {setupDb} from "../src/db.js";
import {buildReport} from "../src/analytics.js";
import {candidates,compare,controlRecord,controlWrite,csv,dataset,exportCsv,filters,flags,parseCsv,planCsv,planEntries,transaction} from "../src/kaiten-control.js";

test("CSV preserves Cyrillic and quoting and neutralizes formulas",()=>{
 const encoded=csv([["тест; \"текст\"\nстрока","\uFEFF=123","\tvalue",null]]);
 assert.equal(encoded.charCodeAt(0),0xfeff);
 assert.deepEqual(parseCsv(encoded.slice(1)),[["тест; \"текст\"\nстрока","'\uFEFF=123","'\tvalue","Нет данных"]]);
 assert.throws(()=>parseCsv('"незакрыто'),/кавычки/);
});
test("comparison exposes new, changed and missing columns without classifying deletion",()=>{
 const saved=[{source:"columns:898832",entity_id:"1",value:{title:"Старое"}},
  {source:"columns:898832",entity_id:"2",value:{title:"Убрано"}}];
 const rows=compare("898832",saved,{columns:[{id:1,title:"Новое"},{id:3,title:"Добавлено"}]});
 assert.deepEqual(rows.map(r=>r.status),["Изменилось","Новое","Отсутствует в текущем ответе"]);
 assert.equal(rows[0].stage,null);
});
test("plan matching requires the previous location, distinct times and the correct window",()=>{
 const from={board_id:"1",column_id:"2",lane_id:"3"};
 const to={board_id:"4",column_id:"5",lane_id:"6"};
 const entry={from,to};
 const plan={starts_at:"2026-01-02Z",ends_at:"2026-01-06Z"};
 const events=[{...from,changed_at:"2026-01-01Z"},{...to,changed_at:"2026-01-02Z"},
  {...from,changed_at:"2026-01-03Z"},{...to,changed_at:"2026-01-03Z"},{...to,changed_at:"2026-01-06Z"}];
 assert.deepEqual(candidates(entry,events,plan),[events[1]]);
});
test("working arrivals exclude marked events and test cards while coverage includes all cards",()=>{
 const day=new Date("2026-01-05T00:00:00Z");
 const board="898832";
 const cards=["1","2","3"].map(id=>({id,board_id:board,created:day,last_success_at:day,result:"loaded",test:id==="3"}));
 const report=buildReport({spaceId:"332384",cards,events:cards.map(c=>({card_id:c.id,board_id:board,changed_at:day,ignoreArrival:c.id==="1"})),
  filters:{from:"2026-01",to:"2026-01",board,parent:"all"},syncAt:day,now:new Date("2026-02-01Z")});
 assert.equal(report.months[0].arrivals,1);
 assert.equal(report.months[0].created,2);
 assert.equal(report.coverage.successful,3);
});

test("PostgreSQL snapshot is immutable and marks are scoped and reversible",
 {skip:!process.env.KAITEN_CONTROL_TEST_DATABASE_URL},async()=>{
 const base=process.env.KAITEN_CONTROL_TEST_DATABASE_URL;
 const admin=new pg.Pool({connectionString:base});
 const schema="kaiten_control_test_"+process.pid;
 const scoped=new URL(base);
 scoped.searchParams.set("options","-c search_path="+schema);
 const pool=new pg.Pool({connectionString:scoped.href});
 const config={spaceId:332384,kaitenBase:"https://example.kaiten.ru"};
 try {
  await admin.query("CREATE SCHEMA "+schema);
  await setupDb(pool);
  for(const name of ["001-kaiten-history.sql","002-kaiten-enrichment.sql","003-kaiten-reliability.sql","004-kaiten-control.sql","004-kaiten-control.sql"])
   await pool.query(await readFile(new URL("../migrations/"+name,import.meta.url),"utf8"));
  await pool.query(`INSERT INTO kaiten_cards(id,space_id,title,board_id,column_id,lane_id,owner_id,data)
   VALUES (123,332384,'Задача',898832,11,12,55,'{"created":"2026-01-01T00:00:00Z"}'),
          (76987130,332384,'Тест',898832,11,12,55,'{}')`);
  await pool.query(`INSERT INTO kaiten_dictionary_versions(space_id,source,entity_id,value,first_observed_at,last_observed_at)
   VALUES (332384,'boards','898832','{"title":"PM"}',now(),now()),
          (332384,'boards','1620763','{"title":"Разработка"}',now(),now()),
          (332384,'columns:898832','11','{"title":"Анализ"}',now(),now()),
          (332384,'columns:1620763','21','{"title":"Готово"}',now(),now()),
          (332384,'lanes:1620763','22','{"title":"Дорожка"}',now(),now()),
          (332384,'users','55','{"name":"Сотрудник"}',now(),now())`);
  assert.equal((await dataset(pool,config,filters(new URLSearchParams()))).cards.length,1);
  const write=(form)=>transaction(pool,true,db=>controlWrite(db,config,"10",new URLSearchParams(form)));
  const snapshotId=(await write({action:"snapshot",title:"Снимок",reason:"Проверка"})).split("=")[1];
  const snapshot=await controlRecord(pool,"snapshots",332384,snapshotId);
  assert.equal(snapshot.content.cards.length,2);
  const baseline=exportCsv(snapshot.content);
  assert.match(baseline,/Анализ/);
  assert.match(baseline,/Сотрудник/);
  const planned=planCsv(snapshot.content).split("\r\n")[0]+"\r\n123;1620763;21;22;Проверка\r\n";
  const current=await dataset(pool,config,filters(new URLSearchParams(),false));
  assert.equal(planEntries(planned,snapshot.content,current).length,1);
  assert.throws(()=>planEntries(planned+"123;1620763;21;22;Повтор\r\n",snapshot.content,current),/повтор/);
  const ns=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Novosibirsk",dateStyle:"short",timeStyle:"short"});
  const stamp=offset=>ns.format(new Date(Date.now()+offset)).replace(" ","T");
  const planId=(await write({action:"import",snapshot:snapshotId,csv:planned,starts:stamp(120000),ends:stamp(3600000)})).split("=")[1];
  await write({action:"approve",plan:planId});
  await pool.query(`UPDATE kaiten_cards SET board_id=1620763,column_id=21,lane_id=22,owner_id=56 WHERE id=123;
   UPDATE kaiten_dictionary_versions SET value='{"title":"Другое название"}' WHERE source='columns:898832';
   INSERT INTO kaiten_location_events(space_id,card_id,event_id,changed_at,board_id,column_id,lane_id)
    VALUES(332384,123,1,now(),898832,11,12),(332384,123,2,now()+interval '10 min',1620763,21,22)`);
  assert.equal(exportCsv((await controlRecord(pool,"snapshots",332384,snapshotId)).content),baseline);
  await assert.rejects(controlRecord(pool,"snapshots",333,snapshotId),error=>error.status===404);
  await write({action:"confirm",plan:planId,card:"123",event:"2"});
  assert.ok((await flags(pool,332384)).moves.has("123/2"));
  await assert.rejects(write({action:"confirm",plan:planId,card:"123",event:"2"}),/уже подтверждено/);
  await write({action:"revoke",plan:planId,card:"123",event:"2"});
  assert.equal((await flags(pool,332384)).moves.size,0);
  assert.equal((await pool.query("SELECT * FROM kaiten_location_events")).rowCount,2);
 } finally {
  await pool.end();
  await admin.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE");
  await admin.end();
 }
});
