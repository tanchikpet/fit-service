import ExcelJS from "exceljs";
import {analyticsNav} from "./navigation.js";
import {TIME_ZONE,localMonth} from "./analytics.js";

const noData = "Нет данных";
const format = new Intl.DateTimeFormat("ru-RU",{
 timeZone:TIME_ZONE,dateStyle:"medium",timeStyle:"short"
});
const at = date => date ? format.format(date) + " НСК" : noData;
const value = field => field ?? noData;

function tables(report) {
 const {coverage} = report;
 const boardName = id => report.boards.find(board => board.id === id)?.label ?? noData;
 return [
  {name:"По месяцам", columns:["Месяц (НСК)","Создано","Первое поступление на доску","Месяц"],
   rows:report.months.map(row => [row.month,value(row.created),value(row.arrivals),row.partial ? "Неполный" : "Завершённый"])},
  {name:"Текущий состав", columns:["Доска","ID доски","ID колонки","Статус / этап","State Kaiten","Condition Kaiten","Карточек"],
   rows:report.statuses.map(row => [boardName(row.board),value(row.board),value(row.column),row.status,value(row.state),value(row.condition),row.count])},
  {name:"Охват и актуальность", columns:["Показатель","Значение"], rows:[
   ["Карточек в выборке для истории",coverage.total],
   ["История успешно получена хотя бы раз",coverage.successful],
   ["Последняя попытка — получены события",coverage.loaded],
   ["Последняя попытка — пустая история",coverage.empty],
   ["Последняя попытка — нет доступа (403)",coverage.forbidden],
   ["Последняя попытка — карточка недоступна (404)",coverage.not_found],
   ["Последняя попытка — прочие ошибки",coverage.error],
   ["Загрузка ещё не выполнялась",coverage.pending],
   ["Ранее загруженные истории, требующие обновления",coverage.stale],
   ["Самая ранняя успешная загрузка среди карточек",at(coverage.oldestSuccessAt)],
   ["Самая свежая успешная загрузка среди карточек",at(coverage.latestSuccessAt)],
   ["Последняя успешная синхронизация текущих карточек",at(report.currentAsOf)],
   ["Синхронизация текущих карточек",report.syncFailed ? "Последняя попытка завершилась ошибкой" : report.currentAsOf ? "Успешно" : noData],
   ["Карточки с неизвестным наличием родителя до фильтрации",coverage.unknownParents],
   ["Карточки без даты создания в текущем срезе",coverage.unknownCreated]
  ]},
  {name:"Неподтверждённые колонки", columns:["Доска события","ID доски","ID колонки","Событий за период"],
   rows:report.unconfirmed.map(row => [boardName(row.board),value(row.board),value(row.column),row.count])},
  {name:"Методология", columns:["Параметр","Описание"], rows:[
   ["Период",report.filters.from + " — " + report.filters.to],
   ["Доска",report.filters.board ? boardName(report.filters.board) + " (" + report.filters.board + ")" : "Все"],
   ["Родитель сейчас",parentLabels[report.filters.parent]],
   ["Часовой пояс",report.timeZone],
   ["Версия справочника этапов",report.dictionaryVersion],
   ...report.methodology.map((item,index) => ["Правило " + (index+1),item])
  ]}
 ];
}

const parentLabels = {all:"Все",yes:"С родителем",no:"Без родителя"};

export function analyticsPage(report, escape, {page="dynamics",additional=""}={}) {
 const {filters} = report;
 const option = (id,label,selected) =>
  `<option value="${escape(id)}"${id === selected ? " selected" : ""}>${escape(label)}</option>`;
 const currentYear=Number(localMonth(new Date()).slice(0,4));
 const monthNames=["Январь","Февраль","Март","Апрель","Май","Июнь","Июль","Август","Сентябрь","Октябрь","Ноябрь","Декабрь"];
 const years=new Set(Array.from({length:12},(_,index)=>currentYear-10+index));
 for(const selected of [filters.from,filters.to]) years.add(Number(selected.slice(0,4)));
 const monthOptions=selected=>Array.from(years).sort((a,b)=>b-a).map(year=>
  `<optgroup label="${year}">${monthNames.map((name,index)=>
   option(`${String(year).padStart(4,"0")}-${String(index+1).padStart(2,"0")}`,name+" "+year,selected)).join("")}</optgroup>`).join("");
 const query = new URLSearchParams(filters);
 const sections = tables(report).slice(...(page==="sources"?[2,4]:[0,2])).map(table => `<section class="card"><h2>${escape(table.name)}</h2>
   ${table.rows.length ? `<div class="tablewrap"><table><thead><tr>${table.columns.map(column =>
    "<th scope=\"col\">" + escape(column) + "</th>").join("")}</tr></thead><tbody>${table.rows.map(row =>
    "<tr>" + row.map(cell => "<td>" + escape(cell) + "</td>").join("") + "</tr>").join("")}</tbody></table></div>` : "<p>Нет строк в выбранном срезе.</p>"}
   </section>`).join("");
 const links=analyticsNav(page,query.toString(),escape);
 const method=`<details class="card" id="report-method"><summary>Как рассчитан отчёт</summary><ul>${report.methodology.map(item =>
  "<li>" + escape(item) + "</li>").join("")}</ul><p>Версия справочника этапов — ${escape(report.dictionaryVersion)}.</p></details>`;
 return `<div class="fit-layout">${links}<main><h1>${page==="sources"?"Источники данных":"Динамика задач"}</h1>
  <div class="fit-freshness"><strong>Данные Kaiten</strong><span>Последняя успешная синхронизация карточек — ${escape(at(report.currentAsOf))}</span>
  ${report.syncFailed?"<span>Последняя попытка завершилась ошибкой</span>":""}
  <a href="/app/analytics/sources?${escape(query.toString())}#coverage">Подробности</a></div>
  ${page==="sources"?`<div id="coverage">${sections}</div>${additional}${method}`: `
  <section class="card"><form class="report-filters" action="/app/analytics" method="get">
   <label>Начало периода <select name="from" required>${monthOptions(filters.from)}</select></label>
   <label>Конец периода <select name="to" required>${monthOptions(filters.to)}</select></label>
   <label>Доска <select name="board">${option("","Все доски",filters.board)}${report.boards.map(board =>
    option(board.id,board.label + " · " + board.id,filters.board)).join("")}</select></label>
   <label>Наличие родителя сейчас <select name="parent">${Object.entries(parentLabels).map(([id,label]) =>
    option(id,label,filters.parent)).join("")}</select></label>
   <button class="button" type="submit">Показать</button>
   <a class="button" href="/api/analytics.xlsx?${escape(query.toString())}">Скачать Excel</a>
  </form>
  <p>Фильтр доски использует текущий снимок для созданий и состава, исторический ID для поступлений. Фильтр родителя всегда использует текущий снимок.</p>
  ${filters.board ? "" : "<p>Выберите доску, чтобы увидеть первые поступления на неё.</p>"}
  </section>
  ${sections}`}</main></div>`;
}

export async function analyticsWorkbook(report) {
 const workbook = new ExcelJS.Workbook();
 for (const table of tables(report)) {
  const sheet = workbook.addWorksheet(table.name,{views:[{state:"frozen",ySplit:1}]});
  sheet.addRow(table.columns).font = {bold:true};
  for (const values of table.rows) sheet.addRow(values);
  for (const column of sheet.columns) {
   column.width = table.name === "Методология" && column.number === 2 ? 105 :
    Math.min(62,Math.max(14,table.columns[column.number - 1].length + 2));
   column.alignment = {wrapText:true,vertical:"top"};
  }
  if (table.name === "Методология") {
   sheet.eachRow(row => { if (row.number > 1) row.height = 48; });
  }
 }
 return workbook.xlsx.writeBuffer();
}
