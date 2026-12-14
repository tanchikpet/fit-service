import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import pg from "pg";
import {HISTORY_LOCK} from "../src/history.js";
import {makeMigrationAdmin,migrations,controlSchemaReady} from "../src/migration-admin.js";
import {flags} from "../src/kaiten-control.js";

const database=process.env.KAITEN_CONTROL_TEST_DATABASE_URL;
const version="004", hash=migrations.at(-1).hash;
const [actor,session]=["1001","session-one"];
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test("migration readiness, confirmation, rollback, concurrency and persistent journal", {skip:!database},async()=>{
 const admin=new pg.Pool({connectionString:database});
 const schema="migration_admin_test_"+process.pid;
 const role=schema+"_reader";
 const url=new URL(database);
 url.searchParams.set("options","-c search_path="+schema);
 const pool=new pg.Pool({connectionString:url.href});
 let clock=0;
 const manager=makeMigrationAdmin({pool,now:()=>clock});
 const prepare=async(m=manager)=>(await m.prepare(actor,session,version,hash)).grant;
 const apply=(grant,m=manager)=>m.apply(actor,session,version,hash,grant.token,true);
 const view=async(m=manager)=>(await m.status()).versions.at(-1);
 try {
  await admin.query("CREATE SCHEMA "+schema);
  for(const entry of migrations.slice(0,3))
   await pool.query(await readFile(new URL("../migrations/"+entry.file,import.meta.url),"utf8"));
  assert.deepEqual((await manager.status()).versions.slice(0,3).map(x=>[x.verified,x.applied]),
   [[true,undefined],[true,undefined],[true,undefined]]);
  assert.equal((await view()).eligible,true);
  assert.equal((await flags(pool,332384)).tests.size,0);
  assert.equal(await controlSchemaReady(pool),false);
  await pool.query("CREATE TABLE kaiten_control_actions (id text)");
  assert.equal((await view()).schema,"incompatible");
  assert.equal(await controlSchemaReady(pool),false);
  await assert.rejects(prepare(),error=>error.publicCode==="preflight");
  await pool.query("DROP TABLE kaiten_control_actions; ALTER TABLE kaiten_location_events ALTER COLUMN author_id TYPE text");
  assert.equal((await view()).eligible,false);
  await pool.query("ALTER TABLE kaiten_location_events ALTER COLUMN author_id TYPE bigint USING author_id::bigint");

  await admin.query("CREATE ROLE "+role+"; GRANT USAGE ON SCHEMA "+schema+" TO "+role);
  const reader=await pool.connect();
  try {
   await reader.query("SET ROLE "+role);
   const denied=makeMigrationAdmin({pool:{connect:async()=>({query:reader.query.bind(reader),on:reader.on.bind(reader),removeListener:reader.removeListener.bind(reader),release:()=>{}})}});
   assert.equal((await view(denied)).eligible,false);
   await assert.rejects(prepare(denied),/не может изменять/);
  } finally {await reader.query("RESET ROLE");reader.release();}

  await assert.rejects(manager.prepare(actor,session,version,"tampered"),error=>error.status===400);
  await assert.rejects(manager.prepare(actor,session,"003",hash),error=>error.status===400);
  let grant=await prepare();
  await assert.rejects(manager.apply("1002",session,version,hash,grant.token,true),error=>error.status===403);
  await assert.rejects(manager.apply(actor,session,"003",hash,grant.token,true),error=>error.status===403);
  await assert.rejects(manager.apply(actor,session,version,"wrong",grant.token,true),error=>error.status===403);
  clock+=300001;
  await assert.rejects(apply(grant),error=>error.status===403);

  const guard=await pool.connect();
  try {
   await guard.query("SELECT pg_advisory_lock($1)",[HISTORY_LOCK]);
   grant=await prepare();
   await assert.rejects(apply(grant),error=>error.publicCode==="lock");
   await assert.rejects(apply(grant),error=>error.status===403);
   assert.equal(await controlSchemaReady(pool),false);
  } finally {await guard.query("SELECT pg_advisory_unlock($1)",[HISTORY_LOCK]);guard.release();}

  // Force failure after the exact DDL on a real connection. Neither schema nor its success entry may commit.
  const faultPool=sqlFault=>({
   query:pool.query.bind(pool),
   connect:async()=>{
    const client=await pool.connect();
    return {
     release:client.release.bind(client),on:client.on.bind(client),removeListener:client.removeListener.bind(client),
     async query(sql,params) {
      const result=await client.query(sql,params);
      if(sql.includes("CREATE TABLE IF NOT EXISTS kaiten_control_snapshots")) await client.query(sqlFault);
      return result;
     }
    };
   }
  });
  const failing=makeMigrationAdmin({pool:faultPool("SELECT 1/0")});
  await assert.rejects(apply(await prepare(failing),failing),error=>error.publicCode==="failed");
  assert.equal(await controlSchemaReady(pool),false);
  assert.equal((await view()).last.state,"failed");
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM fit_migration_attempts WHERE state='applied'")).rows[0].count,0);

  const timeout=makeMigrationAdmin({pool:faultPool("SET LOCAL statement_timeout='1ms'; SELECT pg_sleep(0.1)")});
  await assert.rejects(apply(await prepare(timeout),timeout),error=>error.publicCode==="timeout");
  assert.equal(await controlSchemaReady(pool),false);

  // A dropped connection rolls back the schema and leaves a detectable pending attempt.
  const disconnectPool={
   query:pool.query.bind(pool),
   connect:async()=>{
    const client=await pool.connect();
    return {
     release:client.release.bind(client),on:client.on.bind(client),removeListener:client.removeListener.bind(client),
     async query(sql,params) {
      if(!sql.includes("CREATE TABLE IF NOT EXISTS kaiten_control_snapshots")) return client.query(sql,params);
      await client.query(sql,params);
      const {rows:[row]}=await client.query("SELECT pg_backend_pid() AS pid");
      await admin.query("SELECT pg_terminate_backend($1)",[row.pid]);
      await pause(30);
      throw Error("connection interrupted");
     }
    };
   }
  };
  const disconnect=makeMigrationAdmin({pool:disconnectPool});
  await assert.rejects(apply(await prepare(disconnect),disconnect),error=>error.publicCode==="failed");
  assert.equal((await view()).last.state,"interrupted");
  assert.equal(await controlSchemaReady(pool),false);

  // Two app instances use distinct confirmations but the same database lock.
  const other=makeMigrationAdmin({pool});
  const [g1,g2]=await Promise.all([prepare(),prepare(other)]);
  const results=await Promise.allSettled([apply(g1),apply(g2,other)]);
  assert.ok(results.some(r=>r.status==="fulfilled"));
  assert.ok(results.every(r=>r.status==="fulfilled"||r.reason.publicCode==="lock"));
  const status=await view();
  assert.equal(status.applied.hash,hash);
  assert.equal(status.applied.actor,actor);
  assert.equal(await controlSchemaReady(pool),true);
  assert.deepEqual([...(await flags(pool,332384)).tests].sort(),["76987130","76997070","77025087"]);
  assert.equal(await prepare(),undefined);
  const {rows}=await pool.query("SELECT state,count(*)::int AS count FROM fit_migration_attempts GROUP BY state ORDER BY state");
  assert.deepEqual(rows,[{state:"applied",count:1},{state:"failed",count:2},{state:"interrupted",count:1}]);
 } finally {
  await pool.end();
  await admin.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE");
  await admin.query("DROP ROLE IF EXISTS "+role);
  await admin.end();
 }
});

for(const committed of [true,false]) {
 test("lost acknowledgement of migration COMMIT, persisted="+committed,{skip:!database},async()=>{
  const admin=new pg.Pool({connectionString:database});
  const schema="migration_commit_"+process.pid+(committed?"_committed":"_rolled_back");
  const url=new URL(database);
  url.searchParams.set("options","-c search_path="+schema);
  const pool=new pg.Pool({connectionString:url.href,max:1});
  try {
   await admin.query("CREATE SCHEMA "+schema);
   for(const entry of migrations.slice(0,3))
    await pool.query(await readFile(new URL("../migrations/"+entry.file,import.meta.url),"utf8"));
   await pool.query(`INSERT INTO kaiten_location_events(space_id,card_id,event_id,changed_at) VALUES(332384,123,1,now());
    INSERT INTO kaiten_history_loads(space_id,card_id,last_attempt_at,last_success_at,result) VALUES(332384,123,now(),now(),'loaded')`);
   const history=async()=>[
    (await pool.query("SELECT * FROM kaiten_location_events")).rows,
    (await pool.query("SELECT * FROM kaiten_history_loads")).rows
   ];
   const before=await history();
   let lost=false, observedCommit=false;
   const transport={
    async connect(){
     const client=await pool.connect();
     let ddl=false;
     return {
      release:client.release.bind(client),on:client.on.bind(client),removeListener:client.removeListener.bind(client),
      async query(sql,params){
       if(sql.includes("CREATE TABLE IF NOT EXISTS kaiten_control_snapshots")) {
        const result=await client.query(sql,params);
        ddl=true;
        if(!committed) await client.query(`CREATE FUNCTION pause_commit() RETURNS trigger LANGUAGE plpgsql AS
          $$BEGIN PERFORM pg_sleep(15); RETURN NEW; END$$;
         CREATE CONSTRAINT TRIGGER pause_commit AFTER UPDATE ON fit_migration_attempts
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='applied')
         EXECUTE FUNCTION pause_commit()`);
        return result;
       }
       if(sql==="COMMIT"&&ddl&&!lost) {
        lost=true;
        const {rows:[row]}=await client.query("SELECT pg_backend_pid() AS pid");
        if(committed) {
         await client.query(sql);
         await admin.query("SELECT pg_terminate_backend($1,5000)",[row.pid]);
        } else {
         const acknowledgement=client.query(sql).then(result=>({result}),error=>({error}));
         try {
          let inside=false;
          for(let i=0;i<100&&!inside;i++) {
           const {rows:[active]}=await admin.query(`SELECT query='COMMIT' AND wait_event='PgSleep' AS inside
            FROM pg_stat_activity WHERE pid=$1`,[row.pid]);
           inside=active?.inside;
           if(!inside) await pause(20);
          }
          observedCommit=inside;
         } finally {
          await admin.query("SELECT pg_terminate_backend($1,5000)",[row.pid]);
         }
         assert.ok((await acknowledgement).error);
        }
        // The migration runner does not receive a usable acknowledgement in either case.
        throw Error("migration COMMIT acknowledgement lost");
       }
       return client.query(sql,params);
      }
     };
    }
   };
   const manager=makeMigrationAdmin({pool:transport});
   const {grant}=await manager.prepare(actor,session,version,hash);
   const operation=manager.apply(actor,session,version,hash,grant.token,true);
   if(committed) await operation;
   else await assert.rejects(operation,error=>error.publicCode==="interrupted");
   assert.equal(lost,true);
   if(!committed) assert.equal(observedCommit,true,"backend was executing COMMIT");
   const retry=makeMigrationAdmin({pool}); // fresh service instance/connection
   const status=(await retry.status()).versions.at(-1);
   assert.equal(status.verified,committed);
   assert.equal(status.eligible,!committed);
   assert.equal(await controlSchemaReady(pool),committed);
   const journal=async()=>(await pool.query("SELECT state,hash,error_code FROM fit_migration_attempts ORDER BY id")).rows;
   const initial=[{state:committed?"applied":"started",hash,error_code:null}];
   assert.deepEqual(await journal(),initial);
   const next=await retry.prepare(actor,session,version,hash);
   assert.deepEqual(await journal(),initial);
   assert.deepEqual(await history(),before);
   if(committed) assert.equal(next.grant,undefined);
   else {
    await retry.apply(actor,session,version,hash,next.grant.token,true);
    assert.deepEqual(await journal(),[{state:"interrupted",hash,error_code:"interrupted"},
     {state:"applied",hash,error_code:null}]);
    assert.equal(await controlSchemaReady(pool),true);
    assert.deepEqual(await history(),before);
   }
  } finally {
   await pool.end();
   await admin.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE");
   await admin.end();
  }
 });
}
