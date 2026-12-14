import {freshnessPath} from "./card-freshness-view.js";
import {analyticsNav} from "./navigation.js";
import {BOARDS,candidates,snapshotCoverage} from "./kaiten-control.js";
const path="/app/settings/kaiten-data";
const exportPath="/app/analytics/card-export";
const date=new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"medium",timeZone:"Asia/Novosibirsk"});
const when=value=>value?date.format(new Date(value))+" НСК":"Нет данных";
const names={"898832":"PM","1591371":"Дизайн","1620763":"Разработка"};
export const controlLinks=`<section class="card"><h2>Диагностика данных</h2><a href="${path}">Справочники и карточки</a></section>
 <section class="card"><h2>Контрольные снимки</h2><a href="${path}#snapshots">Снимки и планы перераспределения</a></section>`;
export const exportLink=`<section class="card"><h2>Выгрузка карточек Kaiten</h2><a href="${exportPath}">Настроить выгрузку CSV</a></section>`;
const buttons=(action,title)=>`<button class="button" name="action" value="${action}">${title}</button>`;
const field=(name,value)=>`<input type="hidden" name="${name}" value="${value}">`;
const wrap=(title,body)=>`<main style="min-width:0;overflow-wrap:anywhere"><h1>${title}</h1>${body}</main>`;
function table(head,rows,e) {
 return `<div class="tablewrap"><table><thead><tr>${head.map(h=>`<th>${e(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${e(v??"Нет данных")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
const json=(value,e)=>`<pre style="white-space:pre-wrap;overflow-wrap:anywhere">${e(JSON.stringify(value,null,2))}</pre>`;
function boardChecks(dictionary,selection=BOARDS,e) {
 return BOARDS.map(id=>`<label><input type="checkbox" name="board" value="${id}" ${selection.includes(id)?"checked":""}> ${e(dictionary.find(row=>row.source==="boards"&&row.entity_id===id&&!row.replaced_at)?.value.title??names[id])}</label>`).join(" ");
}
export function exportPage(data,f,e,search) {
 const {matching,available,excludedByReason}=data.exportSummary;
 const excluded=matching-available;
 const reasons={
  unconfirmed:"Актуальность не подтверждена",forbidden:"Нет доступа",not_found:"Карточка не найдена",
  error:"Ошибка проверки",outside:"Вне отслеживаемых досок",deleted:"Удаление подтверждено Kaiten"
 };
 const number=value=>value.toLocaleString("ru-RU");
 const dict=data.dict;
 const boardTitle=id=>dict.find(r=>r.source==="boards"&&r.entity_id===id)?.value.title??names[id];
 const option=(key,r,fallback)=>`<label class="export-option" data-export-option>
  <input type="checkbox" name="${key}" value="${e(r.entity_id)}" ${f[key].includes(r.entity_id)?"checked":""}>
  <span>${e(r.value.title||r.value.name||fallback)}</span></label>`;
 const picker=(key,title,source,grouped=false)=>{
  const known=dict.filter(r=>grouped?BOARDS.some(id=>r.source===source+":"+id):r.source===source);
  const unknown=f[key].filter(id=>!known.some(r=>r.entity_id===id));
  const options=grouped?BOARDS.map(id=>`<div data-export-group="${id}" role="group" aria-label="${e(boardTitle(id))}">
   <strong>${e(boardTitle(id))}</strong>
   ${known.filter(r=>r.source===source+":"+id).map(r=>option(key,r,"Без названия")).join("")}
  </div>`).join(""):known.map(r=>option(key,r,"Без названия")).join("");
  return `<details class="export-picker" data-export-picker><summary><span>${title}</span>
   <span class="muted" data-export-summary>${f[key].length?"Выбрано: "+f[key].length:"Все"}</span></summary>
   <div class="export-picker-panel">
    <input type="search" data-export-search aria-label="Поиск: ${title}" placeholder="Поиск">
    <button class="export-all" type="button" data-export-all>Выбрать все</button>
    <div class="export-options">${options}${unknown.map(id=>option(key,{entity_id:id,value:{}},"Значение вне справочника")).join("")}</div>
    <p class="muted" data-export-empty hidden>Нет совпадений</p>
   </div>
  </details>`;
 };
 return `<div class="fit-layout">${analyticsNav("export","",e)}<main class="export-page">
  <h1>Выгрузка карточек Kaiten</h1>
  <form id="card-export-filters" method="get" action="${exportPath}">
   <section class="card">
    <h2>Фильтры</h2>
    <fieldset class="export-boards"><legend>Доски</legend>${boardChecks(dict,f.board,e)}</fieldset>
    <div class="export-pickers">
     ${picker("column","Колонки","columns",true)}
     ${picker("lane","Дорожки","lanes",true)}
     ${picker("type","Типы карточек","types")}
     ${picker("owner","Ответственные","users")}
    </div>
   </section>
   <section class="card">
    <h2>Состав выгрузки</h2>
    <div class="export-toggles">
     <label><input type="checkbox" name="archive" value="1" ${f.archive?"checked":""}> Включить архивные карточки</label>
     <label><input type="checkbox" name="test" value="1" ${f.test?"checked":""}> Включить тестовые карточки</label>
    </div>
   </section>
   <div class="export-actions">
    <button class="button" type="submit">Применить фильтры</button>
    <a class="button export-secondary" href="${exportPath}">Сбросить фильтры</a>
   </div>
  </form>
  <section class="card" aria-labelledby="card-export-result">
   <h2 id="card-export-result">Результат</h2>
   <div data-export-result>
    <p>Карточек по фильтрам до исключения · <strong>${number(matching)}</strong></p>
    <p>Доступно для скачивания · <strong>${number(available)}</strong></p>
    ${excluded?`<details open>
     <summary>Исключено из рабочей выгрузки · <strong>${number(excluded)}</strong></summary>
     <ul>${Object.entries(reasons).filter(([key])=>excludedByReason[key]>0)
      .map(([key,label])=>`<li>${label} · ${number(excludedByReason[key])}</li>`).join("")}</ul>
     <p>Исключение из рабочей выгрузки не означает выполнение, архивирование или удаление карточки из базы.</p>
     ${excludedByReason.outside?`<p>Карточки вне отслеживаемых досок учтены по последнему сохранённому расположению.</p>`:""}
    </details>`:""}
    <p><a href="${freshnessPath}">Актуальность карточек в технической диагностике</a></p>
    <p>Последняя успешная синхронизация · ${e(when(data.sync?.last_success_at))}</p>
   </div>
   <p role="status" data-export-dirty hidden>Фильтры изменены. Примените их, чтобы обновить результат и скачать CSV.</p>
   <button class="button" type="button" data-export-download="${exportPath}.csv?${e(search)}" disabled>Скачать CSV</button>
  </section>
 </main></div>`;
}
function coverageWarning(data,e) {
 const {withoutHistory,historyNeedsReview,incompleteSources}=data.coverage??snapshotCoverage(data.cards);
 if (!withoutHistory&&!historyNeedsReview&&!incompleteSources&&data.sync?.last_success_at&&!data.sync.failed) return "";
 return `<p role="status"><strong>Снимок может быть неполным.</strong> Без успешной истории: ${e(withoutHistory)}.
 История требует проверки: ${e(historyNeedsReview)}. С неполными или устаревшими дополнительными источниками: ${e(incompleteSources)}.
 Снимок отражает сохранённые данные.</p>`;
}
export function dataPage({summary,dict,snapshots,plans,ready,preview},e) {
 const s=summary.stats;
 const scope=r=>r.source==="boards"&&BOARDS.includes(r.entity_id)||BOARDS.some(b=>["columns:"+b,"lanes:"+b].includes(r.source));
 const allowed=dict.filter(scope);
 const history=allowed.map((r,i)=>{
  const prev=allowed[i-1];
  const changed=prev?.source===r.source&&prev.entity_id===r.entity_id?
   Object.keys(r.value).filter(k=>JSON.stringify(r.value[k])!==JSON.stringify(prev.value[k])).join(", "):"Первое наблюдение";
  const next=allowed[i+1];
  const absent=r.replaced_at&&!(next?.source===r.source&&next.entity_id===r.entity_id&&+new Date(next.first_observed_at)===+new Date(r.replaced_at));
  return [r.source,r.entity_id,r.value.title,r.value.type,when(r.first_observed_at),when(r.replaced_at),absent?changed+" · отсутствует в последующем снимке":changed];
 });
 return wrap("Диагностика данных Kaiten",`<p><a href="/app/settings/integrations">Интеграции</a></p>
 <section class="card"><h2>Состояние источников</h2><p>Основная синхронизация · ${e(when(s.main))}. Расширенная · ${e(when(s.daily))}.</p>
 <p>Карточек ${e(s.cards)} · историй с успешной загрузкой ${e(s.histories)} · событий ${e(s.events)} · версий справочников ${e(s.versions)} · наблюдаемых снимков ${e(s.observed)} · изменений ${e(s.changes)}</p>
 <details><summary>Актуальность и ошибки источников</summary>${table(["Источник","Результат","Количество","Последний успех"],summary.sources.map(r=>[r.source,r.result,r.count,when(r.last_success)]),e)}</details></section>
 <section class="card"><h2>Справочники</h2>${BOARDS.map(b=>{
  const rows=allowed.filter(r=>!r.replaced_at&&(r.source==="boards"?r.entity_id===b:r.source.endsWith(":"+b)));
  return `<details><summary>${e(rows.find(r=>r.source==="boards")?.value.title??names[b])} · ${b}</summary>
  ${table(["Справочник","ID","Название","Тип","Последнее наблюдение"],rows.map(r=>[r.source,r.entity_id,r.value.title,r.value.type,when(r.last_observed_at)]),e)}
  <p><a href="${path}?compare=${b}">Сверить с Kaiten</a></p></details>`;
 }).join("")}<details><summary>Сохранённые версии</summary><p>Даты обозначают время обнаружения изменений.</p>
 ${table(["Источник","ID","Название","Тип","Первое наблюдение","Закрытие версии","Изменения"],history,e)}</details></section>
 <section class="card"><h2>Карточка</h2><form method="get" action="${path}"><label>ID карточки <input name="card" required pattern="[0-9]+" inputmode="numeric"></label> <button class="button">Найти</button></form></section>
 <section class="card" id="snapshots"><h2>Контрольные снимки</h2>
 ${ready?`<form method="get" action="${path}"><input type="hidden" name="preview" value="1"><fieldset><legend>Доски</legend>
 ${boardChecks(dict,preview?.boards??BOARDS,e)}</fieldset><button class="button">Проверить состав снимка</button></form>`:"<p>Для сохранения снимков и планов требуется миграция 004.</p>"}
 ${preview?`<p>Карточек ${preview.cards.length} · основная синхронизация ${e(when(preview.sync?.last_success_at))} · ${preview.sync?.failed?"последняя попытка завершилась ошибкой":"ошибка основной синхронизации не зафиксирована"}.</p>
 ${coverageWarning(preview,e)}
 <form method="post" action="${path}" class="report-filters">${preview.boards.map(b=>field("board",b)).join("")}
 <label>Название <input name="title" required maxlength="200"></label><label>Причина <input name="reason" required maxlength="1000"></label>
 <label>Комментарий <input name="comment" maxlength="2000"></label>${buttons("snapshot","Создать контрольный снимок")}</form>`:""}
 <ul>${snapshots.map(r=>`<li><a href="${path}?snapshot=${r.id}">${e(r.title)}</a> · ${e(when(r.created_at))} · ${e(r.count)} карточек</li>`).join("")}</ul>
 <h3>Планы перераспределения</h3><ul>${plans.map(r=>`<li><a href="${path}?plan=${r.id}">План ${r.id}</a> · ${r.approved_at?"согласован":"черновик"}</li>`).join("")}</ul></section>`);
}
export function comparePage(rows,e) {
 return wrap("Сверка с Kaiten",`<p><a href="${path}">Диагностика данных</a></p>`+
 table(["ID","Название","Тип","Расхождение","Этап в аналитике"],rows.map(r=>[r.id,r.title,r.type,r.status,r.stage]),e));
}
export function cardPage(data,ready,e) {
 const c=data.card;
 return wrap("Карточка "+e(c.id),`<p><a href="${path}">Диагностика данных</a> · <a href="${e(c.url)}">Открыть в Kaiten</a> · <a href="${path}?card=${c.id}&format=json">Скачать JSON</a></p>
 <section class="card"><h2>${e(c.title)}</h2>
 <p>${e([c.board??c.board_id,c.column??c.column_id,c.lane??c.lane_id].filter(Boolean).join(" / "))}</p>
 <p>История · ${e(c.history?.result??"не загружена")} · последний успех ${e(when(c.history?.last_success_at))}</p>
 <p>${c.test?"Тестовая карточка":"Рабочая карточка"}</p>
 ${ready?`<form action="${path}" method="post">${field("card",c.id)}${field("enabled",c.test?"0":"1")}${buttons("test",c.test?"Снять тестовую отметку":"Отметить тестовой")}</form>`:""}
 <details><summary>Поля и актуальность</summary>${json(c,e)}</details></section>
 <section class="card"><h2>Перемещения</h2>
 <p>Имя справочника отражает сохранённое название. Автор перемещения указан в отдельной колонке.</p>
 ${table(["Событие","Время","Доска","Колонка","Подколонка","Дорожка","Состояние","Автор"],data.events.map(r=>[r.event_id,when(r.changed_at),r.board??r.board_id,r.column??r.column_id,r.subcolumn_id,r.lane??r.lane_id,r.condition,r.author??r.author_id]),e)}
 ${data.truncated?"<p>Достигнут лимит представления истории.</p>":""}
 <details><summary>Наблюдаемые изменения</summary><p>Время обнаружения может отличаться от времени изменения в Kaiten.</p>${json(data.changes,e)}</details></section>`);
}
export function snapshotPage(row,e) {
 return wrap(e(row.title),`<p><a href="${path}#snapshots">Контрольные снимки</a></p><p>${e(row.reason)} · ${e(row.comment)}</p>
 <p>${e(when(row.created_at))} · администратор ${e(row.actor)} · карточек ${row.content.cards.length} · формат ${row.content.version}</p>
 ${coverageWarning(row.content,e)}
 <p><a href="${path}?snapshot=${row.id}&format=csv">Скачать CSV</a> · <a href="${path}?snapshot=${row.id}&format=dictionaries">Справочники JSON</a> · <a href="${path}?snapshot=${row.id}&format=template">Шаблон плана CSV</a></p>
 <details><summary>Состав карточек</summary>${table(["ID","Карточка","Доска","Колонка","Дорожка"],row.content.cards.map(c=>[c.id,c.title,c.board??c.board_id,c.column??c.column_id,c.lane??c.lane_id]),e)}</details>
 <section class="card"><h2>Импорт плана</h2><form method="post" action="${path}" enctype="multipart/form-data">
 ${field("snapshot",row.id)}<p><label>Начало по НСК <input type="datetime-local" name="starts" required></label></p>
 <p><label>Окончание по НСК <input type="datetime-local" name="ends" required></label></p>
 <p><label>Заполненный CSV <input type="file" name="csv" accept=".csv,text/csv" required></label></p>
 ${buttons("import","Проверить и сохранить черновик")}</form></section>`);
}
export function planPage(plan,events,moves,e) {
 const rows=plan.entries.map(entry=>{
  const history=events.get(entry.id)??[];
  const found=candidates(entry,history,plan);
  const changed=history.some((r,i)=>i>0 && new Date(r.changed_at)>=new Date(plan.starts_at) &&
   ["board_id","column_id","lane_id"].some(k=>String(r[k]??"")!==String(history[i-1][k]??"")));
  const status=found.length===1?"Найдено событие":found.length>1?"Несколько совпадений":
   changed?"Фактический маршрут отличается от плана":"Не подтверждено";
  return `<details><summary>${e(entry.id)} · ${status}</summary>
   <p>${e(Object.values(entry.from).join(" / "))} → ${e(Object.values(entry.to).join(" / "))} · ${e(entry.reason)}</p>
   ${found.map(ev=>`<form method="post" action="${path}">${field("plan",plan.id)}${field("card",entry.id)}${field("event",ev.event_id)}
   <p>${e(when(ev.changed_at))} · событие ${e(ev.event_id)} ${plan.approved_at?moves.has(entry.id+"/"+ev.event_id)?buttons("revoke","Отменить отметку"):buttons("confirm","Подтвердить событие"):""}</p></form>`).join("")}</details>`;
 }).join("");
 return wrap("План "+e(plan.id),`<p><a href="${path}?snapshot=${plan.snapshot_id}">Исходный снимок</a> · ${e(when(plan.starts_at))} – ${e(when(plan.ends_at))}</p>
 <p>${plan.approved_at?"Согласован":"Черновик"}</p>
 ${plan.approved_at?"":`<form method="post" action="${path}">${field("plan",plan.id)}${buttons("approve","Согласовать план")}</form>`}
 <section class="card"><h2>Совпадения с историей</h2>${rows}</section>`);
}
