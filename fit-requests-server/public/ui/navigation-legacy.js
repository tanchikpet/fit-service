// Fragments are client-side, so old analytics bookmarks are routed after loading.
const destinations = {
 "#kaiten-sync":"/app/settings/integrations", "#history-sync":"/app/settings/integrations",
 "#kaiten-enrichment":"/app/settings/integrations", "#kaiten-diagnostics":"/app/settings/diagnostics",
 "#targeted-activity":"/app/analytics/sources"
};
function moveLegacyBookmark() {
 const destination=destinations[location.hash];
 if (location.pathname==="/app/analytics"&&destination)
  location.replace(destination+location.search+location.hash);
}
moveLegacyBookmark();
window.addEventListener("hashchange",moveLegacyBookmark);
