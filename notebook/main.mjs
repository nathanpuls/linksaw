import {pageAnchors} from "./format.mjs";
import {createEditor} from "./editor.mjs";
import {migrateNote, migrateV2Note, migrateSections} from "./migrate.mjs";

const OLD_KEY = "linksaw.notebook.v1";
const V2_KEY = "linksaw.notebook.v2";
const KEY = "linksaw.notebook.v3";
const NAME = /^[a-z0-9][a-z0-9_-]{0,79}$/i;
const oldWelcome = `Welcome to Linksaw.

Just type. Your notes save automatically in this browser.

Type #news on its own line and press Enter to create or open a page. Click a page link to revisit it, or use #home to return.

To search Google, type / followed by your search on its own line and press Enter. Try clicking this example:
/best pizza in Chicago

Write gmail.com, youtube.com, or any web address to make a clickable link. Alt/Option-click a link to edit it instead.

Select all and delete this note to start fresh.`;

// Upgrade only the untouched starter note, preserving personal edits.
const previousWelcome = oldWelcome.replace(/Type #news[^]*?Chicago/, "Type /news on its own line and press Enter to create or open a page. Click a page link to revisit it, or use /home to return.");
const legacyWelcome = previousWelcome.replace("Linksaw", "LinkSaw").replace(
  "Select all and delete", "To share a snapshot of all your pages, press Ctrl/⌘ + Shift + Enter and copy the address. Anyone with that URL can read its contents.\n\nSelect all and delete"
);

const V1_WELCOME = `Welcome to Linksaw.

Just type. Your notes save automatically in this browser.

# Heading
#news links to a page. Tap it to create or open that page.
- Type a dash and a space for a task; tap the box to check it off.

@Google best pizza in Chicago
Type @ to choose a search shortcut. Click the search to run it.

Paste a URL to create a compact link. Option-click on desktop or press and hold on mobile to edit its label and address.

Select all and delete this note to start fresh.`;

const V2_WELCOME = `Welcome to Linksaw.

Just type. Your notes save automatically in this browser.

#Heading
/news links to a page. Tap it to create or open that page.
#/Ideas is a clickable heading.
-Buy milk. Tap the box to check it off.

@coffee shops near me
@Google best pizza in Chicago
Type @ to choose a search shortcut. Click the search to run it.

Paste a URL to create a compact link. Option-click on desktop or press and hold on mobile to edit its label and address.

Select all and delete this note to start fresh.`;

const V3_WELCOME = V2_WELCOME.replace("#Heading","!Heading").replace("/news links","#news links").replace("#/Ideas","!#Ideas");
const WELCOME = V2_WELCOME.replace("/news links to a page. Tap it to create or open that page.","#news marks a section. Click a hashtag or its sidebar item to jump there.").replace("#/Ideas is a clickable heading.","#Ideas is a heading and a section anchor.");

const status = document.getElementById("status");
let notebook = Object.create(null), current = "home", timer, routing = 0;
let storageWarning = "";
let snapshotId = null, initialized = false;
const snapshotKey=id=>KEY+".snapshot."+id;
const historyEntry=()=>({localPage:true,snapshotId});

function flash(message, persistent = false) {
  clearTimeout(timer);
  status.textContent = message;
  if (!persistent) timer = setTimeout(() => { status.textContent = storageWarning; }, 3500);
}

function normalize(data, version=3, sections=true) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Invalid notebook");
  const result = Object.create(null);
  for (const [name, value] of Object.entries(data)) {
    if (!NAME.test(name) || typeof value !== "string") throw Error("Invalid page");
    const converted=version===1 ? migrateV2Note(migrateNote(value)) : version===2 ? migrateV2Note(value) : value;
    result[name]=sections?migrateSections(converted):converted;
  }
  if (!Object.hasOwn(result, "home")) result.home = "";
  if ([oldWelcome,previousWelcome,legacyWelcome,V1_WELCOME,V2_WELCOME,V3_WELCOME].includes(data.home)) result.home = WELCOME;
  return result;
}

function persist() {
  try {
    if(snapshotId) sessionStorage.setItem(snapshotKey(snapshotId),JSON.stringify(notebook));
    else localStorage.setItem(KEY, JSON.stringify(notebook));
    if (storageWarning) { storageWarning = ""; status.textContent = ""; }
  } catch {
    storageWarning = "Unable to save locally. Keep this tab open or copy the address.";
    flash(storageWarning, true);
  }
}

function load() {
  try {
    const saved = localStorage.getItem(KEY);
    if(saved!==null){
      const original=JSON.parse(saved),converted=normalize(original);
      if(JSON.stringify(original)!==JSON.stringify(converted)){
        try{
          if(localStorage.getItem(KEY+".before-sections")===null)localStorage.setItem(KEY+".before-sections",saved);
        }catch{return normalize(original,3,false);}
      }
      return converted;
    }
    const previous=localStorage.getItem(V2_KEY);
    if(previous!==null)return normalize(JSON.parse(previous),2);
    const legacy=localStorage.getItem(OLD_KEY);
    return legacy===null ? normalize({home:WELCOME}) : normalize(JSON.parse(legacy),1);
  } catch {
    storageWarning = "Local storage is unavailable or unreadable.";
    flash(storageWarning, true);
    return normalize({home:WELCOME});
  }
}

const sidebar=document.getElementById("page-sidebar");
const menuButton=document.getElementById("page-menu-toggle");
const pageList=document.getElementById("page-list");
let displayedPages=[], activeAnchor=null;

function closeMenu(restoreFocus=false) {
  sidebar.classList.remove("menu-open");
  menuButton.setAttribute("aria-expanded","false");
  if(restoreFocus && !sidebar.hidden)menuButton.focus();
}
function anchors(){return pageAnchors(notebook[current]??"").filter(a=>a.name!=="home");}
function updateMenu() {
  const sections=anchors();
  // Preserve access to previous separate pages, including unlinked notes.
  const legacy=Object.keys(notebook).filter(name=>name!=="home"&&(notebook[name].trim()||name===current));
  if(activeAnchor&&!sections.some(a=>a.name===activeAnchor))activeAnchor=null;
  const rows=[
    ...(sections.length?[{type:"top",name:current}]:[]),
    ...sections.map(a=>({type:"anchor",name:a.name})),
    ...(legacy.length?[{type:"label",name:"Pages"},...(current!=="home"?[{type:"home",name:"home"}]:[]),...legacy.map(name=>({type:"page",name}))]:[])
  ];
  sidebar.hidden=!rows.length;
  document.body.classList.toggle("has-page-menu",!!rows.length);
  document.body.classList.toggle("has-section-anchors",!!sections.length);
  if(!rows.length)closeMenu();
  if(JSON.stringify(displayedPages)!==JSON.stringify(rows)){
    displayedPages=rows;
    pageList.replaceChildren(...rows.map(({type,name})=>{
      if(type==="label"){const label=document.createElement("div");label.className="legacy-page-label";label.textContent=name;return label;}
      const link=document.createElement("a");
      link.href=type==="anchor"?"#"+encodeURIComponent(current)+"?a="+encodeURIComponent(name):"#"+encodeURIComponent(name);
      if(type==="anchor")link.dataset.anchor=name;else if(type==="top")link.dataset.top="";else link.dataset.page=name;
      link.textContent=type==="top"?"Top":type==="home"?"Whiteboard":type==="anchor"?"#"+name:name;
      link.addEventListener("click",event=>{
        event.preventDefault();closeMenu();
        if(type==="anchor")jump(name);
        else if(type==="top"){activeAnchor=null;editor.jumpTo(0);updateMenu();updateAddress();}
        else go(name);
      });
      return link;
    }));
  }
  for(const link of pageList.querySelectorAll("a")){
    if(link.dataset.anchor===activeAnchor)link.setAttribute("aria-current","location");
    else if(!activeAnchor&&(link.hasAttribute("data-top")||link.dataset.page===current))link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
}
function jump(name){
  if(name==="home"){
    if(current!=="home")go("home");
    else {activeAnchor=null;editor.jumpTo(0);updateMenu();updateAddress();}
    return;
  }
  const section=anchors().find(a=>a.name===name);
  if(section){activeAnchor=name;editor.jumpTo(section.from);updateMenu();updateAddress();}
  else if(Object.hasOwn(notebook,name))go(name);
}
menuButton.addEventListener("click",()=>{
  const open=sidebar.classList.toggle("menu-open");
  menuButton.setAttribute("aria-expanded",String(open));
});
document.addEventListener("pointerdown",event=>{
  if(!sidebar.contains(event.target))closeMenu();
});
document.addEventListener("keydown",event=>{
  if(event.key==="Escape" && sidebar.classList.contains("menu-open")) {
    event.preventDefault(); event.stopPropagation(); closeMenu(true);
  }
},true);
window.addEventListener("resize",()=>{
  if(window.innerWidth>800)closeMenu();
});

function go(name) {
  if (!NAME.test(name) || name === current) return;
  history.pushState(historyEntry(), "", "#" + encodeURIComponent(name));
  show(name);
}

function show(name) {
  current = NAME.test(name) ? name : "home";
  activeAnchor=null;
  if (!Object.hasOwn(notebook,current)) { notebook[current] = ""; persist(); }
  closeMenu();
  editor.show(current, notebook[current]);
  updateMenu();
  updateAddress();
  window.scrollTo(0,0);
}

function parseRoute() {
  const hash = location.hash.slice(1), separator = hash.indexOf("?");
  let rawName = separator < 0 ? hash : hash.slice(0,separator);
  try { rawName = decodeURIComponent(rawName); } catch { rawName = ""; }
  const name = NAME.test(rawName) ? rawName : "home";
  const params = new URLSearchParams(separator < 0 ? "" : hash.slice(separator+1));
  return {name, anchor:params.get("a"), snapshot: params.get("s") ?? params.get("state")};
}

function base64url(bytes) {
  let binary = "";
  for(let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function fromBase64url(value) {
  if (!/^[a-z0-9_-]+$/i.test(value)) throw Error("Invalid snapshot");
  return Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")), c=>c.charCodeAt(0));
}
async function transform(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
async function makeSnapshot() {
  const bytes = new TextEncoder().encode(JSON.stringify(notebook));
  if (typeof CompressionStream === "undefined") return "raw3." + base64url(bytes);
  return "gz3." + base64url(await transform(bytes,new CompressionStream("gzip")));
}
async function unpack(snapshot) {
  const [format, encoded, extra] = snapshot.split(".");
  if (extra !== undefined || !encoded) throw Error("Invalid snapshot");
  let bytes = fromBase64url(encoded);
  if (["gz","gz2","gz3"].includes(format)) bytes = await transform(bytes,new DecompressionStream("gzip"));
  else if (!["raw","raw2","raw3"].includes(format)) throw Error("Unknown snapshot format");
  return normalize(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)),format.endsWith("3")?3:format.endsWith("2")?2:1);
}

async function route() {
  const id = ++routing;
  const {name,anchor,snapshot} = parseRoute();
  clearTimeout(addressTimer);
  ++revision;
  // A shared snapshot is its own notebook. Opening it in another tab must
  // never replace the sender's local whiteboard or its open tabs.
  const entry=history.state;
  const nextId=entry?.localPage ? entry.snapshotId ?? null : snapshot ? (crypto.randomUUID?.() ?? Date.now().toString(36)+Math.random().toString(36).slice(2)) : null;
  const switched=initialized && nextId!==snapshotId;
  if(snapshot && (!entry?.localPage || (nextId && (!initialized||switched)) || (!nextId && storageWarning))) {
    editor.lock();
    try {
      let incoming=null;
      if(entry?.localPage && nextId) {
        try { const saved=sessionStorage.getItem(snapshotKey(nextId)); if(saved)incoming=normalize(JSON.parse(saved)); else { const previous=sessionStorage.getItem(V2_KEY+".snapshot."+nextId); if(previous)incoming=normalize(JSON.parse(previous),2); else { const legacy=sessionStorage.getItem(OLD_KEY+".snapshot."+nextId); if(legacy)incoming=normalize(JSON.parse(legacy),1); } } } catch {}
      }
      incoming ??= await unpack(snapshot);
      if(id!==routing)return;
      editor.reset(); snapshotId=nextId; notebook=incoming; storageWarning="";
      history.replaceState(historyEntry(),"",location.href); persist();
    } catch {
      if(id!==routing)return;
      flash("Could not open this snapshot; your notes are unchanged.");
    }
  } else if(switched && nextId===null) {
    editor.reset(); snapshotId=null; notebook=load();
  }
  initialized=true;
  if(id === routing){show(name);if(anchor&&NAME.test(anchor)&&anchors().some(a=>a.name===anchor))jump(anchor);}
}

let addressTimer, revision = 0;
function updateAddress() {
  const version = ++revision;
  clearTimeout(addressTimer);
  addressTimer = setTimeout(async () => {
    try {
      const packed = await makeSnapshot();
      if (version !== revision) return;
      const hash = "#" + encodeURIComponent(current) + "?s=" + packed + (activeAnchor?"&a="+encodeURIComponent(activeAnchor):"");
      history.replaceState(historyEntry(), "", hash);
      if (location.hash !== hash) throw Error("Address too long");
    } catch {
      if (version === revision) flash("Could not update the address. Keep this tab open.", true);
    }
  }, 80);
}

const editor = createEditor({
  go:jump, flash,
  change(text) {
    notebook[current] = text;
    updateMenu();
    persist();
    updateAddress();
  },
});

window.addEventListener("hashchange",route);
window.addEventListener("storage",event=>{
  if(snapshotId || event.key !== KEY || !event.newValue) return;
  try {
    notebook = normalize(JSON.parse(event.newValue));
    editor.sync(current,notebook[current] ?? "");
    updateMenu();
    updateAddress();
  } catch { /* Ignore invalid writes from another tab. */ }
});

notebook = load();
persist();
route();
