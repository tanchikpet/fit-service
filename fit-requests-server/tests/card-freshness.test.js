import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import pg from "pg";
import {setupDb} from "../src/db.js";
import {checkCardBatch,REFERENCE_CARDS,readFreshnessReport,withFreshness} from "../src/card-freshness.js";
import {dataset,filters,controlWrite,transaction,controlRecord,exportCsv,parseCsv} from "../src/kaiten-control.js";
import {exportPage} from "../src/kaiten-control-view.js";
import {readReport} from "../src/analytics.js";

const dbUrl=process.env.KAITEN_CONTROL_TEST_DATABASE_URL;
const config={spaceId:332384,kaitenBase:"https://example.kaiten.ru",kaitenToken:"test-only"};
const expected=["active","archived","archived","outside","forbidden","not_found","error","deleted"];
test("newer main sync takes precedence over an older failed address check",()=>{
 const context={checks:new Map([["1",{result:"not_found",last_attempt_at:"2026-11-01"}]]),
  dictionaries:new Map(),entries:new Set()};
 assert.equal(withFreshness({id:"1",board_id:"898832",synced_at:"2026-12-01"},context).freshness.status,"active");
});

test("addressed freshness checks update current views and keep historical data and saved snapshots", {skip:!dbUrl},async()=>{
 const admin=new pg.Pool({connectionString:dbUrl});
 const schema="freshness_test_"+process.pid;
 const url=new URL(dbUrl);
 url.searchParams.set("options","-c search_path="+schema);
 const pool=new pg.Pool({connectionString:url.href});
 const extras=["99990001","99990002","99990003"];
 const ids=[...REFERENCE_CARDS,...extras];
 const queries=[];
 const responseCount=new Map();
 try {
  await admin.query("CREATE SCHEMA "+schema);
  await setupDb(pool);
  for(const file of ["002-kaiten-enrichment.sql","003-kaiten-reliability.sql","004-kaiten-control.sql"])
   await pool.query(await readFile(new URL("../migrations/"+file,import.meta.url),"utf8"));
  for(const id of ids) await pool.query(`INSERT INTO kaiten_cards
   (id,space_id,title,board_id,column_id,lane_id,archived,data,synced_at)
   VALUES($1,332384,'Карточка',898832,5175684,2069494,$2,'{"created":"2026-11-05T00:00:00Z","condition":1}','2026-11-01')`,
   [id,id==="60197684"]);
  await pool.query(`INSERT INTO kaiten_history_loads(space_id,card_id,last_attempt_at,last_success_at,result)
   VALUES(332384,60061361,now(),now(),'loaded');
   INSERT INTO kaiten_location_events(space_id,card_id,event_id,changed_at,board_id,column_id,lane_id)
   VALUES(332384,60061361,1,'2026-11-05',898832,5175684,2069494)`);
  const snapshotId=(await transaction(pool,true,db=>controlWrite(db,config,"staff",
   new URLSearchParams({action:"snapshot",title:"14 декабря",reason:"Контроль"})))).split("=")[1];
  const original=await controlRecord(pool,"snapshots",332384,snapshotId);
  for(const [source,id] of [["boards","898832"],["columns:898832","5175684"],["lanes:898832","1114289"]]) {
   await pool.query(`INSERT INTO kaiten_dictionary_versions(space_id,source,entity_id,value,first_observed_at,last_observed_at)
    VALUES(332384,$1,$2,'{}',now(),now())`,[source,id]);
   await pool.query(`INSERT INTO kaiten_enrichment_sources(space_id,subject,source,last_success_at,last_attempt_at,result)
    VALUES(332384,'dictionary',$1,now(),now(),'ok')`,[source]);
  }
  // Other cards can point at a missing board or column as well as a missing lane.
  await pool.query("UPDATE kaiten_cards SET board_id=888888 WHERE id=99990001");
  await pool.query("UPDATE kaiten_cards SET column_id=9999 WHERE id=99990002");
  const before=await readFreshnessReport(pool,config.spaceId);
  for(const kind of ["доска","колонка","дорожка"])
   assert.ok(before.candidates.some(c=>c.freshness.missing.some(m=>m.kind===kind)));
  assert.equal(before.unconfirmed,11);
  const historyParams={from:"2026-11",to:"2026-11",board:"898832",parent:"all"};
  const asOf=new Date("2026-12-01");
  const historyBefore=await readReport(pool,config.spaceId,historyParams,asOf);
  const fetcher=async (url,options)=>{
   const id=url.pathname.split("/").at(-1);
   queries.push(id);
   assert.equal(options.method,"GET");
   assert.equal(options.headers.Authorization,"Bearer test-only");
   responseCount.set(id,(responseCount.get(id)??0)+1);
   const mode=expected[REFERENCE_CARDS.indexOf(id)]??"active";
   if(mode==="forbidden") return new Response(null,{status:403});
   if(mode==="not_found") return new Response(null,{status:404});
   if(mode==="error") return new Response(null,{status:503});
   if(mode==="active"&&id===REFERENCE_CARDS[0]&&responseCount.get(id)===1)
    return new Response(null,{status:429,headers:{"Retry-After":"1"}});
   return Response.json({id:Number(id),board_id:mode==="outside"?81234:898832,column_id:5175684,lane_id:1114289,
    condition:mode==="archived"?2:mode==="deleted"?3:1,state:1});
  };
  const delays=[];
  const run=(reference)=>checkCardBatch({pool,config,reference,fetcher,wait:async ms=>delays.push(ms)});
  assert.deepEqual(await run(true),{checked:8});
  assert.deepEqual(new Set(queries),new Set(REFERENCE_CARDS));
  assert.equal(responseCount.get(REFERENCE_CARDS[6]),3);
  assert.ok(delays.some(ms=>ms>=1000));
  const after=await readFreshnessReport(pool,config.spaceId);
  assert.deepEqual(REFERENCE_CARDS.map(id=>after.cards.find(c=>c.id===id).freshness.status),expected);
  const working=await dataset(pool,config,filters(new URLSearchParams()));
  assert.deepEqual(working.cards.map(c=>[c.id,c.lane_id]),[[REFERENCE_CARDS[0],"1114289"]]);
  assert.deepEqual(working.exportSummary,{matching:8,available:1,excludedByReason:{
   outside:1,forbidden:1,not_found:1,error:1,deleted:1,unconfirmed:2
  }});
  assert.equal(working.exportSummary.matching,
   working.exportSummary.available+Object.values(working.exportSummary.excludedByReason).reduce((a,b)=>a+b,0));
  assert.equal(parseCsv(exportCsv(working).slice(1)).length-1,working.exportSummary.available);
  const oldLane=filters(new URLSearchParams("board=898832&lane=2069494"));
  assert.deepEqual((await dataset(pool,config,oldLane)).exportSummary,{matching:6,available:0,excludedByReason:{
   outside:1,forbidden:1,not_found:1,error:1,unconfirmed:2
  }});
  const noExclusions=filters(new URLSearchParams("board=1591371"));
  const empty=await dataset(pool,config,noExclusions);
  assert.deepEqual(empty.exportSummary,{matching:0,available:0,excludedByReason:{}});
  assert.doesNotMatch(exportPage(empty,noExclusions,String,""),/Исключено из рабочей выгрузки/);
  const markup=exportPage(working,filters(new URLSearchParams()),String,"");
  assert.match(markup,/Доступно для скачивания · <strong>1/);
  assert.match(markup,/kaiten-freshness/);
  const historyAfter=await readReport(pool,config.spaceId,historyParams,asOf);
  assert.deepEqual(historyAfter.months,historyBefore.months);
  assert.equal(historyAfter.statuses.find(s=>s.status==="Карточка не найдена")?.count,1);
  assert.deepEqual((await controlRecord(pool,"snapshots",332384,snapshotId)).content,original.content);
  assert.equal((await pool.query("SELECT lane_id FROM kaiten_location_events WHERE card_id=60061361")).rows[0].lane_id,"2069494");
  queries.length=0;
  assert.deepEqual(await run(false),{checked:3});
  assert.deepEqual(queries,extras);

  // Failed recheck still retains the last confirmed location.
  await pool.query(`UPDATE kaiten_enrichment_sources SET last_attempt_at=now()-interval '2 minutes'
   WHERE source='card_freshness' AND subject=$1`,[REFERENCE_CARDS[0]]);
  await checkCardBatch({pool,config,reference:true,wait:async()=>{},
   fetcher:async()=>new Response(null,{status:404})});
  const retry=(await readFreshnessReport(pool,config.spaceId)).cards.find(c=>c.id===REFERENCE_CARDS[0]);
  assert.equal(retry.freshness.status,"not_found");
  assert.equal(retry.freshness.confirmed.lane_id,"1114289");
 } finally {
  await pool.end();
  await admin.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE");
  await admin.end();
 }
});
