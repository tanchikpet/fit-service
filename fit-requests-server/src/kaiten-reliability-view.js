const format=value=>value?new Intl.DateTimeFormat("ru-RU",{
 dateStyle:"short",timeStyle:"short",timeZone:"Asia/Novosibirsk"
}).format(new Date(value)):"—";
const reasonLabel={401:"Проверьте токен Kaiten",403:"Систематический отказ в доступе",429:"Ограничение частоты Kaiten",budget:"Исчерпан лимит запросов партии",error:"Ошибка обработки партии",resource_limit:"Пауза по лимиту размера базы или нагрузки"};
const axes={board:"Доска",type:"Тип",priority:"RR Приоритет",members:"С участниками"};
const priorityLabels={"218940":"High","218941":"Medium","218942":"Low","∅":"Без значения"};
const issueNames={historical:"Старые ошибки до последнего контрольного прохода",api_limit:"Недоступность или ограничения API",
 current:"Ошибки после начала последнего контрольного прохода",no_reference:"Ошибки без контрольного окна"};
const historicalColumns=[3189877,3189965,3189878,3189992,3189879];

const phaseNames={changed:"Карточки",history_changed:"История перемещений",history:"Сверка истории",repair:"Повтор ошибок",
 authors:"Авторы",checklists:"Чек-листы",dictionaries:"Справочники",reconcile:"Фоновая сверка"};
const runNames={daily:"Суточный",manual:"Контрольный",checklists:"Чек-листы",authors:"Авторы"};
const statusLabels={ok:"Получено",empty:"Пусто",error:"Ошибка",forbidden:"Нет доступа",not_found:"Не найдено"};
const unknown=value=>value==null?"—":`ID ${value} · название не подтверждено`;

function priorityName(value,label){
 const id=value==null?"∅":String(value).replace(/^"|"$/g,"");
 return label??priorityLabels[id]??unknown(id);
}

function runResult(row,escape){
 const entries=Object.entries(row.outcome).filter(([,value])=>value&&typeof value==="object");
 const active=entries.reduce((sum,[,value])=>sum+(value.activeMs??0),0);
 return `<div><h4>${escape(runNames[row.kind])} · ${row.finished_at?
  row.last_success_at&&+new Date(row.last_success_at)>=+new Date(row.started_at)?"без технических ошибок":"завершён с замечаниями":"в работе или на паузе"}</h4>
 <p>${row.seconds} с всего${active?`, ${Math.round(active/1000)} с обработки`:""} · HTTP-запросов ${row.requests} · Изменение базы ${row.database_after==null?"—":((row.database_after-row.database_before)/1024).toFixed(1)} КиБ</p>
 <ul>${entries.map(([phase,v])=>`<li><strong>${escape(phaseNames[phase]??phase)}</strong>
 ${v.selected==null?"":` · Карточек выбрано ${v.selected}`}
 ${v.loaded!=null?` · Историй сохранено ${v.loaded} · Пустых историй ${v.empty??0}`:` · Успешных результатов источников ${(v.ok??0)+(v.empty??0)}`}
 · Недоступных полей ${v.unavailable??0} · Ошибок ${v.error??0} · Отказов ${(v.forbidden??0)+(v.not_found??0)}
 ${v.network?` · Сетевых ошибок ${v.network}`:""}
 ${(v.invalid_event??0)+(v.invalid_envelope??0)+(v.invalid_json??0)+(v.invalid_response??0)>0?
  ` · Ошибок формата ${(v.invalid_event??0)+(v.invalid_envelope??0)+(v.invalid_json??0)+(v.invalid_response??0)}`:""}
 ${v.invalidAuthors?` · Непригодных авторов ${v.invalidAuthors}`:""}</li>`).join("")}</ul></div>`;
}

export function reliabilityPanel(state,coverage,escape,view="integrations"){
 const {run}=state;
 const authors=coverage?.authors;
 const issues=coverage?.source_issues??[];
 const count=category=>issues.filter(row=>row.category===category).reduce((sum,row)=>sum+row.total,0);
 const canResume=run?.outcome?.operatorPaused||["401","403"].includes(run?.outcome?.paused);
 const integrations=view==="integrations";
 const diagnostics=view==="diagnostics";
 const sources=view==="sources";
 return `<section class="card" id="${integrations?"kaiten-sync":diagnostics?"kaiten-run-log":"kaiten-source-coverage"}">
 <h2>${integrations?"Синхронизация Kaiten":diagnostics?"Журнал синхронизации Kaiten":"Дополнительные источники Kaiten"}</h2>
 ${integrations?`
 <p>${state.available?(run?.outcome?.operatorPaused?"Остановлено администратором":run?.outcome?.paused?escape(reasonLabel[run.outcome.paused]??"Пауза"):
  state.busy?"Выполняется партия":run?.finished_at?"Контрольный проход завершён":run?"Проход ожидает следующую партию":"Ожидает запуска"):"Требуется миграция 003"}</p>
 <p>Последний успешный проход ${format(run?.last_success_at)} · Следующий плановый ${state.enabled?format(state.next):"расписание выключено"}</p>
 ${state.available&&state.resourceLimit?`<details><summary>Управление расписанием</summary>
 <form method="post" action="/app/analytics/kaiten-schedule">
 ${state.enabled?"":'<label><input type="checkbox" name="confirmed" value="yes" required> Подтверждаю суточный запуск в 06:00 НСК. Текущий пропущенный слот может догнаться.</label>'}
 <button class="button" name="schedule" value="${state.enabled?"disable":"enable"}">${state.enabled?"Выключить расписание":"Включить расписание"}</button>
 </form></details>`:""}
 ${coverage?`<p>Карточек в базе ${coverage.cards} · Авторов перемещений ${authors.withAuthor} из ${authors.total} · Текущие ошибки ${count("current")} · Исторические ошибки ${count("historical")} · Ограничения API ${count("api_limit")}${count("no_reference")?` · Без контрольного окна ${count("no_reference")}`:""}</p>`:""}
 ${state.available?`<p>В очереди: новые — ${state.new}, первоначально незагруженные источники — ${state.initial}, изменённые — ${state.updated}, повторы ошибок — ${state.repair}, истории — ${state.history}. Обновление данных карточек выполняется партиями до ${state.urgentLimit}.</p>`:
  '<form method="post" action="/app/analytics/kaiten-reliability-migration"><button class="button" name="action" value="prepare">Проверить готовность миграции 003</button></form>'}
 ${state.available&&state.resourceLimit?`<form method="post" action="/app/analytics/kaiten-sync">${run&&!run.finished_at?`<button class="button" name="kind" value="${canResume?"resume":"pause"}">${canResume?"Продолжить проход":"Остановить после партии"}</button>`:`<button class="button" name="kind" value="manual">Запустить контрольный проход</button>`}</form>`:""}
 ${state.available&&!state.resourceLimit?"<p>Перед запуском задайте лимит размера базы.</p>":""}
 ${state.available&&state.resourceLimit?`<form method="post" action="/app/analytics/kaiten-sync">
  <button class="button" name="kind" value="checklists">Перепроверить ошибки чек-листов</button>
  <button class="button" name="kind" value="authors">Дополнить авторов перемещений</button>
 </form>`:""}
 <p><a href="/app/settings/diagnostics#kaiten-run-log">Журнал и диагностика</a></p>`:""}
 ${diagnostics?`
 ${state.available?`<form method="post" action="/app/analytics/kaiten-incident"><button class="button">Проверить причины ошибок</button></form>`:""}
 ${(state.runs??[]).filter(row=>row.kind!=="urgent").map(row=>runResult(row,escape)).join("")}
 ${issues.length?`<details><summary>Причины недоступности и ошибок</summary><ul>
 ${issues.map(row=>`<li>${escape(issueNames[row.category])} · ${escape(row.source)} · HTTP ${row.http_status??"не сохранён"} · ${row.total}</li>`).join("")}</ul></details>`:""}
 ${coverage?`<p>Карточек с HTTP 403 одновременно по семи источникам — ${coverage.common_forbidden}. Из них с HTTP 403 при чтении истории — ${coverage.common_forbidden_with_history}.</p>`:""}
 `:""}
 ${sources&&coverage?`
 <p>История сохранена у ${coverage.history.cards} карточек. Старым загрузчиком авторов проверено ${coverage.history.legacyAuthorCards} карточек.</p>
 <p>Авторы событий: явно отсутствуют — ${authors.noAuthor}, поле отсутствует в ответе — ${authors.fieldMissing}, значение непригодно — ${authors.invalidAuthor},
  событие ещё не проверено — ${authors.unprocessed}, последняя загрузка истории завершилась ошибкой — ${authors.failed} непроверенных событий.</p>
 <p>Связи в основном JSON: повторяющиеся ID — ${coverage.repeated_relation_ids}, ссылки на себя — ${coverage.self_relations},
  ссылки за пределы сохранённой выборки — ${coverage.external_relation_ids}.</p>
 <p>Заполнено: тип — ${coverage.fields.types}, срок — ${coverage.fields.due}, оценка — ${coverage.fields.estimate},
  владелец — ${coverage.fields.owners}, участники — ${coverage.fields.members}, RR Приоритет — ${coverage.fields.priority} (${coverage.cards?(coverage.fields.priority*100/coverage.cards).toFixed(1):"—"}%).</p>
 <div class="tablewrap"><table><thead><tr><th>Источник</th><th>Результат</th><th>HTTP</th><th>Объектов</th><th>Со снимком</th></tr></thead><tbody>
 ${(coverage.sources??[]).map(row=>`<tr><td>${escape(row.source)}</td><td>${escape(row.result==="error"&&row.http_status===200?"Поле недоступно":statusLabels[row.result]??row.result)}</td><td>${row.http_status??"—"}</td><td>${row.total}</td><td>${row.saved}</td></tr>`).join("")}
 </tbody></table></div>
 <div class="tablewrap"><table><thead><tr><th>Срез</th><th>Значение</th><th>Карточек</th></tr></thead><tbody>
 ${(coverage.distributions??[]).map(row=>`<tr><td>${escape(axes[row.axis])}</td><td>${escape(row.axis==="priority"?priorityName(row.key,row.label):row.label??unknown(row.key))}</td><td>${row.total}</td></tr>`).join("")}
 </tbody></table></div>
 <details><summary>Нагрузка по участникам без имён</summary><ul>
 ${(coverage.participant_load??[]).map(row=>`<li>Карточек на участника — ${row.cards_per_participant}. Таких участников — ${row.participants}.</li>`).join("")}
 </ul></details>
 <details><summary>Приоритет по году создания, текущей доске и типу</summary>
 <div class="tablewrap"><table><thead><tr><th>Год</th><th>Доска</th><th>Тип</th><th>Приоритет</th><th>Карточек</th></tr></thead><tbody>
 ${(coverage.priority_by_group??[]).map(row=>`<tr><td>${row.year}</td><td>${escape(row.board_name??unknown(row.board_id))}</td><td>${escape(row.type_name??unknown(row.type))}</td><td>${escape(priorityName(row.rr,row.priority_name))}</td><td>${row.total}</td></tr>`).join("")}
 </tbody></table></div></details>
 <p>Подтверждения владельца процесса ждут колонки доски 898832: ${historicalColumns.join(", ")}.
  Расчёт выполнения и KPI недоступен. Данные отражают сохранённую выборку.</p>`:sources?"<p>Контрольные агрегаты пока недоступны.</p>":""}</section>`;
}
