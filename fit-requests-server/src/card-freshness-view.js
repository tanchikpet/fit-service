import {REFERENCE_CARDS} from "./card-freshness.js";

export const freshnessPath="/app/settings/kaiten-freshness";
const labels={
 active:"Действующая",archived:"Архивная",outside:"Вне отслеживаемых досок",
 deleted:"Удаление подтверждено Kaiten",unconfirmed:"Актуальность не подтверждена",
 forbidden:"Нет доступа",not_found:"Не найдена, причина неизвестна",error:"Ошибка проверки"
};
const date=new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"medium",timeZone:"Asia/Novosibirsk"});
const place=card=>[card?.board_id,card?.column_id,card?.lane_id].map(id=>id??"—").join(" / ");
export function freshnessPage(report,notice,e) {
 const form=(value,label)=>`<form method="post" action="${freshnessPath}">
 <button class="button" name="check" value="${value}">${label}</button></form>`;
 const refs=report?.cards.filter(c=>REFERENCE_CARDS.includes(c.id))??[];
 const cases=new Map([...refs,...(report?.candidates??[])].map(c=>[c.id,c]));
 return `<main><h1>Актуальность карточек Kaiten</h1>
 <p><a href="/app/settings/diagnostics">Техническая диагностика</a></p>
 ${notice?`<p role="status">${e(notice)}</p>`:""}
 ${report?`<section class="card">
 <p>Актуальность не подтверждена · <strong>${report.unconfirmed}</strong></p>
 <p>Кандидатов на адресную сверку · ${report.candidates.length}</p>
 <p>За один запуск проверяется до восьми карточек. Повторный запрос к той же карточке доступен через минуту.</p>
 <div class="report-filters">
 ${form("candidates","Проверить следующую партию")}
 ${refs.length?form("reference","Проверить карточки дорожки «Новые станции»"):""}
 </div></section>
 <section class="card"><h2>Карточки для сверки и контрольная выборка</h2>
 ${cases.size?`<div class="tablewrap"><table><thead><tr>
 <th>Карточка</th><th>Сохранённое положение</th><th>Подтверждённое адресным GET</th>
 <th>Результат</th><th>Проверка, НСК</th><th>Расхождения со справочником</th>
 </tr></thead><tbody>${[...cases.values()].slice(0,100).map(c=>`<tr>
 <td><a href="/app/settings/kaiten-data?card=${e(c.id)}">${e(c.id)}</a> · ${e(c.title)}</td>
 <td>${e(place(c))}</td><td>${c.freshness.confirmed?e(place(c.freshness.confirmed)):"Нет данных"}</td>
 <td>${e(labels[c.freshness.status])}${c.freshness.http?(" · HTTP "+e(c.freshness.http)):""}</td>
 <td>${c.freshness.checkedAt?e(date.format(new Date(c.freshness.checkedAt))):"Не проверялась"}</td>
 <td>${e(c.freshness.missing.map(m=>m.kind+" "+m.id).join(", ")||"—")}</td>
 </tr>`).join("")}</tbody></table></div>
 ${cases.size>100?"<p>Показаны первые 100 карточек.</p>":""}`:"<p>Расхождения не найдены.</p>"}
 </section>`:"<section class='card'><p>Хранилище дополнительных источников недоступно.</p></section>"}
 </main>`;
}
