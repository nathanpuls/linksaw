import {pageAnchors} from "./format.mjs";
import {reorderSection} from "./line-actions.mjs";
import {createEditor} from "./editor.mjs";
import {migrateNote, migrateV2Note, migrateSections} from "./migrate.mjs";
import {CAPTURE_KEY, captureText, appendCapture, bookmarklet} from "./capture.mjs";

const OLD_KEY = "linksaw.notebook.v1";
const V2_KEY = "linksaw.notebook.v2";
const KEY = "linksaw.notebook.v3";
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
const WELCOME = V2_WELCOME.replace("/news links to a page. Tap it to create or open that page.","#news marks a section. Use the sidebar to jump there.").replace("#/Ideas is a clickable heading.","#Ideas is a heading and a section anchor.");

// The URL anchor determines scroll position, not browser history restoration.
if("scrollRestoration" in history)history.scrollRestoration="manual";
const status = document.getElementById("status");
let notebook = Object.create(null), timer, routing = 0;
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
  const value=data.home??"";
  if(typeof value!=="string")throw Error("Invalid notebook");
  const converted=version===1 ? migrateV2Note(migrateNote(value)) : version===2 ? migrateV2Note(value) : value;
  const result={home:sections?migrateSections(converted):converted};
  if ([oldWelcome,previousWelcome,legacyWelcome,V1_WELCOME,V2_WELCOME,V3_WELCOME].includes(data.home)) result.home = WELCOME;
  return result;
}

function persist() {
  try {
    if(snapshotId) sessionStorage.setItem(snapshotKey(snapshotId),JSON.stringify(notebook));
    else {
      localStorage.setItem(KEY,JSON.stringify(notebook));
      // Retire old page stores only after the current whiteboard has saved.
      for(const key of [OLD_KEY,V2_KEY,KEY+".before-sections"])localStorage.removeItem(key);
    }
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
      return normalize(JSON.parse(saved));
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
let displayedPages=[], activeAnchor=null,draggedAnchor=null;
function clearDrag(){draggedAnchor=null;for(const item of pageList.querySelectorAll(".drop-before,.drop-after,.dragging"))item.classList.remove("drop-before","drop-after","dragging");}

function closeMenu(restoreFocus=false) {
  sidebar.classList.remove("menu-open");
  menuButton.setAttribute("aria-expanded","false");
  if(restoreFocus && !sidebar.hidden)menuButton.focus();
}
function anchors(){return pageAnchors(notebook.home??"");}
function updateMenu() {
  const sections=anchors();
  if(activeAnchor&&!sections.some(a=>a.name===activeAnchor))activeAnchor=null;
  const rows=sections.length?[{type:"top",name:""},...sections.map(a=>({type:"anchor",name:a.name}))]:[];
  sidebar.hidden=!rows.length;
  document.body.classList.toggle("has-page-menu",!!rows.length);
  document.body.classList.toggle("has-section-anchors",!!sections.length);
  if(!rows.length)closeMenu();
  if(JSON.stringify(displayedPages)!==JSON.stringify(rows)){
    displayedPages=rows;
    pageList.replaceChildren(...rows.map(({type,name})=>{
      const link=document.createElement("a");
      link.href=type==="anchor"?"#a="+encodeURIComponent(name):"#";
      if(type==="anchor")link.dataset.anchor=name;else link.dataset.top="";
      link.textContent=type==="top"?"All":name;
      link.draggable=type==="anchor";
      if(type==="anchor"){
        link.addEventListener("dragstart",event=>{
          draggedAnchor={name,doc:notebook.home};
          event.dataTransfer.effectAllowed="move";
          event.dataTransfer.clearData();
          event.dataTransfer.setData("text/plain",name);
          link.classList.add("dragging");
        });
        link.addEventListener("dragover",event=>{
          if(!draggedAnchor||draggedAnchor.name===name||draggedAnchor.doc!==notebook.home)return;
          event.preventDefault();event.dataTransfer.dropEffect="move";
          for(const item of pageList.querySelectorAll(".drop-before,.drop-after"))item.classList.remove("drop-before","drop-after");
          const rect=link.getBoundingClientRect();
          link.classList.add(event.clientY>=rect.top+rect.height/2?"drop-after":"drop-before");
        });
        link.addEventListener("dragleave",()=>link.classList.remove("drop-before","drop-after"));
        link.addEventListener("drop",event=>{
          if(!draggedAnchor)return;
          event.preventDefault();
          const source=draggedAnchor,rect=link.getBoundingClientRect(),after=event.clientY>=rect.top+rect.height/2;
          clearDrag();
          if(source.doc!==notebook.home)return;
          const moved=reorderSection(notebook.home,source.name,name,after);
          if(moved)editor.reorder(moved.text,moved.anchor);
        });
        link.addEventListener("dragend",clearDrag);
      }
      link.addEventListener("click",event=>{
        event.preventDefault();closeMenu();
        if(type==="anchor")jump(name,true);
        else {activeAnchor=null;editor.jumpTo(0);updateMenu();updateAddress();}
      });
      return link;
    }));
  }
  for(const link of pageList.querySelectorAll("a")){
    if(link.dataset.anchor===activeAnchor)link.setAttribute("aria-current","location");
    else if(!activeAnchor&&link.hasAttribute("data-top"))link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
}
function jump(name,focus=false){
  const sections=anchors(),matches=sections.filter(a=>a.name.split(/\s+/)[0]===name);
  const section=sections.find(a=>a.name===name)??(matches.length===1?matches[0]:null);
  if(section){
    activeAnchor=section.name;
    const next=sections.find(a=>a.from>section.from);
    editor.jumpTo(section.from,focus?next?.from??notebook.home.length+1:null);
    updateMenu();updateAddress();
  }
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

function show(anchor=null) {
  activeAnchor=null;
  closeMenu();
  const target=anchor&&anchors().some(a=>a.name===anchor)?anchor:null;
  editor.show("home",notebook.home,{focus:!target});
  updateMenu();
  if(target)jump(target,true);
  else{updateAddress();window.scrollTo(0,0);}
}

const captureDialog=document.getElementById("capture-setup");
function setupCapture(){
  try{
    let token=localStorage.getItem(CAPTURE_KEY);
    if(!token){token=Array.from(crypto.getRandomValues(new Uint8Array(24)),n=>n.toString(16).padStart(2,"0")).join("");localStorage.setItem(CAPTURE_KEY,token);}
    const link=captureDialog.querySelector("#capture-bookmark");
    link.href=bookmarklet(token,location.origin);
    link.addEventListener("dragstart",e=>{
      e.dataTransfer.setData("text/uri-list",link.href);
      e.dataTransfer.setData("text/plain",link.href);
    });
    captureDialog.querySelector("#capture-copy").onclick=async()=>{
      try{await navigator.clipboard.writeText(link.href);captureDialog.querySelector("#capture-copy").textContent="Copied!";setTimeout(()=>captureDialog.querySelector("#capture-copy").textContent="Copy bookmark code",850);}
      catch{flash("Copy unavailable. Drag the bookmark instead.");}
    };
    if(!captureDialog.open)captureDialog.showModal();
  }catch{flash("Capture setup requires local storage.");}
}
captureDialog.querySelector("#capture-bookmark").addEventListener("click",e=>e.preventDefault());
captureDialog.querySelector("#capture-close").addEventListener("click",()=>captureDialog.close());

function parseRoute() {
  const params=new URLSearchParams(location.hash.slice(1));
  return {anchor:params.get("a"),snapshot:params.get("s")};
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
  const bytes = new TextEncoder().encode(JSON.stringify({home:notebook.home}));
  if (typeof CompressionStream === "undefined") return "raw3." + base64url(bytes);
  return "gz3." + base64url(await transform(bytes,new CompressionStream("gzip")));
}
async function unpack(snapshot) {
  const [format, encoded, extra] = snapshot.split(".");
  if (extra !== undefined || !encoded) throw Error("Invalid snapshot");
  let bytes = fromBase64url(encoded);
  if (format==="gz3") bytes = await transform(bytes,new DecompressionStream("gzip"));
  else if (format!=="raw3") throw Error("Unknown snapshot format");
  return normalize(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)),3);
}

async function route() {
  const id = ++routing;
  const {anchor,snapshot} = parseRoute();
  const params=new URLSearchParams(location.hash.slice(1));
  document.documentElement.classList.toggle("restoring-anchor",!!anchor);
  clearTimeout(addressTimer);
  ++revision;
  if(params.has("add")){
    try{
      const item=captureText(params,localStorage.getItem(CAPTURE_KEY));
      if(!item)throw Error("Invalid capture");
      const board=load();
      const updated={home:appendCapture(board.home,item)};
      // The capture applies to the local board, never to a shared snapshot.
      localStorage.setItem(KEY,JSON.stringify(updated));
      snapshotId=null;notebook=updated;storageWarning="";initialized=true;
      history.replaceState(historyEntry(),"",location.pathname+location.search);
      editor.reset();show();
      if(params.get("close")==="1")window.close();
      return;
    }catch{flash("Can't save this capture. Set up Save to Linksaw in this browser.",true);history.replaceState(historyEntry(),"",location.pathname+location.search);show();return;}
  }
  if(params.has("capture")){show();setupCapture();return;}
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
        try { const saved=sessionStorage.getItem(snapshotKey(nextId)); if(saved)incoming=normalize(JSON.parse(saved));  } catch {}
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
  if(id === routing){
    show(anchor);
    if(anchor)requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(id===routing)document.documentElement.classList.remove("restoring-anchor");
    }));
  }
}

let addressTimer, revision = 0;
function updateAddress() {
  // Section navigation must survive even a refresh before compression finishes.
  // Preserve the existing snapshot; the normal async update replaces it later.
  const params=new URLSearchParams(location.hash.slice(1));
  if(params.get("a")!==activeAnchor){
    if(activeAnchor)params.set("a",activeAnchor);else params.delete("a");
    try{history.replaceState(historyEntry(),"",params.size?"#"+params.toString():location.pathname+location.search);}catch{}
  }
  const version = ++revision;
  clearTimeout(addressTimer);
  addressTimer = setTimeout(async () => {
    try {
      const packed = await makeSnapshot();
      if (version !== revision) return;
      const hash = "#s=" + packed + (activeAnchor?"&a="+encodeURIComponent(activeAnchor):"");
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
    notebook.home = text;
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
    editor.sync("home",notebook.home);
    updateMenu();
    updateAddress();
  } catch { /* Ignore invalid writes from another tab. */ }
});

notebook = load();
persist();
try {
  for(let i=sessionStorage.length-1;i>=0;i--){
    const key=sessionStorage.key(i);
    if(key.startsWith(OLD_KEY+".snapshot.")||key.startsWith(V2_KEY+".snapshot."))sessionStorage.removeItem(key);
    else if(key.startsWith(KEY+".snapshot.")){
      const saved=JSON.parse(sessionStorage.getItem(key));
      sessionStorage.setItem(key,JSON.stringify(normalize(saved)));
    }
  }
}catch { /* The current board remains usable if session storage is restricted. */ }
route();
