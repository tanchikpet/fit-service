import {describeAttempt} from "./migration-admin.js";

export const migrationPath="/app/settings/migrations";
const date=new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"medium",timeZone:"Asia/Novosibirsk"});
const timestamp=value=>value?date.format(new Date(value))+" НСК":"Нет подтверждённой даты";
export function migrationPage({status,grant,message},e) {
 const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${e(value)}">`;
 const begin=action=>`<form method="post" action="${migrationPath}">${hidden("action",action)}`;
 const fields=(row)=>hidden("version",row.version)+hidden("hash",row.hash);
 return `<main style="min-width:0;overflow-wrap:anywhere"><h1>Управление миграциями</h1>
 <p><a href="/app/settings/integrations">Интеграции</a></p>
 ${message?`<p role="status">${e(message)}</p>`:""}
 ${status?.versions.map(row=>`<section class="card"><h2>${e(row.version)} · ${e(row.title)}</h2>
 <p>${row.applied?"Применена и проверена":row.verified?"Схема подтверждена":row.schema==="missing"?"Схема отсутствует":"Схема требует проверки"}.
 ${row.eligible?"Доступна проверка готовности.":""}</p>
 <p>Дата применения · ${e(timestamp(row.applied?.finished_at))}${row.applied?" · Администратор "+e(row.applied.actor):""}</p>
 ${row.blockers.map(reason=>`<p>${e(reason)}</p>`).join("")}
 ${row.last&&!row.applied?`<p>Последняя попытка · ${e(timestamp(row.last.started_at))}. ${e(describeAttempt(row.last))}</p>`:""}
 <details><summary>Контрольная сумма и зависимости</summary><p>SHA‑256 · <code>${e(row.hash)}</code></p>
 <p>Предыдущие версии · ${e(row.after.join(", ")||"Нет")}</p></details>
 ${row.eligible&&grant?.version!==row.version?`${begin("prepare")}${fields(row)}
 <p><button type="submit" class="button">Проверить готовность</button></p></form>`:""}
 ${grant?.version===row.version?`<p>Проверка готовности пройдена. Подтверждение действительно пять минут.</p>
 ${begin("apply")}${fields(grant)}${hidden("token",grant.token)}
 <p><label><input type="checkbox" name="confirmed" value="yes" required> Подтверждаю применение миграции ${e(row.version)}</label></p>
 <button type="submit" class="button">Применить миграцию ${e(row.version)}</button></form>`:""}</section>`).join("")??""}</main>`;
}
