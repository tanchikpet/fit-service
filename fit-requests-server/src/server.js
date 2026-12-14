import {readFreshnessReport,checkCardBatch,freshnessContext,withFreshness,exportable} from "./card-freshness.js";
import {freshnessPage,freshnessPath} from "./card-freshness-view.js";
import {makeMigrationAdmin} from "./migration-admin.js";
import {migrationPage,migrationPath} from "./migration-admin-view.js";
import * as control from "./kaiten-control.js";
import * as controlView from "./kaiten-control-view.js";
import {appHeader,settingsNav} from "./navigation.js";
import {migrateFormCatalog,publicCatalog,adminCatalog,manageCatalog} from "./form-catalog.js";
import http from "node:http";
import {readFile} from "node:fs/promises";
import {timingSafeEqual} from "node:crypto";
import {loadConfig} from "./config.js";
import {makeDb,setupDb} from "./db.js";
import {makeSync} from "./sync.js";
import {initAuth,telegramAuth} from "./auth.js";
import {initBotAuth,makeBotLogin} from "./bot-login.js";
import {initRequests,deleteRequest,listRequests,createRequest,updateRequest,importRequests,searchKaitenCards,updateKaitenParent,getKaitenParentId} from "./requests.js";
import {initCardCreation,boardCandidates,boardDetails,createParentCard,fixedPmDestination} from "./kaiten-create.js";
import {initRegistry,registrySnapshot,saveRegistry,dismissCandidate,restoreCandidate,makeRegistryMonitor} from "./registry.js";
import {readReport,reportFilters} from "./analytics.js";
import {analyticsPage,analyticsWorkbook} from "./analytics-view.js";
import {historyAccess,makeHistoryAdmin} from "./history-admin.js";
import {historyAdminPanel} from "./history-admin-view.js";
import {makeDiagnostics} from "./kaiten-diagnostics.js";
import {diagnosticsPanel,diagnosticsWorkbook} from "./kaiten-diagnostics-view.js";
import {inspectKaitenIncident} from "./kaiten-incident.js";
import {makeKaitenReliability} from "./kaiten-reliability.js";
import {readKaitenCoverage} from "./kaiten-coverage.js";
import {reliabilityPanel} from "./kaiten-reliability-view.js";
import {makeEnrichmentAdmin} from "./enrichment-admin.js";
import {enrichmentAdminPanel} from "./enrichment-admin-view.js";
import {targetedActivityPanel} from "./kaiten-targeted-view.js";
import {makeEnrichmentMigration,migrationResult} from "./enrichment-migration.js";
const config=loadConfig();const pool=makeDb(config.databaseUrl);
await setupDb(pool);
await initAuth(pool);
await initBotAuth(pool);
await initRequests(pool);
await migrateFormCatalog(pool);
await initCardCreation(pool);
await initRegistry(pool);
const registryMonitor=makeRegistryMonitor(pool);
registryMonitor.start();
const sync=makeSync({pool,config});
const auth=telegramAuth({pool});
const historyAdmin=makeHistoryAdmin({pool,config});
const diagnostics=makeDiagnostics({pool,config});
const enrichment=makeEnrichmentAdmin({pool,config,blocked:()=>incidentRunning||historyAdmin.busy()||diagnostics.status().running||enrichmentMigration.busy()||reliability.busy()||reliabilityMigration.busy()});
const enrichmentMigration=makeEnrichmentMigration({pool,space:config.spaceId,
 blocked:()=>incidentRunning||historyAdmin.busy()||diagnostics.status().running||enrichment.busy()});
const reliability=makeKaitenReliability({pool,config,
 blocked:()=>incidentRunning||historyAdmin.busy()||diagnostics.status().running||enrichment.busy()||enrichmentMigration.busy()||reliabilityMigration.busy()});
const reliabilityMigration=makeEnrichmentMigration({pool,space:config.spaceId,reliability:true,
 blocked:()=>incidentRunning||historyAdmin.busy()||diagnostics.status().running||enrichment.busy()||enrichmentMigration.busy()||reliability.busy()});
let incidentRunning=false;
const botLogin=makeBotLogin({pool});
const migrationAdmin=makeMigrationAdmin({pool,
 busy:()=>incidentRunning||historyAdmin.busy()||enrichment.busy()||reliability.busy()||diagnostics.status().running});

const safeEqual=(a,b)=>{const x=Buffer.from(String(a||"")),y=Buffer.from(String(b||""));return x.length===y.length&&timingSafeEqual(x,y)};
function send(res,status,value){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});res.end(JSON.stringify(value))}
function authorized(req){return safeEqual(req.headers.authorization,"Bearer "+config.adminToken)}
function sameOrigin(req){return Boolean(process.env.PUBLIC_ORIGIN)&&req.headers.origin===process.env.PUBLIC_ORIGIN}
const escapeHtml=x=>String(x??"").replace(/[&<>"\x27]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","\x27":"&#39;"}[c]));
function html(res,status,body){res.writeHead(status,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":"default-src 'none';img-src 'self';style-src 'self' 'unsafe-inline';script-src 'self';form-action 'self';base-uri 'none';frame-ancestors 'none'","X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff"});res.end(body)}
function analyticsHtml(res,body){
 res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
  "Content-Security-Policy":"default-src 'none';img-src 'self';style-src 'self' 'unsafe-inline';script-src 'self';connect-src 'self';form-action 'self';base-uri 'none';frame-ancestors 'none'",
  "X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin"});
 res.end(body);
}
function kaitenOperationError(res,status,message,user,tab="integrations"){
 const content=`<main><h1>Синхронизация Kaiten</h1><p>${escapeHtml(message)}</p><p><a href="/app/settings/${tab}">Вернуться в настройки</a></p></main>`;
 html(res,status,user?.role==="admin"?settingsPage(user,tab,content):shell(content));
}
const shell=(content,script="")=>`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FIT Requests</title><link rel="icon" type="image/svg+xml" href="/ui/favicon.svg?v=brand-3"><style>*{box-sizing:border-box}body{margin:0;background:#f7f8fa;color:#27303a;font:14px system-ui,Arial,sans-serif}header{background:#15191f;color:#fff;padding:18px 5%;display:flex;justify-content:space-between;gap:14px;align-items:center}.logo{display:inline-flex;flex-direction:column;align-items:flex-start;gap:8px}.brand-caption{font-size:12px;line-height:1.5;color:#B6BDC7}.login-caption{margin:0 auto 24px;color:#606874;font-size:15px}.logo img{display:block;width:210px;max-width:100%;height:auto}.login-logo{display:block;width:min(100%,370px);height:auto;margin:0 auto 8px}main{max-width:1160px;margin:32px auto;padding:0 16px}.card{background:#fff;border:1px solid #e4e7ec;border-radius:14px;padding:24px;margin:18px 0}.muted{color:#747e89}a,.button{color:#fe5000}.button{display:inline-block;background:#fe5000;color:#fff;text-decoration:none;border:0;border-radius:9px;padding:11px 17px;font-weight:700;cursor:pointer}.toolbar{display:flex;gap:12px;align-items:center}.tablewrap{overflow:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:13px;border-bottom:1px solid #eef0f3;max-width:470px}th{color:#7b8390;font-size:11px}input{padding:10px;border:1px solid #d9dfe6;border-radius:8px}.report-filters{display:flex;align-items:end;gap:12px;flex-wrap:wrap}.report-filters label{display:grid;gap:6px}.report-filters select{padding:10px;border:1px solid #d9dfe6;border-radius:8px;max-width:100%}@media(max-width:600px){header{padding:12px}main{margin:18px auto}.card{padding:15px}td,th{padding:8px}}</style></head><body>${content}${script}</body></html>`;
const navigationStyle='<link rel="stylesheet" href="/ui/navigation.css"><script src="/ui/navigation-menu.js" defer></script>';
function appShell(user,active,content,script=""){
 return shell(appHeader(user,active,escapeHtml)+content,script).replace("</head>",navigationStyle+"</head>");
}
function settingsPage(user,active,main,script=""){
 return appShell(user,"settings",`<div class="fit-layout">${settingsNav(active)}${main}</div>`,script);
}
function redirect(res,location){
 res.writeHead(303,{Location:location,"Cache-Control":"no-store"});res.end();
}
async function dashboard(user){const cards=await pool.query("SELECT id,title,state,updated_at FROM kaiten_cards WHERE space_id=$1 ORDER BY updated_at DESC NULLS LAST,id DESC LIMIT 100",[config.spaceId]);const count=await pool.query("SELECT count(*)::int AS n FROM kaiten_cards WHERE space_id=$1",[config.spaceId]);const syncState=await pool.query("SELECT last_success_at,last_error FROM kaiten_sync_state WHERE space_id=$1",[config.spaceId]);const t=syncState.rows[0];const admin=user.role==="admin"?`<section class="card"><h2>Доступ сотрудников</h2><p class="muted">Приглашение доступно только администратору. Проверяй Telegram ID сотрудника до выдачи доступа.</p><form method="post" action="/auth/invite"><input required pattern="[0-9]{4,20}" name="telegram_id" placeholder="Telegram ID сотрудника" inputmode="numeric"><button type="submit" class="button">Пригласить</button></form></section>`:"";const rows=cards.rows.map(c=>`<tr><td>${escapeHtml(c.id)}</td><td>${escapeHtml(c.title)}</td><td>${escapeHtml(c.state??"—")}</td><td>${escapeHtml(c.updated_at?new Date(c.updated_at).toLocaleString("ru-RU"):"—")}</td></tr>`).join("");return settingsPage(user,"integrations",`<main><h1>Задачи Kaiten</h1><p><a class="button" href="/exports/development.csv">Скачать CSV: Разработка · В работе / Тестирование / Демо</a></p><section class="card"><b>Всего карточек: ${count.rows[0].n}</b><p>Последняя синхронизация: ${escapeHtml(t?.last_success_at?new Date(t.last_success_at).toLocaleString("ru-RU"):"нет данных")}</p>${t?.last_error?`<p class="muted">Последняя ошибка: ${escapeHtml(t.last_error)}</p>`:""}</section><section class="card"><h2>Последние 100 обновленных карточек</h2><div class="tablewrap"><table><thead><tr><th>ID</th><th>Название</th><th>Статус</th><th>Обновлено</th></tr></thead><tbody>${rows}</tbody></table></div></section>${admin}</main>`)}
function csvCell(value){let s=String(value??"");if(/^[\\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'}
async function developmentCsv(res){
 const board=await boardDetails(config,"1620763");
 const wanted=["в работе","тестирование","демо"];
 const columns=board.columns.filter(c=>wanted.includes(c.title.trim().toLocaleLowerCase("ru")));
 if(columns.length!==3)throw Error("Не найдены все три колонки доски Разработка");
 const ids=columns.map(c=>Number(c.id));
 const selected=await control.transaction(pool,false,async db=>{
  const {rows}=await db.query(`SELECT id,title,board_id,column_id,lane_id,state,archived,owner_id,member_ids,
   estimate_text,estimate_unit,updated_at,synced_at,data->>'condition' AS condition
   FROM kaiten_cards WHERE space_id=$1 ORDER BY column_id,updated_at DESC NULLS LAST,id DESC`,[config.spaceId]);
  const {tests}=await control.flags(db,config.spaceId);
  const context=await freshnessContext(db,config.spaceId);
  return rows.map(c=>withFreshness(c,context)).filter(c=>exportable(c)&&!tests.has(String(c.id)))
   .map(c=>({...c,...c.currentPlace})).filter(c=>String(c.board_id)==="1620763"&&ids.includes(Number(c.column_id))&&!c.archived);
 });
 const titles=new Map(columns.map(c=>[String(c.id),c.title]));
 const header=["ID","Название","Доска","Колонка","Статус","Исполнитель ID","Участники ID","Оценка","Единица оценки","Обновлено"];
 const rows=selected.map(c=>[c.id,c.title,board.title,titles.get(String(c.column_id))||c.column_id,c.state,c.owner_id,(c.member_ids||[]).join("; "),c.estimate_text,c.estimate_unit,c.updated_at?new Date(c.updated_at).toISOString():""]);
 const csv="\uFEFF"+[header,...rows].map(row=>row.map(csvCell).join(";")).join("\r\n")+"\r\n";
 res.writeHead(200,{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=\"kaiten-development.csv\"","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
 res.end(csv);
}
function collect(req,max=65536){return new Promise((resolve,reject)=>{const chunks=[];let size=0;req.on("data",b=>{size+=b.length;if(size>max){reject(Error("body-too-large"));req.destroy()}else chunks.push(b)});req.on("end",()=>resolve(Buffer.concat(chunks).toString("utf8")));req.on("error",reject)})}
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url||"/","http://localhost");
 const path=url.pathname;
 try{
  if(path==="/healthz"&&req.method==="GET"){send(res,200,{ok:true});return}
  if(path==="/auth/start"&&req.method==="GET"){res.writeHead(303,{Location:"/auth/bot/start","Cache-Control":"no-store"});res.end();return}
  if(path==="/auth/bot/start"&&req.method==="GET"){await botLogin.create(req,res);return}
  if(path==="/auth/bot/wait"&&req.method==="GET"){await botLogin.wait(req,res);return}
  if(path==="/auth/callback"&&req.method==="GET"){await auth.callback(req,res,url);return}
  if(path==="/auth/logout"&&req.method==="POST"){if(!sameOrigin(req)){send(res,403,{error:"forbidden"});return}await auth.logout(req,res);return}
  if(path==="/auth/invite"&&req.method==="POST"){if(!sameOrigin(req)){send(res,403,{error:"forbidden"});return}const body=await collect(req,2048);await auth.invite(req,res,new URLSearchParams(body).get("telegram_id"));return}
  if(path==="/"&&req.method==="GET"){const me=await auth.user(req);if(me){res.writeHead(303,{Location:"/app","Cache-Control":"no-store"});res.end();return}html(res,200,shell(`<main><section class="card" style="max-width:520px;margin:10vh auto;text-align:center"><img class="login-logo" src="/ui/brand-light.svg?v=brand-3" alt="FIT Requests"><p class="login-caption">Заявки на web-разработку</p><p class="muted">Закрытый доступ для приглашенных пользователей</p><a class="button" href="/auth/bot/start">Войти через Telegram-бота</a></section></main>`));return}
  if(["/app","/app/registry","/app/form-types","/app/settings","/app/settings/request-types"].includes(path)&&req.method==="GET"){
    const me=await auth.user(req);if(!me){res.writeHead(303,{Location:"/","Cache-Control":"no-store"});res.end();return}
    const formPage=path==="/app/form-types"||path.startsWith("/app/settings");
    if(formPage&&me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
    if(path==="/app/settings"){redirect(res,"/app/settings/request-types");return}
    const pageFile=formPage?"form-admin.html":path==="/app"?"index.html":"registry.html";
    const template=await readFile(new URL("../public/ui/"+pageFile,import.meta.url),"utf8");
    const content=template.replace("<!-- app-header -->",appHeader(me,formPage?"settings":path==="/app"?"requests":"registry",escapeHtml))
     .replace("<!-- app-navigation-style -->",navigationStyle).replace("<!-- settings-navigation -->",settingsNav("types"));
    // Native POST forms need the same-origin Origin header for the CSRF check.
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'","X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin"});res.end(content);return
  }
  if(["/app/settings/kaiten-data","/app/analytics/card-export","/app/analytics/card-export.csv"].includes(path)){
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200){send(res,access,{error:"Нет доступа или недопустимый запрос"});return}
    const isExport=path.startsWith("/app/analytics/");
    const params=url.searchParams;
    const read=action=>control.transaction(pool,false,action);
    const attachment=(name,content,type)=>{
     res.writeHead(200,{"Content-Type":type,"Content-Disposition":'attachment; filename="'+name+'"',
      "Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
     res.end(content);
    };
    try {
     if(req.method==="POST"&&!isExport){
      const type=req.headers["content-type"]??"";
      const multipart=type.startsWith("multipart/form-data;");
      if(!multipart&&!type.startsWith("application/x-www-form-urlencoded")) throw control.invalid("Неподдерживаемый формат");
      if(Number(req.headers["content-length"])>1100000) throw control.invalid("CSV превышает 1 МБ");
      const chunks=[];
      let size=0;
      for await(const chunk of req) {
       size+=chunk.length;
       if(size>1100000) {send(res,413,{error:"CSV превышает 1 МБ"});return}
       chunks.push(chunk);
      }
      const body=Buffer.concat(chunks);
      let form;
      if(multipart){
       try { form=await new Response(body,{headers:{"Content-Type":type}}).formData(); }
       catch { throw control.invalid("Не удалось прочитать загруженный файл"); }
       const file=form.get("csv");
       if(typeof file?.arrayBuffer!=="function"||file.size>1000000||!file.name.toLowerCase().endsWith(".csv")||form.get("action")!=="import") throw control.invalid("Выберите CSV до 1 МБ");
       try {form.set("csv",new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer()));}
       catch {throw control.invalid("Сохраните CSV в кодировке UTF-8");}
      } else form=new URLSearchParams(body.toString("utf8"));
      const next=await control.transaction(pool,true,db=>control.controlWrite(db,config,me.telegram_id,form));
      redirect(res,path+next);return
     }
     if(req.method!=="GET"){send(res,405,{error:"Недопустимый метод"});return}
     if(isExport){
      const filters=control.filters(params);
      const data=await read(db=>control.dataset(db,config,filters));
      if(path.endsWith(".csv")){
       attachment("kaiten-cards-"+data.at.slice(0,10)+".csv",control.exportCsv(data),"text/csv; charset=utf-8");return
      }
      analyticsHtml(res,appShell(me,"analytics",controlView.exportPage(data,filters,escapeHtml,params.toString()),
       '<script src="/ui/card-export.js" defer></script>'));return
     }
     let content;
     if(params.has("compare")){
      const rows=await control.liveCompare(pool,config,params.get("compare"));
      content=controlView.comparePage(rows,escapeHtml);
     } else if(params.has("card")){
      const data=await read(db=>control.cardDiagnostic(db,config,params.get("card")));
      if(params.get("format")==="json"){
       attachment("kaiten-card-"+data.card.id+".json",JSON.stringify(data,null,2),"application/json; charset=utf-8");return
      }
      content=controlView.cardPage(data,await control.ready(pool),escapeHtml);
     } else if(params.has("snapshot")){
      if(!await control.ready(pool)) throw control.invalid("Требуется миграция 004");
      const row=await control.controlRecord(pool,"snapshots",config.spaceId,params.get("snapshot"));
      const format=params.get("format");
      if(format==="csv"||format==="template"){
       attachment("kaiten-snapshot-"+row.id+"-"+row.content.at.slice(0,10)+".csv",
        format==="csv"?control.exportCsv(row.content):control.planCsv(row.content),"text/csv; charset=utf-8");return
      }
      if(format==="dictionaries"){
       attachment("kaiten-snapshot-"+row.id+"-dictionaries.json",JSON.stringify(row.content.dict,null,2),"application/json; charset=utf-8");return
      }
      content=controlView.snapshotPage(row,escapeHtml);
     } else if(params.has("plan")){
      content=await read(async db=>{
       if(!await control.ready(db)) throw control.invalid("Требуется миграция 004");
       const plan=await control.controlRecord(db,"plans",config.spaceId,params.get("plan"));
       return controlView.planPage(plan,await control.planEvents(db,config.spaceId,plan),(await control.flags(db,config.spaceId)).moves,escapeHtml);
      });
     } else {
      content=await read(async db=>{
       const ready=await control.ready(db);
       const [snapshots,plans]=ready?[
        (await db.query("SELECT id,title,created_at,jsonb_array_length(content->'cards') AS count FROM kaiten_control_snapshots WHERE space_id=$1 ORDER BY id DESC LIMIT 100",[config.spaceId])).rows,
        (await db.query("SELECT id,approved_at FROM kaiten_control_plans WHERE space_id=$1 ORDER BY id DESC LIMIT 100",[config.spaceId])).rows
       ]:[[],[]];
       return controlView.dataPage({ready,snapshots,plans,summary:await control.overview(db,config.spaceId),
        dict:await control.dictionaries(db,config.spaceId,true),
        preview:params.has("preview")?await control.dataset(db,config,control.filters(params,false)):null},escapeHtml);
      });
     }
     analyticsHtml(res,settingsPage(me,"integrations",content));return
    } catch(error) {
     const status=[400,404].includes(error.status)?error.status:error.code==="40001"?409:503;
     const message=status===409?"Данные изменились во время операции. Повторите попытку.":
      status===503?(Number.isInteger(error.status)?"Kaiten вернул HTTP "+error.status:"Данные временно недоступны. Проверьте применённые миграции.") : error.message;
     html(res,status,settingsPage(me,"integrations",`<main><h1>Диагностика Kaiten</h1><pre style="white-space:pre-wrap">${escapeHtml(message)}</pre><a href="/app/settings/kaiten-data">Вернуться</a></main>`));
     return
    }
  }
  if(path==="/app/analytics/kaiten-incident"){
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200||req.method!=="POST"){kaitenOperationError(res,access===200?405:access,"Нет доступа или недопустимый запрос.",me,"diagnostics");return}
    if(incidentRunning||reliability.busy()||enrichment.busy()||historyAdmin.busy()||diagnostics.status().running){
      kaitenOperationError(res,409,"Уже выполняется операция Kaiten. Дождитесь её завершения.",me,"diagnostics");return
    }
    incidentRunning=true;
    try {
      const status=await reliability.status();
      if(!status.available){kaitenOperationError(res,409,"Диагностика доступна после применения миграции 003.",me,"diagnostics");return}
      const report={generatedAt:new Date().toISOString(),...await inspectKaitenIncident({pool,config}),queues:await reliability.queueCounts()};
      const coverage=await readKaitenCoverage(pool,config.spaceId,status.reference);
      report.sourceIssues=coverage.source_issues;
      report.reference=status.reference;
      report.coverage={cards:coverage.cards,history:coverage.history,authors:coverage.authors};
      report.schedule={enabled:status.enabled,next:status.next};
      report.runs=status.runs.map(row=>({kind:row.kind,startedAt:row.started_at,finishedAt:row.finished_at,
       seconds:row.seconds,requests:row.requests,paused:row.outcome.operatorPaused===true||Boolean(row.outcome.paused)}));
      report.rrPriority={summary:(coverage.distributions??[]).filter(row=>row.axis==="priority"),detail:coverage.priority_by_group};
      const content=JSON.stringify(report,null,2);
      const download="data:application/json;charset=utf-8,"+encodeURIComponent(content);
      const filename="kaiten-diagnostics-"+report.generatedAt.replace(/[:.]/g,"-")+".json";
      analyticsHtml(res,settingsPage(me,"diagnostics",`<main><h1>Диагностика контрольного прохода</h1><p>Проверка только на чтение. Отчёт содержит агрегаты и результаты ограниченной выборки.</p><p><a class="button" href="${escapeHtml(download)}" download="${filename}">Скачать отчёт JSON</a></p><p>Карточек ${coverage.cards} · Историй ${coverage.history.cards} · Перемещений ${coverage.authors.total}
       · С автором ${coverage.authors.withAuthor} · С непригодным автором ${coverage.authors.invalidAuthor}.</p>
       <p>Расписание ${status.enabled?"включено":"выключено"}.</p><p>Запросов Kaiten: ${report.probe.requests}. Историй проверено: ${report.probe.history.length} из ${report.probe.plannedHistory}. Карточек для проверки чек-листов: ${report.probe.checklists.length} из ${report.probe.plannedChecklists}.</p>
       <ul>${report.probe.history.map((row,index)=>`<li>История ${index+1} · HTTP ${row.http??"нет ответа"} · ${row.reason?"причина: "+escapeHtml(row.reason):"событий "+row.events+", непригодных авторов "+row.invalidAuthors}</li>`).join("")}</ul>
       <p>Для сверки источников, очередей и справочников сохраните полный отчёт.</p><a href="/app/settings/diagnostics#kaiten-run-log">Вернуться к диагностике</a></main>`));
    }
    catch(error){kaitenOperationError(res,error.status??503,error.status===409?"Загрузчик занят. Повторите проверку позже.":"Диагностика временно недоступна. Повторите проверку позже.",me,"diagnostics");}
    finally{incidentRunning=false;}
    return
  }
  if(path==="/app/analytics/kaiten-schedule"){
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200||req.method!=="POST"){kaitenOperationError(res,access===200?405:access,"Нет доступа или недопустимый запрос.",me);return}
    if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){
      kaitenOperationError(res,415,"Недопустимый формат запроса.",me);return
    }
    const form=new URLSearchParams(await collect(req,1024));
    const action=form.get("schedule");
    const state=await reliability.status();
    if(!state.available||(action==="enable"&&!state.resourceLimit)){
      kaitenOperationError(res,409,"Настройки расписания пока недоступны.",me);return
    }
    if(!["enable","disable"].includes(action)||(action==="enable"&&form.get("confirmed")!=="yes")){
      kaitenOperationError(res,400,"Подтвердите включение расписания.",me);return
    }
    await reliability.setSchedule(action==="enable");
    res.writeHead(303,{Location:"/app/settings/integrations#kaiten-sync","Cache-Control":"no-store"});res.end();return
  }
  if(path==="/app/analytics/kaiten-sync"){
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200){kaitenOperationError(res,access,"Нет доступа или недопустимый запрос.",me);return}
    if(req.method!=="POST"){kaitenOperationError(res,405,"Этот способ запуска не поддерживается.",me);return}
    const state=await reliability.status();
    if(!state.available||!state.resourceLimit||reliabilityMigration.busy()){
      kaitenOperationError(res,409,"Синхронизация занята или не готова к запуску.",me);return
    }
    if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){
      kaitenOperationError(res,415,"Недопустимый формат запроса.",me);return
    }
    const kind=new URLSearchParams(await collect(req,1024)).get("kind");
    if(!["manual","checklists","authors","pause","resume"].includes(kind)){kaitenOperationError(res,400,"Неизвестная операция.",me);return}
    if(kind!=="pause"&&(reliability.busy()||state.runs.some(run=>!run.finished_at&&run.kind!==kind&&kind!=="resume"))){kaitenOperationError(res,409,"Сначала завершите текущую операцию.",me);return}
    if(kind==="pause") await reliability.pause();
    else reliability.start(kind).catch(()=>{});
    res.writeHead(303,{Location:"/app/settings/integrations#kaiten-sync","Cache-Control":"no-store"});res.end();return
  }
  if(path===freshnessPath){
   const me=await auth.user(req);
   const access=historyAccess(me,req.method,sameOrigin(req));
   if(access!==200){send(res,access,{error:"Нет доступа или недопустимый запрос"});return}
   try {
    let notice;
    if(req.method==="POST") {
     if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){
      send(res,415,{error:"Недопустимый формат"});return
     }
     const form=new URLSearchParams(await collect(req,1024));
     const check=form.get("check");
     if(!["reference","candidates"].includes(check)){send(res,400,{error:"Неизвестная проверка"});return}
     const result=await checkCardBatch({pool,config,reference:check==="reference"});
     notice=result.busy?"Проверка уже выполняется.":result.unavailable?"Хранилище проверки недоступно.":
      "Проверено карточек: "+result.checked;
    }
    const report=await control.transaction(pool,false,db=>readFreshnessReport(db,config.spaceId));
    analyticsHtml(res,settingsPage(me,"diagnostics",freshnessPage(report,notice,escapeHtml)));return
   } catch {
    html(res,503,settingsPage(me,"diagnostics",freshnessPage(null,"Проверка временно недоступна.",escapeHtml)));return
   }
  }
  if(path===migrationPath){
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200){send(res,access,{error:"Нет доступа или недопустимый запрос"});return}
    try {
     let result;
     if(req.method==="GET") result={status:await migrationAdmin.status()};
     else {
      if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){
       send(res,415,{error:"Недопустимый формат"});return
      }
      const form=new URLSearchParams(await collect(req,2048));
      const version=form.get("version"),hash=form.get("hash");
      if(!form.get("action")||[...form.keys()].some(key=>!["action","version","hash","token","confirmed"].includes(key))){
       send(res,400,{error:"Недопустимые параметры"});return
      }
      const session=req.headers.cookie;
      if(form.get("action")==="prepare") result=await migrationAdmin.prepare(me.telegram_id,session,version,hash);
      else if(form.get("action")==="apply"){
       await migrationAdmin.apply(me.telegram_id,session,version,hash,form.get("token"),form.get("confirmed")==="yes");
       redirect(res,migrationPath);return
      } else {send(res,400,{error:"Неизвестная операция"});return}
     }
     analyticsHtml(res,settingsPage(me,"integrations",migrationPage(result,escapeHtml)));
    } catch(error) {
     const status=error.publicCode?error.status:503;
     const message=error.publicCode?error.message:"Не удалось проверить состояние миграций.";
     const current=await migrationAdmin.status().catch(()=>null);
     html(res,status,settingsPage(me,"integrations",migrationPage({status:current,message},escapeHtml)));
    }
    return
  }
  if(path==="/app/analytics/enrichment-migration"||path==="/app/analytics/kaiten-reliability-migration"){
    const isReliability=path.endsWith("reliability-migration");
    const migration=isReliability?reliabilityMigration:enrichmentMigration;
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200){send(res,access,{error:"Нет доступа или недопустимый запрос"});return}
    if(req.method!=="POST"){send(res,405,{error:"method_not_allowed"});return}
    if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){
      send(res,415,{error:"Недопустимый формат запроса"});return
    }
    const form=new URLSearchParams(await collect(req,1024));
    const action=form.get("action");
    if(!["prepare","apply"].includes(action)){send(res,400,{error:"Неизвестное действие"});return}
    try {
      const result=action==="prepare"?await migration.prepare(req.headers.cookie):
       await migration.apply(req.headers.cookie,form.get("token"),form.get("confirmed")==="yes",Number(form.get("free")));
      analyticsHtml(res,settingsPage(me,"integrations",migrationResult(result,escapeHtml,isReliability)));
    } catch(error) {
      if(!error.status)throw error;
      html(res,error.status,settingsPage(me,"integrations",`<main><h1>Миграция ${isReliability?"003":"002"}</h1><p>${escapeHtml(error.message)}</p><a href="/app/settings/integrations">Вернуться к интеграциям</a></main>`));
    }
    return;
  }
  if(path==="/app/analytics/enrichment" || path==="/app/analytics/targeted-activity"){
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200){send(res,access,{error:"Нет доступа или недопустимый запрос"});return}
    if(req.method!=="POST"){send(res,405,{error:"method_not_allowed"});return}
    if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){
      send(res,415,{error:"Недопустимый формат запроса"});return
    }
    const form=new URLSearchParams(await collect(req,1024));
    try {
      await enrichment.start(path.endsWith("targeted-activity")?"activity":form.get("kind"),
       path.endsWith("targeted-activity")?"start":form.get("action"),Number(form.get("free")),form.get("reviewed")==="yes");
    } catch(error) {
      if(!error.status)throw error;
      html(res,error.status,settingsPage(me,"integrations",`<main><p>${escapeHtml(error.message)}</p><a href="/app/settings/integrations#kaiten-enrichment">Вернуться к загрузке</a></main>`));return
    }
    res.writeHead(303,{Location:"/app/settings/integrations#kaiten-enrichment","Cache-Control":"no-store"});res.end();return
  }
  if(path==="/app/analytics/diagnostics" || path==="/api/analytics/diagnostics.xlsx"){
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200){send(res,access,{error:"Нет доступа или недопустимый запрос"});return}
    if(path==="/app/analytics/diagnostics" && req.method==="POST"){
      if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){
        send(res,415,{error:"Недопустимый формат запроса"});return
      }
      await collect(req,1024);
      if(enrichment.busy()||enrichmentMigration.busy()||reliability.busy()||reliabilityMigration.busy()||!diagnostics.start()){
        html(res,409,settingsPage(me,"diagnostics",'<main><p>Диагностика уже выполняется или недавно запускалась.</p><a href="/app/settings/diagnostics#kaiten-diagnostics">Вернуться</a></main>'));return
      }
      res.writeHead(303,{Location:"/app/settings/diagnostics#kaiten-diagnostics","Cache-Control":"no-store"});res.end();return
    }
    if(path!=="/api/analytics/diagnostics.xlsx" || req.method!=="GET"){send(res,405,{error:"method_not_allowed"});return}
    const {report}=diagnostics.status();
    if(!report){send(res,404,{error:"Отчёт ещё не сформирован"});return}
    const workbook=await diagnosticsWorkbook(report);
    res.writeHead(200,{"Content-Type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition":'attachment; filename="kaiten-data-diagnostics.xlsx"', "Cache-Control":"no-store",
      "X-Content-Type-Options":"nosniff"});
    res.end(workbook);return
  }
  if(path==="/app/analytics/history"){
    const me=await auth.user(req);
    const access=historyAccess(me,req.method,sameOrigin(req));
    if(access!==200){send(res,access,{error:"Нет доступа или недопустимый запрос"});return}
    if(req.method==="GET"){
      html(res,200,historyAdminPanel(await historyAdmin.status(),escapeHtml));return
    }
    if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")){
      send(res,415,{error:"Недопустимый формат запроса"});return
    }
    const fields=new URLSearchParams(await collect(req,1024));
    if((enrichment.busy()||enrichmentMigration.busy()||reliability.busy()||reliabilityMigration.busy())&&fields.get("action")!=="stop"){send(res,409,{error:"Выполняется загрузка дополнительных источников"});return}
    try{historyAdmin.start(fields.get("action"),{volumeChecked:fields.get("volumeChecked")==="yes"});}
    catch(error){
      if(!error.status)throw error;
      html(res,error.status,settingsPage(me,"integrations",`<main><p>${escapeHtml(error.message)}</p><a href="/app/settings/integrations#history-sync">Вернуться</a></main>`));return
    }
    res.writeHead(303,{Location:"/app/settings/integrations#history-sync","Cache-Control":"no-store"});res.end();return
  }
  if(["/app/settings/integrations","/app/settings/diagnostics"].includes(path)&&req.method==="GET"){
    const me=await auth.user(req);
    if(!me){redirect(res,"/");return}
    if(me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
    const state=await enrichment.status();
    const status=await reliability.status();
    const coverage=state.available?await readKaitenCoverage(pool,config.spaceId,status.reference).catch(()=>null):null;
    const tab=path.endsWith("/diagnostics")?"diagnostics":"integrations";
    const content=tab==="diagnostics"
     ?'<section class="card"><h2>Актуальность карточек</h2><a href="'+freshnessPath+'">Проверить сохранённые карточки</a></section>'+reliabilityPanel(status,coverage,escapeHtml,"diagnostics")+diagnosticsPanel(diagnostics.status(),escapeHtml)
     :'<section class="card"><h2>Управление миграциями</h2><a href="'+migrationPath+'">Проверить схему и доступные миграции</a></section>'+controlView.controlLinks+reliabilityPanel(status,coverage,escapeHtml)+historyAdminPanel(await historyAdmin.status(),escapeHtml)+
      enrichmentAdminPanel(state,escapeHtml)+'<p class="fit-anchor-nav"><a href="/app/analytics/sources#targeted-activity">Результаты проверки активности</a><a href="/app/kaiten">Задачи Kaiten и экспорт CSV</a></p>';
    analyticsHtml(res,settingsPage(me,tab,`<main><h1>${tab==="diagnostics"?"Техническая диагностика":"Интеграции"}</h1>${content}</main>`,
     tab==="integrations"?'<script src="/ui/history-progress.js" defer></script>':""));
    return
  }
  if(["/app/analytics","/app/analytics/sources","/api/analytics","/api/analytics.xlsx"].includes(path)&&req.method==="GET"){
    const me=await auth.user(req);
    const page=path.startsWith("/app/");
    if(!me&&page){res.writeHead(303,{Location:"/","Cache-Control":"no-store"});res.end();return}
    if(me?.role!=="admin"){send(res,me?403:401,{error:"Нет доступа"});return}
    const now=new Date();
    let filters;
    try{filters=reportFilters(url.searchParams,now)}catch(error){
      if(page)html(res,400,appShell(me,"analytics",`<main><h1>Аналитика Kaiten</h1><p>${escapeHtml(error.message)}</p><a href="/app/analytics">Вернуться к отчёту</a></main>`));
      else send(res,400,{error:error.message});
      return
    }
    const report=await readReport(pool,config.spaceId,filters,now);
    if(page){
      const sources=path.endsWith("/sources");
      let additional="";
      if(sources){
       const state=await enrichment.status();
       const status=await reliability.status();
       const coverage=state.available?await readKaitenCoverage(pool,config.spaceId,status.reference).catch(()=>null):null;
       const activity=state.stages?.activity;
       additional=controlView.exportLink+reliabilityPanel(status,coverage,escapeHtml,"sources")+
        targetedActivityPanel({report:state.activity,running:state.running==="activity",failed:activity?.state==="failed"},escapeHtml)+
        '<p><a href="/app/settings/integrations#kaiten-enrichment">Управление дополнительными источниками и запуск проверки</a></p>';
      }
      analyticsHtml(res,appShell(me,"analytics",analyticsPage(report,escapeHtml,{page:sources?"sources":"dynamics",additional}),
       sources?"":'<script src="/ui/navigation-legacy.js" defer></script>'));return
    }
    if(path==="/api/analytics"){send(res,200,report);return}
    const workbook=await analyticsWorkbook(report);
    res.writeHead(200,{"Content-Type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition":'attachment; filename="fit-requests-analytics.xlsx"', "Cache-Control":"no-store",
      "X-Content-Type-Options":"nosniff"});
    res.end(workbook);return
  }
  if(path==="/exports/development.csv"&&req.method==="GET"){
    const me=await auth.user(req);if(!me||me.role!=="admin"){send(res,403,{error:"forbidden"});return}
    await developmentCsv(res);return
  }
  if(path==="/app/kaiten"&&req.method==="GET"){
    const me=await auth.user(req);if(!me){res.writeHead(303,{Location:"/","Cache-Control":"no-store"});res.end();return}if(me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
    html(res,200,await dashboard(me));return
  }
  if(path.startsWith("/ui/")&&req.method==="GET"){
    const asset=path.slice(4),mime={"card-export.js":"application/javascript; charset=utf-8","navigation-menu.js":"application/javascript; charset=utf-8","navigation.css":"text/css; charset=utf-8","navigation-legacy.js":"application/javascript; charset=utf-8","history-progress.js":"application/javascript; charset=utf-8","form-admin.js":"application/javascript; charset=utf-8","form-schema.js":"application/javascript; charset=utf-8","form-render.js":"application/javascript; charset=utf-8","form-admin.css":"text/css; charset=utf-8","registry.js":"application/javascript; charset=utf-8","registry.css":"text/css; charset=utf-8","app.js":"application/javascript; charset=utf-8","intake.js":"application/javascript; charset=utf-8","request-fields.js":"application/javascript; charset=utf-8","server-bridge.js":"application/javascript; charset=utf-8","style.css":"text/css; charset=utf-8","intake.css":"text/css; charset=utf-8","favicon.svg":"image/svg+xml","brand-dark.svg":"image/svg+xml","brand-light.svg":"image/svg+xml"}[asset];
    if(!mime){send(res,404,{error:"not_found"});return}
    if(!["favicon.svg","brand-dark.svg","brand-light.svg"].includes(asset)){const me=await auth.user(req);if(!me){send(res,401,{error:"unauthorized"});return}}
    const content=await readFile(new URL("../public/ui/"+asset,import.meta.url));
    res.writeHead(200,{"Content-Type":mime,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"});res.end(content);return
  }
  if(path==="/webhooks/telegram"&&req.method==="POST"){
   const proof=String(req.headers["x-telegram-bot-api-secret-token"]||"");
   if(!botLogin.acceptWebhook(proof)){send(res,403,{error:"forbidden"});return}
   const raw=await collect(req,65536);let update;try{update=JSON.parse(raw)}catch{send(res,400,{error:"invalid_json"});return}
   if(!update||typeof update!=="object"||Array.isArray(update)||!Number.isSafeInteger(update.update_id)){send(res,400,{error:"invalid_update"});return}
   await botLogin.handle(update);send(res,200,{ok:true});return
  }
  if(path.startsWith("/webhooks/kaiten/")&&req.method==="POST"){
   const supplied=path.slice("/webhooks/kaiten/".length);
   if(!safeEqual(supplied,config.webhookSecret)){send(res,404,{error:"not_found"});return}
   const body=await collect(req);
   let event;try{event=JSON.parse(body)}catch{send(res,400,{error:"invalid_json"});return}
   if(!event||typeof event!=="object"||Array.isArray(event)){send(res,400,{error:"invalid_event"});return}
   // Webhooks only trigger authenticated API reads. Event contents are not trusted or written to DB.
   sync.schedule();send(res,202,{accepted:true});return
  }
  if(!path.startsWith("/api/")){send(res,404,{error:"not_found"});return}
  const me=await auth.user(req);
  if(!me&&!authorized(req)){send(res,401,{error:"unauthorized"});return}
  if(path.startsWith('/api/registry')){
   if(!me){send(res,401,{error:'unauthorized'});return}
   if(path==='/api/registry'&&req.method==='GET'){send(res,200,await registrySnapshot(pool));return}
   if(me.role!=='admin'||!sameOrigin(req)){send(res,403,{error:'Нет доступа'});return}
   if(req.method!=='POST'){send(res,405,{error:'method_not_allowed'});return}
   try{const body=JSON.parse(await collect(req));
    if(path==='/api/registry/entries'){send(res,200,await saveRegistry(pool,me,body));return}
    if(path==='/api/registry/candidates/dismiss'){await dismissCandidate(pool,me,body.id);send(res,200,{ok:true});return}
    if(path==='/api/registry/candidates/restore'){await restoreCandidate(pool,me,body.id);send(res,200,{ok:true});return}
    if(path==='/api/registry/run'){registryMonitor.run().catch(()=>{});send(res,202,{accepted:true});return}
    send(res,404,{error:'not_found'});
   }catch(e){send(res,400,{error:e.message})}return
  }
  if(path==="/api/me"&&req.method==="GET"){if(!me){send(res,401,{error:"unauthorized"});return}send(res,200,{telegramId:me.telegram_id,displayName:me.display_name,role:me.role});return}
  if(path.startsWith("/api/requests/")&&path.endsWith("/kaiten/children")&&req.method==="GET"){
   if(!me){send(res,401,{error:"unauthorized"});return}
   if(me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
   const id=path.slice("/api/requests/".length,-"/kaiten/children".length);
   const parentId=await getKaitenParentId(pool,me,id);
   if(!parentId){send(res,200,{items:[],parentId:null});return}
   try{
    const all=[];const pageSize=100;
    for(let offset=0;offset<1000;offset+=pageSize){
     const url=new URL(config.kaitenBase+"/api/latest/cards/"+encodeURIComponent(String(parentId))+"/children");
     url.searchParams.set("limit",String(pageSize));url.searchParams.set("offset",String(offset));
     const reply=await fetch(url,{headers:{Authorization:"Bearer "+config.kaitenToken,Accept:"application/json"},signal:AbortSignal.timeout(10000)});
     if(!reply.ok)throw Error("Kaiten API HTTP "+reply.status);
     const batch=await reply.json();if(!Array.isArray(batch))throw Error("Неверный ответ Kaiten");
     for(const c of batch){
      all.push({id:String(c.id),title:String(c.title||""),state:c.state,ownerId:c.owner_id||null,memberIds:Array.isArray(c.members)?c.members.map(m=>m.id||m):[],estimateText:c.size_text||null,estimateUnit:c.size_unit||null,dueDate:c.due_date||null,plannedStart:c.planned_start||c.calculated_planned_start||null,plannedEnd:c.planned_end||c.calculated_planned_end||null,childrenCount:c.children_count||0,childrenDone:c.children_done||0,updatedAt:c.updated||null});
     }
     if(batch.length<pageSize)break;
    }
    send(res,200,{parentId:String(parentId),items:all,updatedAt:new Date().toISOString()});
   }catch(err){console.error("Kaiten children lookup failed:",err.message);send(res,502,{error:"Не удалось загрузить дочерние карточки из Kaiten"})}return
  }
  if(path==="/api/kaiten/pm-destination"&&req.method==="GET"){
   if(!me||me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
   try{send(res,200,await fixedPmDestination(config))}
   catch(e){send(res,502,{error:"Не удалось определить доску PM, колонку Анализ и дорожки: "+e.message})}return
  }
  if(path==="/api/kaiten/boards"&&req.method==="GET"){
   if(!me||me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
   try{send(res,200,{items:await boardCandidates(pool,config)})}catch(e){send(res,502,{error:"Не удалось загрузить список досок"})}return
  }
  if(path.startsWith("/api/kaiten/boards/")&&req.method==="GET"){
   if(!me||me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
   try{send(res,200,await boardDetails(config,path.slice("/api/kaiten/boards/".length)))}
   catch(e){send(res,502,{error:"Не удалось получить колонки и дорожки доски из Kaiten"})}return
  }
  if(path.startsWith("/api/requests/")&&path.endsWith("/kaiten/create")&&req.method==="POST"){
   if(!me||me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
   if(!sameOrigin(req)){send(res,403,{error:"bad_origin"});return}
   const requestId=path.slice("/api/requests/".length,-"/kaiten/create".length);
   let body;try{body=JSON.parse(await collect(req,4096))}catch{send(res,400,{error:"Неверные параметры карточки"});return}
   try{
    const result=await createParentCard(pool,config,me,requestId,body);
    if(result.forbidden)send(res,403,{error:"Нет доступа"});
    else if(result.notFound)send(res,404,{error:"Заявка не найдена"});
    else if(result.draft)send(res,409,{error:"Сначала подай заявку"});
    else if(result.alreadyLinked||result.alreadyAttempted)send(res,409,{error:"Основная карточка уже создана или попытка создания требует проверки. Новая карточка не отправлена."});
    else if(result.uncertain)send(res,409,{error:result.error});
    else if(result.rejected)send(res,422,{error:result.error});
    else {sync.schedule();send(res,201,result)}
   }catch(e){send(res,400,{error:e.message})}return
  }
  if(path==="/api/kaiten/search"&&req.method==="GET"){
    if(!me||me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
    try{send(res,200,await searchKaitenCards(pool,me,url.searchParams.get("q")))}catch(err){send(res,400,{error:err.message})}return
  }
  if(path.startsWith("/api/requests/")&&path.endsWith("/kaiten")&&req.method==="POST"){
    if(!me||me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
    if(!sameOrigin(req)){send(res,403,{error:"bad_origin"});return}
    const requestId=path.slice("/api/requests/".length,-"/kaiten".length),raw=await collect(req,2048);let body;
    try{body=JSON.parse(raw)}catch{send(res,400,{error:"Неверный JSON"});return}
    try{const result=await updateKaitenParent(pool,me,requestId,body.cardId,body.action);
      if(result.forbidden)send(res,403,{error:"Нет доступа"});
      else if(result.notFound)send(res,404,{error:"Заявка не найдена"});
      else if(result.draft)send(res,409,{error:"Сначала подай заявку"});
      else if(result.cardNotFound)send(res,404,{error:"Карточка Kaiten не найдена в синхронизированном пространстве"});
      else if(result.alreadyLinked)send(res,409,{error:"У заявки уже есть основная карточка Kaiten. Сначала отвяжи ее."});
      else send(res,200,result)
    }catch(err){send(res,400,{error:err.message})}return
  }
  if(path==="/api/form-types"&&req.method==="GET"){
   if(!me){send(res,401,{error:"unauthorized"});return}
   send(res,200,{items:await publicCatalog(pool)});return
  }
  if(path==="/api/admin/form-types"){
   if(me?.role!=="admin"){send(res,403,{error:"Нет доступа"});return}
   if(req.method==="GET"){send(res,200,{items:await adminCatalog(pool)});return}
   if(req.method==="POST"){
    if(!sameOrigin(req)){send(res,403,{error:"bad_origin"});return}
    const raw=await collect(req,6291456);
    let body;
    try{body=JSON.parse(raw)}catch{send(res,400,{error:"Неверный JSON"});return}
    try{send(res,200,{items:await manageCatalog(pool,me,body)})}
    catch(error){if(!error.status)throw error;send(res,error.status,{error:error.message})}
    return
   }
  }
  if(path==="/api/requests"&&req.method==="GET"){if(!me){send(res,401,{error:"unauthorized"});return}send(res,200,await listRequests(pool,me));return}
  if(path==="/api/requests"&&req.method==="POST"){
    if(!me){send(res,401,{error:"unauthorized"});return}if(!sameOrigin(req)){send(res,403,{error:"bad_origin"});return}
    const raw=await collect(req,4194304);let body;try{body=JSON.parse(raw)}catch{send(res,400,{error:"Неверный JSON"});return}
    try{send(res,201,{item:await createRequest(pool,me,body, {catalog:true})})}catch(err){if(!err.status)throw err;send(res,err.status,{error:err.message,field:err.field,code:err.code})}return
  }
  if(path.startsWith("/api/requests/")&&req.method==="DELETE"){
    if(!me){send(res,401,{error:"unauthorized"});return}if(!sameOrigin(req)){send(res,403,{error:"bad_origin"});return}
    const id=decodeURIComponent(path.slice("/api/requests/".length));const raw=await collect(req,2048);let body;try{body=JSON.parse(raw)}catch{send(res,400,{error:"Неверный JSON"});return}
    try{const result=await deleteRequest(pool,me,id,body);
      if(result.notFound||(result.forbidden&&me.role!=="admin"))send(res,404,{error:"Заявка не найдена"});
      else if(result.forbidden)send(res,403,{error:"Можно удалить только свою заявку"});
      else if(result.conflict)send(res,409,{error:"Заявка изменена. Обнови страницу перед удалением."});
      else if(result.pending)send(res,409,{error:me.role==="admin"?"Отправка в Kaiten еще не завершена. Дождись ее результата.":"Заявку пока нельзя удалить. Попробуй позже."});
      else send(res,200,{ok:true});
    }catch(err){if(!err.status)throw err;send(res,err.status,{error:err.message,field:err.field,code:err.code})}return
  }
  if(path.startsWith("/api/requests/")&&req.method==="PUT"){
    if(!me){send(res,401,{error:"unauthorized"});return}if(!sameOrigin(req)){send(res,403,{error:"bad_origin"});return}
    const id=decodeURIComponent(path.slice("/api/requests/".length));const raw=await collect(req,4194304);let body;try{body=JSON.parse(raw)}catch{send(res,400,{error:"Неверный JSON"});return}
    try{const item=await updateRequest(pool,me,id,body, {catalog:true});if(item.notFound||item.forbidden)send(res,404,{error:"Заявка не найдена"});else if(item.conflict)send(res,409,{error:"Заявка изменена в другой вкладке. Обнови страницу."});else send(res,200,{item})}
    catch(err){if(!err.status)throw err;send(res,err.status,{error:err.message,field:err.field,code:err.code})}return
  }
  if(path==="/api/requests/import"&&req.method==="POST"){
    if(!me||me.role!=="admin"){send(res,403,{error:"Нет доступа"});return}if(!sameOrigin(req)){send(res,403,{error:"bad_origin"});return}
    const raw=await collect(req,5242880);let body;try{body=JSON.parse(raw)}catch{send(res,400,{error:"Неверный JSON"});return}
    try{send(res,200,await importRequests(pool,me,body, {catalog:true}))}catch(err){send(res,err.status||400,{error:err.message,field:err.field,code:err.code})}return
  }
  if(path==="/api/sync/status"&&req.method==="GET"){
   if(me?.role!=="admin"&&!authorized(req)){send(res,403,{error:"forbidden"});return}
   const {rows}=await pool.query("SELECT space_id,last_success_at,last_started_at,last_error,cards_seen,pages_seen FROM kaiten_sync_state WHERE space_id=$1",[config.spaceId]);
   send(res,200,{spaceId:config.spaceId,state:rows[0]||null});return
  }
  if(path==="/api/cards"&&req.method==="GET"){
   if(me?.role!=="admin"&&!authorized(req)){send(res,403,{error:"forbidden"});return}
   const u=new URL(req.url,"http://localhost");const limit=Math.min(100,Math.max(1,Number(u.searchParams.get("limit"))||50)),offset=Math.min(100000,Math.max(0,Number(u.searchParams.get("offset"))||0));
   const result=await pool.query(`SELECT id,title,board_id,column_id,lane_id,state,archived,owner_id,member_ids,estimate_raw,estimate_unit,estimate_text,spent_raw,children_count,children_done,updated_at,synced_at
    FROM kaiten_cards WHERE space_id=$1 ORDER BY updated_at DESC NULLS LAST,id DESC LIMIT $2 OFFSET $3`,[config.spaceId,limit,offset]);
   send(res,200,{items:result.rows,limit,offset});return
  }
  if(path==="/api/sync"&&req.method==="POST"){
   if(!authorized(req)){send(res,403,{error:"forbidden"});return}
   // manual sync as a protected administrative operation
   const result=await sync.run("manual");send(res,200,result);return
  }
  send(res,404,{error:"not_found"});
 }catch(e){console.error("Request failed:",e.message);if(!res.headersSent)send(res,500,{error:"internal_error"})}
});
server.headersTimeout=15000;server.requestTimeout=20000;
server.listen(config.port,"0.0.0.0",()=>{
 console.info("FIT Requests sync server started",{port:config.port,spaceId:config.spaceId});
 // Failures are visible in logs/status; startup does not block serving health endpoint.
 sync.run("startup").catch(()=>{});
 reliability.schedule();
 botLogin.configureWebhook().catch(err=>console.error("Telegram webhook configuration failed:",err.message));
});
const timer=setInterval(()=>sync.run("scheduled").catch(()=>{}),config.intervalMs);
async function shutdown(){clearInterval(timer);server.close();historyAdmin.stop();enrichment.stop();await Promise.allSettled([historyAdmin.settle(),enrichment.settle(),reliability.stop()]);await pool.end();process.exit(0)}
process.on("SIGTERM",shutdown);process.on("SIGINT",shutdown);
