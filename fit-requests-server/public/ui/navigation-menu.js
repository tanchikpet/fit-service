const button = document.querySelector(".fit-menu-toggle");
const menu = document.querySelector("#fit-primary-menu");
const mobile = matchMedia("(max-width: 780px)");

if (button && menu) {
 const isOpen = () => button.getAttribute("aria-expanded") === "true";
 function close(restoreFocus = false) {
  if (!isOpen()) return;
  button.setAttribute("aria-expanded", "false");
  if (restoreFocus) button.focus();
 }
 button.addEventListener("click", () => {
  button.setAttribute("aria-expanded", String(!isOpen()));
 });
 document.addEventListener("keydown", event => {
  if (event.key === "Escape" && isOpen()) {
   event.preventDefault();
   close(true);
  }
 });
 document.addEventListener("click", event => {
  if (!button.contains(event.target) && !menu.contains(event.target)) close();
 });
 menu.addEventListener("click", event => {
  if (event.target.closest("a")) close();
 });
 mobile.addEventListener("change", () => close());
}
