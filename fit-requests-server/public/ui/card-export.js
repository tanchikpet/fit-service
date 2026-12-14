"use strict";

const exportForm = document.querySelector("#card-export-filters");
if (exportForm) {
 const boardBoxes = [...exportForm.querySelectorAll('input[name="board"]')];
 const boxes = [...exportForm.querySelectorAll('input[type="checkbox"]')];
 const pickers = [...exportForm.querySelectorAll("[data-export-picker]")];
 const download = document.querySelector("[data-export-download]");
 const result = document.querySelector("[data-export-result]");
 const notice = document.querySelector("[data-export-dirty]");

 function selectedBoards(property) {
  return new Set(boardBoxes.filter(box=>box[property]).map(box=>box.value));
 }
 function signature(property) {
  const boards=selectedBoards(property);
  return JSON.stringify(boxes.filter(box=>{
   const group=box.closest("[data-export-group]");
   return box[property]&&(!group||boards.has(group.dataset.exportGroup));
  }).map(box=>[box.name,box.value]));
 }
 const applied=signature("defaultChecked");

 function refreshResult() {
  const boards=selectedBoards("checked");
  boardBoxes[0].setCustomValidity(boards.size?"":"Выберите хотя бы одну доску.");
  const dirty=signature("checked")!==applied;
  download.disabled=dirty;
  result.hidden=dirty;
  notice.hidden=!dirty;
 }
 function refreshPicker(picker) {
  const boards=selectedBoards("checked");
  const query=picker.querySelector("[data-export-search]").value.trim().toLocaleLowerCase("ru");
  let matches=0;
  let selected=0;
  for (const group of picker.querySelectorAll("[data-export-group]")) {
   const visible=boards.has(group.dataset.exportGroup);
   group.hidden=!visible;
   for (const box of group.querySelectorAll("input")) box.disabled=!visible;
  }
  for (const option of picker.querySelectorAll("[data-export-option]")) {
   const box=option.querySelector("input");
   if(!box.disabled&&box.checked) selected++;
   option.hidden=box.disabled||!option.textContent.toLocaleLowerCase("ru").includes(query);
   if(!option.hidden) matches++;
  }
  for (const group of picker.querySelectorAll("[data-export-group]")) {
   group.hidden=!group.querySelector("[data-export-option]:not([hidden])");
  }
  picker.querySelector("[data-export-summary]").textContent=selected?`Выбрано: ${selected}`:"Все";
  picker.querySelector("[data-export-empty]").hidden=matches>0;
 }
 function refresh() {
  pickers.forEach(refreshPicker);
  refreshResult();
 }
 for (const picker of pickers) {
  const search=picker.querySelector("[data-export-search]");
  search.addEventListener("input",()=>refreshPicker(picker));
  picker.querySelector("[data-export-all]").addEventListener("click",()=>{
   // An empty restriction includes every value, even those outside the dictionary.
   for(const box of picker.querySelectorAll('input[type="checkbox"]:enabled')) box.checked=false;
   search.value="";
   refresh();
  });
  picker.addEventListener("keydown",event=>{
   if(event.key==="Escape"&&picker.open) {
    picker.open=false;
    picker.querySelector("summary").focus();
    event.preventDefault();
   }
  });
  picker.addEventListener("toggle",()=>{
   if(picker.open) for (const other of pickers) if(other!==picker) other.open=false;
  });
 }
 document.addEventListener("click",event=>{
  for (const picker of pickers) if(picker.open&&!picker.contains(event.target)) picker.open=false;
 });
 exportForm.addEventListener("change",refresh);
 window.addEventListener("pageshow",refresh);
 download.addEventListener("click",()=>{
  refreshResult();
  if(!download.disabled) window.location.assign(download.dataset.exportDownload);
 });
 refresh();
}
