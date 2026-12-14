const primary=[
 ["/app","Заявки","requests"],
 ["/app/registry","Реестр сайтов","registry"],
 ["/app/analytics","Аналитика","analytics"],
 ["/app/settings","Настройки","settings"]
];
const settings=[
 ["/app/settings/request-types","Типы заявок","types"],
 ["/app/settings/integrations","Интеграции","integrations"],
 ["/app/settings/diagnostics","Техническая диагностика","diagnostics"]
];
function links(items,active){
 return items.map(([href,title,id])=>`<a href="${href}"${active===id?' aria-current="page"':""}>${title}</a>`).join("");
}

export function appHeader(user,active,escape){
 const name=String(user.display_name||user.telegram_id||"Пользователь");
 return `<header class="fit-header"><div class="fit-header-inner">
 <a class="fit-brand" href="/app"><img src="/ui/brand-dark.svg?v=brand-3" alt="FIT Requests"></a>
 <button type="button" class="fit-menu-toggle" aria-label="Главное меню" aria-expanded="false" aria-controls="fit-primary-menu"><span aria-hidden="true">☰</span></button>
 <nav id="fit-primary-menu" class="fit-primary" aria-label="Главное меню">${links(user.role==="admin"?primary:primary.slice(0,2),active)}</nav>
 <div class="fit-account"><span id="userAvatar" aria-hidden="true">${escape(name.slice(0,2).toLocaleUpperCase("ru-RU"))}</span>
 <span id="userDisplayName" title="${escape(name)}">${escape(name)}</span>
 <form action="/auth/logout" method="post"><button type="submit">Выйти</button></form></div></div></header>`;
}

export function settingsNav(active){
 return `<aside class="fit-section-menu"><strong>Настройки</strong><nav aria-label="Разделы настроек">${links(settings,active)}</nav></aside>`;
}

export function analyticsNav(active,query,escape){
 const suffix=query?"?"+escape(query):"";
 return `<aside class="fit-section-menu"><strong>Аналитика</strong><nav aria-label="Разделы аналитики">${links([
  ["/app/analytics"+suffix,"Динамика задач","dynamics"],
  ["/app/analytics/sources"+suffix,"Источники данных","sources"],
  ["/app/analytics/card-export","Выгрузка карточек","export"]
 ],active)}</nav></aside>`;
}
