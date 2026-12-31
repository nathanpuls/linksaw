import {EditorState, StateEffect, StateField, Transaction} from "@codemirror/state";
import {EditorView, Decoration, WidgetType, keymap} from "@codemirror/view";
import {defaultKeymap, history, historyKeymap, insertNewline, indentMore, indentLess, isolateHistory, deleteCharBackward, deleteCharForward} from "@codemirror/commands";
import {linePair, prefixOf, sectionTag, formatLine, searchGroup, webAddress, compactLabel, safeLinkLabel, youtubeVideoId, pastedLinkTitle, titledLink, toggleEmphasis} from "./format.mjs";
import {sectionChange, taskChange, deleteLineRange, clearSectionRange, copyLineText} from "./line-actions.mjs";
import {SEARCH_KEY, getShortcuts, saveShortcuts, reloadShortcuts, defaultShortcuts, SEARCHES} from "./searches.mjs";

const edit = StateEffect.define();
const revise = StateEffect.define();
const refreshSearches=StateEffect.define();
const syntaxFocus=StateEffect.define();

// Only the public hostname goes to the favicon service, never a URL path,
// search phrase, query string, credentials, or notebook contents.
function faviconHost(href){
  let host="";
  try{
    const u=new URL(href);
    if(!["https:","http:"].includes(u.protocol))return null;
    const h=u.hostname.toLowerCase();
    if(!u.port&&!u.username&&!u.password&&/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)&&!/(?:^|\.)(?:local|localhost|internal|test|invalid|example|intranet)$/.test(h)){
      host=h==="www.google.com"&&u.pathname.startsWith("/maps")?"maps.google.com":h;
    }
  }catch{return null;}
  return host;
}
function linkIcon(href,from){
  const host=faviconHost(href);
  if(host===null)return null;
  const icon=document.createElement("span");
  icon.className="link-favicon";
  icon.setAttribute("aria-hidden","true");
  icon.dataset.start=String(from);
  if(host){
    const img=document.createElement("img");
    img.alt="";img.width=14;img.height=14;img.draggable=false;
    img.referrerPolicy="no-referrer";img.loading="lazy";img.decoding="async";
    img.addEventListener("error",()=>img.remove(),{once:true});
    img.src="https://www.google.com/s2/favicons?domain="+encodeURIComponent(host)+"&sz=32";
    icon.append(img);
  }
  return icon;
}
class Favicon extends WidgetType{
  constructor(href,from){super();this.href=href;this.from=from;}
  eq(other){return this.href===other.href&&this.from===other.from;}
  toDOM(){return linkIcon(this.href,this.from);}
  updateDOM(dom,view,previous){
    if(faviconHost(this.href)!==faviconHost(previous.href))return false;
    dom.dataset.start=String(this.from);
    return true;
  }
  ignoreEvent(){return false;}
}

class SearchHome extends WidgetType{
  constructor(href,from,name){super();this.href=href;this.from=from;this.name=name;}
  eq(other){return this.href===other.href&&this.from===other.from&&this.name===other.name;}
  toDOM(){
    const icon=linkIcon(this.href,this.from);
    icon.classList.add("link","search","search-home");
    icon.removeAttribute("aria-hidden");
    icon.setAttribute("role","link");icon.setAttribute("aria-label",this.name);
    return icon;
  }
  updateDOM(dom,view,previous){
    if(faviconHost(this.href)!==faviconHost(previous.href))return false;
    dom.dataset.start=String(this.from);
    dom.setAttribute("aria-label",this.name);
    return true;
  }
  ignoreEvent(){return false;}
}
class Label extends WidgetType {
  constructor(pair, from) { super(); this.pair = pair; this.from = from; }
  eq(other) {
    return other.from === this.from && other.pair.label === this.pair.label && other.pair.value === this.pair.value;
  }
  toDOM() {
    const node = document.createElement("span");
    node.className = "link named";
    const icon=this.pair.href&&linkIcon(this.pair.href,this.from);
    if(icon)node.append(icon);
    node.append(document.createTextNode(this.pair.label));
    node.dataset.start = String(this.from);
    const action = this.pair.href ? "Open link" : "Copy text";
    node.setAttribute("role",this.pair.href ? "link" : "button");
    node.setAttribute("aria-label",action + ": " + this.pair.label);
    return node;
  }
  updateDOM(dom,view,previous){
    if(!!this.pair.href!==!!previous.pair.href||faviconHost(this.pair.href)!==faviconHost(previous.pair.href))return false;
    dom.dataset.start=String(this.from);
    const icon=dom.querySelector(".link-favicon");
    if(icon)icon.dataset.start=String(this.from);
    if(dom.lastChild?.nodeType===Node.TEXT_NODE)dom.lastChild.nodeValue=this.pair.label;
    else return false;
    dom.setAttribute("aria-label",(this.pair.href?"Open link":"Copy text")+": "+this.pair.label);
    return true;
  }
}

class Task extends WidgetType {
  constructor(source, from) { super(); this.source=source; this.from=from; }
  eq(other) { return other.source===this.source && other.from===this.from; }
  toDOM() {
    const box=document.createElement("span");
    box.className="task";
    box.dataset.start=String(this.from);
    const source=document.createElement("span");
    source.className="task-source"; source.textContent=this.source; source.setAttribute("aria-hidden","true");
    box.append(source);
    box.setAttribute("role","checkbox");
    box.setAttribute("aria-checked",String(/\[x\]/i.test(this.source)));
    box.setAttribute("aria-label","Complete task");
    return box;
  }
  updateDOM(dom){
    dom.dataset.start=String(this.from);
    dom.querySelector(".task-source").textContent=this.source;
    dom.setAttribute("aria-checked",String(/\[x\]/i.test(this.source)));
    return true;
  }
}

// Text, clipboard selections, undo and shared snapshots always use the source.
// Replacement widgets affect the display only; editable links can expose their source.
function format(doc, editing = -1, revising = false, activeLine = -1, focused = false, caret = -1) {
  const marks = [], replacements = [], actions = new Map(), emphasisMarkers=[];
  // A caret to the right is not an edit of the link. A caret before or
  // inside its source (or an actual text edit) reveals that source.
  function expanded(start,end,wholeLine=false){
    const from=doc.lineAt(start).from;
    return editing===from || activeLine===from && caret<end && (wholeLine||caret>=start);
  }
  function mark(style, start, end, dest, pair, tooltip, search) {
    if (start === end) {
      marks.push(Decoration.line({class:style}).range(start));
      return;
    }
    // Formatting punctuation is never exposed by moving the caret.
    // The document and undo history retain it for formatting toggles.
    if(style==="heading-syntax"||style==="emphasis-syntax"){
      if(style==="emphasis-syntax")emphasisMarkers.push({from:start,to:end});
      const range=Decoration.replace({}).range(start,end);
      marks.push(range);replacements.push(range);
      return;
    }
    if(style==="link-syntax"){
      const action=actions.get(start),line=doc.lineAt(start);
      // Keep the typed prefix visible only while completing an unfinished
      // shortcut name. Clicking, selecting, or editing a search query must
      // never expose its command punctuation or service name.
      const query=action?.search?.query??"";
      const typingPrefix=editing===line.from&&caret===line.to&&action?.search?.mode==="default"&&/^[a-z0-9_-]+$/i.test(query)&&getShortcuts().some(r=>r.name.toLowerCase().startsWith(query.toLowerCase()));
      if(!typingPrefix){
        const range=Decoration.replace({}).range(start,end);
        marks.push(range);replacements.push(range);return;
      }
    }
    if(style==="syntax" && doc.lineAt(start).from!==activeLine) {
      marks.push(Decoration.replace({}).range(start,end));
      return;
    }
    if(style==="task" || style==="compact") {
      actions.set(start,{start,end,dest,style,pair,inline:style==="compact"});
      // Named links stay rendered while focused. Edit them with the link button.
      if(style==="compact"&&!dest&&expanded(start,end))return;
      const widget=style==="task"?new Task(doc.sliceString(start,end),start):new Label(pair,start);
      const range=Decoration.replace({widget}).range(start,end);
      marks.push(range); replacements.push(range);
      return;
    }
    const attributes = {};
    if (dest && style!=="page") {
      actions.set(start, {start,end,dest,style,tooltip,search});
      attributes["data-start"] = String(start);
      if(search)attributes["aria-label"]=search.query?search.name+" search: "+search.query:search.name;
      if(search?.mode==="explicit"&&!search.query){
        const range=Decoration.replace({widget:new SearchHome(dest,start,search.name)}).range(start,end);
        marks.push(range);replacements.push(range);
        return;
      }
      if(/^https?:\/\//i.test(dest))marks.push(Decoration.widget({widget:new Favicon(dest,start),side:-1}).range(start));
    }
    const tagName = style === "strong" || style === "em" ? style : "span";
    marks.push(Decoration.mark({class:style,tagName,attributes}).range(start,end));
  }
  const groups=[];
  for (let n=1;n<=doc.lines;n++) {
    const {text,from,to} = doc.line(n);
    const depth=/^[ \t]*/.exec(text)[0].replace(/\t/g,"    ").length;
    if(text.trim())while(groups.length && depth<=groups.at(-1).depth)groups.pop();
    const inheritedSearch=groups.at(-1)?.name??null;
    const pair = linePair(text);
    if (!pair) formatLine(text,from,mark,{inheritedSearch});
    else {
      formatLine(text,from,mark,{skipBody:true});
      const start=from+pair.offset;
      actions.set(start,{start,end:to,pair,lineStart:from});
      // Legacy label=URL links remain compact even on the active line.
      if(pair.href || !expanded(start,to,true)) {
        const range=Decoration.replace({widget:new Label(pair,start)}).range(start,to);
        replacements.push(range); marks.push(range);
      }
    }
    const group=searchGroup(text);
    if(group)groups.push({depth,name:group});
  }
  return {editing,revising,activeLine,focused,caret,actions,emphasisMarkers,decorations:Decoration.set(marks,true),atoms:Decoration.set(replacements)};
}

const layout = StateField.define({
  create: state => format(state.doc),
  update(old,tr) {
    const cursor = tr.newSelection.main;
    const line = tr.newDoc.lineAt(cursor.head);
    let {editing, revising, focused} = old;
    if (editing !== line.from) revising = false;
    if (tr.docChanged) {
      editing = revising || tr.isUserEvent("input.type") || tr.isUserEvent("input.paste") || tr.isUserEvent("delete") ? line.from : -1;
    }
    if(tr.isUserEvent("select.pointer")){editing=-1;revising=false;}
    if (editing !== line.from) editing = -1;
    for (const effect of tr.effects) {
      if (effect.is(edit)) { editing = effect.value; revising = false; }
      if (effect.is(revise)) { editing = effect.value; revising = true; }
      if (effect.is(syntaxFocus)) {focused=effect.value;if(!focused){editing=-1;revising=false;}}
    }
    const activeLine=focused ? line.from : -1,caret=focused ? cursor.head : -1;
    if (caret===old.caret && activeLine===old.activeLine && focused===old.focused && editing === old.editing && revising === old.revising && !tr.docChanged && !tr.effects.some(e=>e.is(refreshSearches))) return old;
    return format(tr.newDoc,editing,revising,activeLine,focused,caret);
  },
  provide: field => [
    EditorView.decorations.from(field, data => data.decorations),
    EditorView.atomicRanges.of(view => view.state.field(field).atoms),
  ],
});

// Hidden heading markers are formatting, not a character to backspace.
// Move the heading up one line without losing the previous line or its
// formatting. A blank line is simply removed; a nonblank line swaps places.
function deleteHeadingBoundary(view,backward){
  const {head,empty}=view.state.selection.main;
  if(!empty)return false;
  const doc=view.state.doc,line=doc.lineAt(head),tag=sectionTag(line.text);
  if(!tag)return false;
  const markerStart=line.from+tag.start;
  const markerEnd=markerStart+/^#[ \t]*/.exec(line.text.slice(tag.start))[0].length;
  if(head<markerStart||head>markerEnd)return false;
  if(backward){
    if(line.number===1)return true;
    const previous=doc.line(line.number-1);
    const changes=previous.text.trim()
      ? {from:previous.from,to:line.to,insert:line.text+"\n"+previous.text}
      : {from:previous.from,to:line.from};
    view.dispatch({changes,selection:{anchor:previous.from+markerEnd-line.from},
      annotations:isolateHistory.of("full"),userEvent:"delete.heading"});
    return true;
  }
  // Forward Delete removes the first visible character, not the marker.
  view.dispatch({selection:{anchor:markerEnd},userEvent:"select.keyboard"});
  deleteCharForward(view);
  return true;
}
function deleteTaskMarker(view,backward){
  const {head,empty}=view.state.selection.main;
  if(!empty)return false;
  const line=view.state.doc.lineAt(head),task=prefixOf(line.text).task;
  if(!task)return false;
  const from=line.from+task.start,to=line.from+task.end;
  const spacedEnd=to+(/[ \t]/.test(view.state.doc.sliceString(to,Math.min(to+1,line.to)))?1:0);
  if(!(backward?(head===to||head===spacedEnd):head===from))return false;
  const change=taskChange(line);
  view.dispatch({changes:change,selection:{anchor:change.from},annotations:isolateHistory.of("full"),userEvent:"delete.task"});
  return true;
}
// Skip hidden emphasis markers when deleting visible text.
function deleteVisible(view,backward){
  const selection=view.state.selection.main;
  if(!selection.empty)return false;
  const markers=view.state.field(layout).emphasisMarkers;
  let pos=selection.head;
  while(true){
    const marker=markers.find(m=>backward?m.from<pos&&pos<=m.to:m.from<=pos&&pos<m.to);
    if(!marker)break;
    pos=backward?marker.from:marker.to;
  }
  if(pos===selection.head)return false;
  view.dispatch({selection:{anchor:pos},userEvent:"select.keyboard"});
  (backward?deleteCharBackward:deleteCharForward)(view);
  return true;
}

// Range deletion, cut, paste, and mobile editing do not necessarily use the
// keyboard commands. Repair a matched emphasis pair within the same edit if
// either invisible marker was deleted, or if its remaining text no longer
// fits on one line. Preserve all user-entered visible text and native undo.
const preserveEmphasis=EditorState.transactionFilter.of(tr=>{
  const event=tr.annotation(Transaction.userEvent)??"";
  if(!tr.docChanged||!(/^(delete(?:\.|$)|input(?:\.(?:type|paste|complete|task))?$|move\.drop$)/.test(event)))return tr;
  const markers=tr.startState.field(layout).emphasisMarkers;
  if(!markers.length)return tr;
  const changed=[];
  tr.changes.iterChanges((from,to)=>changed.push({from,to}));
  const repairs=[];
  for(let i=0;i+1<markers.length;i+=2){
    const open=markers[i],close=markers[i+1];
    if(!changed.some(c=>c.from<close.to&&c.to>open.from))continue;
    const touched=m=>changed.some(c=>c.from<m.to&&c.to>m.from&&c.from<c.to || c.from===c.to&&m.from<c.from&&c.from<m.to);
    if(touched(open)||touched(close)){
      for(const marker of [open,close])for(let n=marker.from;n<marker.to;n++){
        if(changed.some(c=>c.from<=n&&n<c.to))continue;
        const p=tr.changes.mapPos(n,1);
        if(tr.newDoc.sliceString(p,p+1)==="*")repairs.push({from:p,to:p+1});
      }
      continue;
    }
    const from=tr.changes.mapPos(open.from,1),innerStart=tr.changes.mapPos(open.to,-1);
    const innerEnd=tr.changes.mapPos(close.from,1),to=tr.changes.mapPos(close.to,-1);
    if(innerStart>innerEnd)continue;
    const content=tr.newDoc.sliceString(innerStart,innerEnd);
    if(content===content.trim()&&content.length&&!/[*\n]/.test(content))continue;
    const marker=tr.startState.doc.sliceString(open.from,open.to);
    const insert=content.split("\n").map((text,index)=>{
      const offset=event==="input.task"&&index>0?prefixOf(text).offset:0;
      const visible=text.slice(offset),first=visible.search(/\S/),b=text.trimEnd().length;
      if(first<0||visible.includes("*"))return text;
      const a=offset+first;
      return text.slice(0,a)+marker+text.slice(a,b)+marker+text.slice(b);
    }).join("\n");
    repairs.push({from,to,insert});
  }
  return repairs.length?[tr,{changes:repairs.sort((a,b)=>a.from-b.from),sequential:true}]:tr;
});

// Keep the full document and its geometry intact. Focus only changes the
// visibility of rows, so revealing them cannot shift the scroll position.
const sectionFocus=StateEffect.define();
const focusedSection=StateField.define({
  create:()=>null,
  update(range,tr){
    for(const effect of tr.effects)if(effect.is(sectionFocus))return effect.value;
    if(!range)return null;
    if(tr.docChanged)range={from:tr.changes.mapPos(range.from,-1),to:tr.changes.mapPos(Math.min(range.to,tr.startState.doc.length),1)+(range.to>tr.startState.doc.length?1:0)};
    if(tr.selection&&tr.newSelection.ranges.some(r=>r.from<range.from||r.to>=range.to))return null;
    return range;
  },
  provide:field=>EditorView.decorations.compute([field,"doc"],state=>{
    const range=state.field(field);
    if(!range)return Decoration.none;
    const marks=[];
    for(let n=1;n<=state.doc.lines;n++){
      const from=state.doc.line(n).from;
      if(from<range.from||from>=range.to)marks.push(Decoration.line({class:"outside-focus-section"}).range(from));
    }
    return Decoration.set(marks);
  })
});

export function createEditor({go,change,flash}) {
  const parent = document.querySelector("#editor");
  const preview = document.querySelector("#preview");
  const pages = new Map();
  const suggestions=document.querySelector("#suggestions");
  const popup=document.querySelector("#link-editor");
  const lineMenu=document.getElementById("line-actions");
  const lineFields=document.getElementById("line-edit-fields");
  const lineEditSelect=document.getElementById("line-edit-select");
  let lineEditable=[],copyFeedbackTimer=null;
  const sectionTrashToggle=document.getElementById("section-trash-toggle");
  const sectionTrashMenu=document.getElementById("section-trash-menu");
  const clearSectionButton=document.getElementById("clear-section");
  function closeSectionTrashMenu(){
    sectionTrashMenu.hidden=true;sectionTrashToggle.setAttribute("aria-expanded","false");
  }
  function showSectionTrashMenu(){
    if(!lineTarget||lineMenu.hidden||sectionTrashToggle.hidden)return;
    sectionTrashMenu.hidden=false;sectionTrashToggle.setAttribute("aria-expanded","true");
    positionLineMenu();
  }
  sectionTrashToggle.addEventListener("pointerenter",()=>{if(!isMobile())showSectionTrashMenu();});
  sectionTrashToggle.addEventListener("click",()=>{
    if(isMobile()&&!sectionTrashMenu.hidden){closeSectionTrashMenu();positionLineMenu();}
    else showSectionTrashMenu();
  });
  const copyButton=lineMenu.querySelector('[data-line="copy-line"]');
  function markCopied(copied){
    copyButton.querySelector("[data-copy-icon]").toggleAttribute("hidden",copied);
    copyButton.querySelector("[data-copied-icon]").toggleAttribute("hidden",!copied);
    if(copied){copyButton.title="Copied";copyButton.setAttribute("aria-label","Copied");}
  }
  const selectionMenu=document.getElementById("selection-actions");
  let lineTarget=null, hoverTimer=null, hoverFrom=null, mobileToolbar=false,hoverAnchor=null,pendingHoverX=null,hoverGrace=false;
  const searchPopup=document.querySelector("#search-editor");
  const destinationInput=searchPopup.querySelector("[name=destination]");
  const queryInput=searchPopup.querySelector("[name=query]");
  const DEFAULT_GOOGLE="__default_google";
  let searchAction=null;
  const shortcutDialog=document.querySelector("#shortcut-dialog");
  const shortcutList=shortcutDialog.querySelector("#shortcut-list");
  const shortcutError=shortcutDialog.querySelector("#shortcut-error");
  const labelInput=popup.querySelector("[name=label]");
  const urlInput=popup.querySelector("[name=url]");
  let view, pointer, hovered, holdTimer, held=false, popupAction=null, suggestion=null, selected=-1;
  function hide() { preview.hidden = true; hovered = null; }
  function previewMessage(action){
    const pair=action?.pair;
    return action?.tooltip??(pair&&(!pair.href||webAddress(pair.label)!==pair.href)?pair.value:null);
  }
  function showDestination(action){
    const message=previewMessage(action);
    preview.hidden=!message||lineMenu.classList.contains("has-editor");
    preview.textContent=message??"";
  }
  function actionAt(target) {
    const node = target?.closest?.("[data-start]");
    return node && view.state.field(layout).actions.get(Number(node.dataset.start));
  }
  function reveal(action) {
    if(action.inline) return showLinkEditor(action);
    hide();
    view.focus();
    view.dispatch({
      effects:revise.of(action.lineStart??action.start),
      selection:{anchor:action.start+action.pair.label.length+1,head:action.end},
      scrollIntoView:true,
    });
  }
  function activate(action) {
    hide(); hideSuggestions();
    const {pair,dest,start} = action;
    if (pair) {
      if (pair.href) window.open(pair.href,"_self","noopener,noreferrer");
      else {
        const failed = () => {
          if (view.state.field(layout).actions.get(start) === action) reveal(action);
          flash("Copy unavailable. Select the value and press ⌘C or Ctrl+C.");
        };
        if (!navigator.clipboard) return failed();
        navigator.clipboard.writeText(pair.value).catch(failed);
      }
    } else if (dest === "toggle") {
      const source=view.state.sliceDoc(start,action.end);
      const spaced=source.startsWith("- ") || (source==="-" && /[ \t]/.test(view.state.sliceDoc(action.end,action.end+1)));
      const insert=/\[x\]/i.test(source)?"-":spaced?"- [x]":"-[x]";
      view.dispatch({changes:{from:start,to:action.end,insert},userEvent:"input.toggle"});
    } else if (dest.startsWith("#")) go(dest.slice(1));
    else window.open(dest,"_self","noopener,noreferrer");
  }
  function finish() {
    const start = view.state.field(layout).editing;
    if (start < 0 || !linePair(view.state.doc.lineAt(start).text)) return false;
    view.dispatch({effects:edit.of(-1),selection:{anchor:view.state.doc.lineAt(start).to}});
    return true;
  }
  function enter({state}) {
    if(suggestion && selected>=0) return chooseSuggestion();
    const pos=state.selection.main;
    const line=state.doc.lineAt(pos.head);
    const data=state.field(layout),prefix=prefixOf(line.text);
    const nextTask=prefix.task?line.text.match(/^[ \t]*/)[0]+"-":"";
    if(line.from===data.editing && linePair(line.text) && (pos.empty||data.revising)) {
      const insert="\n"+nextTask;
      view.dispatch({changes:{from:line.to,insert},selection:{anchor:line.to+insert.length},
        effects:edit.of(-1),userEvent:"input.complete",scrollIntoView:true});
      return true;
    }
    // Without an explicitly selected suggestion, Return is a writing action, never navigation.
    hideSuggestions();
    if(prefix.task&&state.selection.ranges.length===1&&pos.from>=line.from+prefix.offset&&pos.to<=line.to){
      if(!line.text.slice(prefix.offset).trim()){
        // A second Return on an empty task leaves a normal blank line.
        const change=taskChange(line);
        view.dispatch({changes:change,selection:{anchor:change.from},userEvent:"input.task",scrollIntoView:true});
      }else{
        const insert="\n"+nextTask;
        view.dispatch({changes:{from:pos.from,to:pos.to,insert},selection:{anchor:pos.from+insert.length},userEvent:"input.task",scrollIntoView:true});
      }
      return true;
    }
    return false;
  }
  function currentAction() {
    const pos = view.state.selection.main.head;
    return Array.from(view.state.field(layout).actions.values()).find(a=>a.start<=pos && pos<=a.end);
  }
  function isMobile() { return matchMedia("(pointer:coarse)").matches; }
  function hideLineActions() {
    if(lineFields.contains(popup))closeLinkEditor();
    if(lineFields.contains(searchPopup))closeSearchEditor();
    lineFields.hidden=true;lineEditSelect.hidden=true;lineEditable=[];closeSectionTrashMenu();
    clearTimeout(hoverTimer);hoverTimer=null;hoverFrom=null;hoverGrace=false;
    clearTimeout(copyFeedbackTimer);copyFeedbackTimer=null;markCopied(false);
    lineMenu.hidden=true;lineTarget=null;mobileToolbar=false;hoverAnchor=null;pendingHoverX=null;hide();
    lineMenu.classList.remove("has-editor","empty-line");
  }
  function hideSelectionActions(){selectionMenu.hidden=true;}
  function editingOverlay(){return !popup.hidden || !searchPopup.hidden || !suggestions.hidden || shortcutDialog.open;}
  function showLineAction(line,x=null) {
    const activeEmpty=!line.text.trim()&&view.hasFocus&&view.state.selection.main.empty&&view.state.doc.lineAt(view.state.selection.main.head).from===line.from;
    if(editingOverlay() || !selectionMenu.hidden || parent.inert || (!line.text.trim()&&!activeEmpty))return hideLineActions();
    if(lineTarget?.from===line.from && lineTarget.doc===view.state.doc && !lineMenu.hidden)return;
    if(!lineMenu.hidden){const requested=mobileToolbar,action=hovered;hideLineActions();mobileToolbar=requested;hovered=action;}
    lineTarget={from:line.from,doc:view.state.doc};
    hoverAnchor=x===null?null:{from:line.from,x};
    openLineMenu();
  }
  function refreshActionUI() {
    if(!view||parent.inert||lineMenu.classList.contains("has-editor"))return;
    const {from,to,empty,head}=view.state.selection.main;
    if(editingOverlay() || !view.hasFocus){hideSelectionActions();if(isMobile()||lineMenu.classList.contains("empty-line"))hideLineActions();return;}
    if(!empty) {
      const line=view.state.doc.lineAt(from),tag=sectionTag(line.text);
      const markerEnd=tag?line.from+tag.start+/^#[ \t]*/.exec(line.text.slice(tag.start))[0].length:0;
      // Selecting a complete heading is a section action, not a partial
      // text selection. Keep the full, familiar line toolbar available.
      if(tag&&from<=markerEnd&&to===line.to){
        hideSelectionActions();
        let x=null;try{x=view.coordsAtPos(head)?.left??null;}catch{}
        showLineAction(line,x);return;
      }
      hideLineActions();
      selectionMenu.hidden=false;
      const oneLine=view.state.doc.lineAt(from).number===view.state.doc.lineAt(Math.max(from,to-1)).number;
      selectionMenu.querySelector('[data-format="link"]').hidden=!oneLine;
      let rect;
      try{
        const a=view.coordsAtPos(from,1),b=view.coordsAtPos(to,-1);
        if(a&&b)rect={left:Math.min(a.left,b.left),top:a.top,bottom:b.bottom};
      }catch{}
      positionBox(selectionMenu,rect);
    }else{
      hideSelectionActions();
      const line=view.state.doc.lineAt(head);
      if(!line.text.trim()){
        // A deletion can leave the caret on a blank line. Do not treat that
        // as a request to open the toolbar. Mobile taps opt in separately.
        if(isMobile()&&mobileToolbar)showLineAction(line);
        return;
      }
      if(!lineMenu.hidden&&lineMenu.classList.contains("empty-line"))hideLineActions();
      if(isMobile()&&mobileToolbar){
        let rect;try{rect=view.coordsAtPos(head);}catch{}
        if(rect)showLineAction(view.state.doc.lineAt(head));
        else hideLineActions();
      }
    }
  }
  function applySection(lines){
    const changes=lines.map(sectionChange).filter(Boolean);
    if(changes.length)view.dispatch({changes,userEvent:"input.format"});
    view.focus();
  }
  function selectionLines(range=view.state.selection.main){
    const doc=view.state.doc,{from,to}=range;
    const first=doc.lineAt(from).number,last=doc.lineAt(Math.max(from,to-1)).number;
    return Array.from({length:last-first+1},(_,i)=>doc.line(first+i)).filter(line=>line.text.trim());
  }
  function formatSelection(kind,range=view.state.selection.main) {
    if(kind==="page"){hideSelectionActions();applySection(selectionLines());return;}
    if(kind==="link"){hideSelectionActions();createOrEditLink();return;}
    const {from,to,empty}=range;
    if(empty||from===to)return;
    const doc=view.state.doc,mask=kind==="bold"?2:1;
    const actions=[...view.state.field(layout).actions.values()];
    // Do not insert emphasis characters inside an atomic link or task marker.
    if(actions.some(a=>a.start<to && a.end>from && a.dest!=="toggle")){
      flash("Select plain text to format it.");return;
    }
    const changes=[];
    for(const line of selectionLines(range)){
      const offset=prefixOf(line.text).offset,start=line.from+offset,body=line.text.slice(offset);
      const a=Math.max(0,from-start),b=Math.min(body.length,to-start);
      if(a>=b)continue;
      const insert=toggleEmphasis(body,mask,a,b);
      if(insert!==body)changes.push({from:start,to:line.to,insert});
    }
    if(changes.length){
      view.dispatch({changes,userEvent:"input.format"});
      view.focus();
    }
  }
  function formatLineEmphasis(kind,line=view.state.doc.lineAt(view.state.selection.main.head)){
    const start=line.from+prefixOf(line.text).offset;
    formatSelection(kind,{from:start,to:line.to,empty:start===line.to});
    return true;
  }
  function keyboardEmphasis(kind){
    if(view.state.selection.main.empty)return formatLineEmphasis(kind);
    hideSelectionActions();formatSelection(kind);return true;
  }
  function positionLineMenu(){
    if(!lineTarget||lineTarget.doc!==view.state.doc)return hideLineActions();
    const block=view.lineBlockAt(lineTarget.from);
    const top=view.documentTop+block.top,bottom=view.documentTop+block.bottom;
    const height=window.visualViewport?.height||innerHeight;
    if(bottom<0||top>height)return hideLineActions();
    lineMenu.style.maxHeight=Math.max(100,height-16)+"px";
    const w=lineMenu.offsetWidth,h=lineMenu.offsetHeight;
    const content=view.contentDOM.getBoundingClientRect();
    let left=content.left;
    if(!isMobile()&&hoverAnchor?.from===lineTarget.from){
      const menuRect=lineMenu.getBoundingClientRect();
      const copyRect=lineMenu.querySelector('[data-line="copy-line"]').getBoundingClientRect();
      const offset=copyRect.left-menuRect.left+copyRect.width/2;
      left=hoverAnchor.x-offset;
    }
    lineMenu.style.left=Math.max(8,Math.min(left,innerWidth-w-8))+"px";
    // Keep the toolbar next to the row so the pointer can move straight into it.
    lineMenu.style.top=Math.max(8,bottom+h+8<=height?bottom:top-h)+"px";
    if(!sectionTrashMenu.hidden){
      const bar=lineMenu.getBoundingClientRect(),toggle=sectionTrashToggle.getBoundingClientRect();
      const width=sectionTrashMenu.offsetWidth,popupHeight=sectionTrashMenu.offsetHeight;
      sectionTrashMenu.style.left=Math.max(8,Math.min(toggle.left+toggle.width/2-width/2,innerWidth-width-8))+"px";
      sectionTrashMenu.style.top=Math.max(8,bar.bottom+popupHeight+10<=height?bar.bottom+2:bar.top-popupHeight-2)+"px";
    }
  }
  function showInlineAction(action){
    if(!action)return;
    closeSectionTrashMenu();
    if(action.search)showSearchEditor(action,true);else showLinkEditor(action,true);
    lineFields.hidden=false;lineMenu.classList.add("has-editor");
    positionLineMenu();
  }
  lineEditSelect.addEventListener("change",()=>showInlineAction(lineEditable[Number(lineEditSelect.value)]));
  function copyTarget(line){
    if(sectionTag(line.text))return {label:"Copy section",text:copyLineText(view.state.doc,line)};
    const url=a=>{const href=a?.pair?.href??a?.dest;return /^https?:\/\//i.test(href??"")?href:null;};
    const inLine=a=>a&&a.start>=line.from&&a.end<=line.to;
    const bodyStart=line.from+prefixOf(line.text).offset;
    const full=[...view.state.field(layout).actions.values()].find(a=>inLine(a)&&a.start===bodyStart&&a.end>=line.from+line.text.trimEnd().length&&url(a));
    const href=url(inLine(hovered)?hovered:null)??url(full);
    return href?{label:"Copy link",text:href}:{label:"Copy line",text:line.text};
  }
  function updateCopyLabel(line){
    if(copyFeedbackTimer!==null)return;
    const button=lineMenu.querySelector('[data-line="copy-line"]'),{label}=copyTarget(line);
    button.title=label+" (C)";button.setAttribute("aria-label",label);
  }
  function openLineMenu(){
    if(!lineTarget||lineTarget.doc!==view.state.doc)return hideLineActions();
    const line=view.state.doc.lineAt(lineTarget.from);
    lineMenu.hidden=false;
    showDestination(hovered && hovered.start>=line.from && hovered.end<=line.to?hovered:null);hideSelectionActions();
    const lineActions=[...view.state.field(layout).actions.values()].filter(a=>a.start>=line.from&&a.end<=line.to&&canEditAction(a));
    lineEditable=lineActions.filter(canEditAction);
    const body=line.text.slice(prefixOf(line.text).offset);
    const existing=lineActions.length>0;
    updateCopyLabel(line);
    const deleteButton=lineMenu.querySelector('[data-line="delete-line"]');
    const empty=!line.text.trim();
    lineMenu.classList.toggle("empty-line",empty);
    copyButton.hidden=empty;
    deleteButton.parentElement.hidden=empty;
    const section=sectionTag(line.text);
    sectionTrashToggle.hidden=!section;closeSectionTrashMenu();
    clearSectionButton.disabled=!clearSectionRange(view.state.doc,line);
    const deleteLabel=section?"Delete section":"Delete line";
    deleteButton.title=deleteLabel+" (D)";deleteButton.setAttribute("aria-label",deleteLabel);
    lineMenu.querySelector('[data-line="task"]').setAttribute("aria-pressed",String(!!prefixOf(line.text).task));
    for(const kind of ["link","search","page"]){
      const button=lineMenu.querySelector('[data-line="'+kind+'"]');
      const match=kind==="page"?!!sectionTag(line.text):lineActions.some(a=>kind==="search"?!!a.search:!a.search);
      button.disabled=kind==="page"?(!empty&&!sectionChange(line)):existing&&!match;
      button.setAttribute("aria-pressed",String(match));
    }
    lineEditSelect.replaceChildren(...lineEditable.map((action,index)=>{
      const option=document.createElement("option");
      option.value=String(index);option.textContent=action.search?action.search.name+" "+action.search.query:linkPair(action)?.label??"Link";
      return option;
    }));
    lineEditSelect.hidden=lineEditable.length<2;
    positionLineMenu();
  }
  for(const menu of [lineMenu,selectionMenu])menu.addEventListener("pointerdown",e=>{if(!e.target.closest("input,select,textarea,label"))e.preventDefault();});
  lineMenu.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();hideLineActions();view.focus();}});
  // Treat the visible line toolbar as the keyboard's action target. It may
  // belong to a different line from the editor caret. Use the same button
  // handlers for keyboard and mouse so editing, undo and validation agree.
  document.addEventListener("keydown",event=>{
    if(editingOverlay()||event.isComposing||event.defaultPrevented)return;
    if(!selectionMenu.hidden&&event.key==="@"&&!event.metaKey&&!event.ctrlKey&&!event.altKey){
      event.preventDefault();event.stopPropagation();if(!event.repeat)showBulkSearch();return;
    }
    if(lineMenu.hidden||!lineTarget)return;
    if(event.target.closest?.("input,textarea,select")||
       (event.target.isContentEditable&&!view.contentDOM.contains(event.target)))return;
    let action=null;
    const key=event.key.toLowerCase();
    if((event.metaKey||event.ctrlKey)&&!event.altKey&&!event.shiftKey){
      action={b:"bold",i:"italic",k:"link"}[key];
    }else if(!event.metaKey&&!event.ctrlKey&&!event.altKey){
      action={"@":"search","#":"page","-":"task",c:"copy-line",d:"delete-line",delete:"delete-line",backspace:"delete-line"}[key];
    }
    if(!action)return;
    // Empty-line creation controls should not consume normal typing,
    // Backspace, Delete, or copy when there is no content.
    if(lineMenu.classList.contains("empty-line")&&!event.metaKey&&!event.ctrlKey)return;
    if(action==="bold"||action==="italic"){
      event.preventDefault();event.stopPropagation();
      if(!event.repeat){
        const line=view.state.doc.lineAt(lineTarget.from);
        hideLineActions();formatLineEmphasis(action,line);
      }
      return;
    }
    // Delete/Backspace remain normal editor keys while a caret is present.
    // D explicitly invokes the toolbar's delete action.
    if((key==="delete"||key==="backspace")&&view.hasFocus&&view.contentDOM.contains(event.target))return;
    const button=lineMenu.querySelector('[data-line="'+action+'"]');
    if(!button||button.disabled)return;
    event.preventDefault();event.stopPropagation();
    if(!event.repeat)button.click();
  },true);
  lineMenu.addEventListener("click",e=>{
    const button=e.target.closest("button");
    const kind=button===clearSectionButton?"clear-section":button?.dataset.line;
    if(!kind)return;
    if(!lineTarget||lineTarget.doc!==view.state.doc)return hideLineActions();
    const doc=view.state.doc,line=doc.lineAt(lineTarget.from);
    const start=line.from+prefixOf(line.text).offset;
    if(kind==="copy-line"){
      const {text}=copyTarget(line);
      const target=lineTarget;
      const failed=()=>{if(lineTarget===target)hideLineActions();flash("Copy unavailable.");};
      if(!navigator.clipboard)return failed();
      navigator.clipboard.writeText(text).then(()=>{
        if(lineTarget!==target||lineMenu.hidden)return;
        clearTimeout(hoverTimer);hoverTimer=null;hoverFrom=null;hoverGrace=false;
        markCopied(true);
        clearTimeout(copyFeedbackTimer);
        copyFeedbackTimer=setTimeout(()=>{if(lineTarget===target)hideLineActions();},550);
      },failed);
      return;
    }
    if(kind==="clear-section"){
      const changes=clearSectionRange(doc,line);
      hideLineActions();
      if(!changes)return;
      view.dispatch({selection:{anchor:line.from+prefixOf(line.text).offset}});
      view.dispatch({changes,selection:{anchor:line.to+1},scrollIntoView:true,annotations:isolateHistory.of("full"),userEvent:"delete.section.contents"});
      view.focus();return;
    }
    if(kind==="delete-line"){
      const section=sectionTag(line.text);
      const returnToAll=!!section&&view.state.field(focusedSection)?.from===line.from;
      const removal=deleteLineRange(doc,line);
      hideLineActions();
      if(section)revealSections();
      view.dispatch({selection:{anchor:line.from+prefixOf(line.text).offset}});
      view.dispatch({changes:removal,
        selection:{anchor:returnToAll?0:Math.min(removal.from,doc.length-(removal.to-removal.from))},
        scrollIntoView:returnToAll,annotations:isolateHistory.of("full"),userEvent:"delete.line"});
      view.focus();
      if(returnToAll)window.scrollTo(0,0);
      return;
    }
    if(kind==="page"){
      hideLineActions();
      if(!line.text.trim()){
        view.dispatch({changes:{from:line.to,insert:"#"},selection:{anchor:line.to+1},userEvent:"input.format"});view.focus();
      }else applySection([line]);return;
    }
    if(kind==="task"){
      const change=taskChange(line),empty=!line.text.trim();
      hideLineActions();view.dispatch({changes:change,selection:empty?{anchor:change.from+change.insert.length}:undefined,annotations:isolateHistory.of("full"),userEvent:"input.format"});view.focus();return;
    }
    if(["link","search"].includes(kind)){
      const existing=lineEditable.find(a=>kind==="search"?!!a.search:!a.search);
      const body=doc.sliceString(start,line.to);
      const action=existing??(kind==="search"?{start,end:line.to,creating:true,search:{name:"Google",query:body.trim(),mode:"default"}}:{start,end:line.to,creating:true,pair:{label:body.trim(),value:"",href:null}});
      if(existing)lineEditSelect.value=String(lineEditable.indexOf(existing));
      // Create/edit fields are displayed in the same menu, not a second popup.
      showInlineAction(action);
      if(kind==="search"){queryInput.focus();queryInput.select();}
      else if(!body.trim())labelInput.focus();else urlInput.focus();
      return;
    }
    hideLineActions();

  });
  selectionMenu.addEventListener("click",e=>{
    const kind=e.target.closest("button")?.dataset.format;
    if(kind==="search")showBulkSearch();else if(kind)formatSelection(kind);
  });
  document.addEventListener("pointerdown",event=>{
    if(!lineMenu.contains(event.target)){
      if(!lineMenu.hidden)hideLineActions();
    }
    if(!selectionMenu.contains(event.target)&&!parent.contains(event.target))hideSelectionActions();
  });
  function positionBox(box,rect) {
    if(!rect) rect={left:16,top:32,bottom:52};
    const w=box.offsetWidth||220,h=box.offsetHeight||120;
    const height=window.visualViewport?.height||innerHeight;
    box.style.left=Math.max(8,Math.min(rect.left,innerWidth-w-8))+"px";
    box.style.top=Math.max(8,rect.bottom+h+8<height?rect.bottom+6:rect.top-h-6)+"px";
  }
  function hideSuggestions() { suggestion=null; selected=-1; suggestions.hidden=true; }
  function renderSuggestions(v) {
    if(document.hidden || (!v.hasFocus && !isMobile())) return hideSuggestions();
    const {head,empty}=v.state.selection.main;
    const line=v.state.doc.lineAt(head);
    if(head!==line.to) return hideSuggestions();
    const prefix=prefixOf(line.text).offset;
    const match=empty && /^(\s*)@(?:([a-z0-9_-]*)|([ \t]+))$/i.exec(line.text.slice(prefix,head-line.from));
    if(!match) return hideSuggestions();
    const term=(match[2]??"").toLowerCase();
    const names=getShortcuts().map(row=>row.name).filter(name=>name.toLowerCase().startsWith(term));
    // A nonmatching word is a normal Google query, not an autocomplete menu.
    if(term&&!names.length)return hideSuggestions();
    names.push(null); // Edit shortcuts remains accessible from a bare @.
    const start=line.from+prefix+match[1].length;
    if(!suggestion || suggestion.start!==start || suggestion.head!==head) selected=-1;
    suggestion={start,head,names};
    selected=Math.min(selected,names.length-1);
    suggestions.replaceChildren(...names.map((name,i)=>{
      const button=document.createElement("button");
      button.type="button"; button.textContent=name?"@"+name:"Edit shortcuts";
      if(name===null)button.className="edit-shortcuts";
      button.setAttribute("role","option");
      button.setAttribute("aria-selected",String(i===selected));
      button.addEventListener("pointerdown",e=>e.preventDefault());
      button.addEventListener("click",()=>chooseSuggestion(i));
      return button;
    }));
    suggestions.hidden=false;
    if(selected>=0) {
      const row=suggestions.children[selected];
      if(row) {
        const top=row.offsetTop,bottom=top+row.offsetHeight;
        if(top<suggestions.scrollTop)suggestions.scrollTop=top;
        else if(bottom>suggestions.scrollTop+suggestions.clientHeight)suggestions.scrollTop=bottom-suggestions.clientHeight;
      }
    }
    let rect;
    try { rect=v.coordsAtPos(head); } catch {}
    positionBox(suggestions,rect);
  }
  function chooseSuggestion(i=Math.max(0,selected)) {
    if(!suggestion) return false;
    const {start,head,names}=suggestion;
    hideSuggestions();
    if(names[i]===null) {
      if(/^@\s*$/.test(view.state.sliceDoc(start,head))) view.dispatch({changes:{from:start,to:head,insert:""},selection:{anchor:start},userEvent:"input.complete"});
      openShortcutEditor(); return true;
    }
    const insert="@"+names[i]+" ";
    view.dispatch({changes:{from:start,to:head,insert},selection:{anchor:start+insert.length},userEvent:"input.complete"});
    view.focus();
    return true;
  }
  function stepSuggestion(delta) {
    if(!suggestion) return false;
    selected=selected<0?(delta>0?0:suggestion.names.length-1):(selected+delta+suggestion.names.length)%suggestion.names.length;
    renderSuggestions(view); return true;
  }
  function shortcutRow(row={name:"",template:""}) {
    const wrapper=document.createElement("div");
    wrapper.className="shortcut-row";
    const name=document.createElement("input");
    name.name="shortcut-name"; name.placeholder="Name"; name.setAttribute("aria-label","Shortcut name"); name.value=row.name; name.autocomplete="off";
    const template=document.createElement("input");
    template.name="shortcut-url"; template.placeholder="https://example.com/search?q=$"; template.setAttribute("aria-label","Search URL"); template.value=row.template; template.inputMode="url"; template.autocomplete="off";
    const remove=document.createElement("button");
    remove.type="button"; remove.className="remove-shortcut"; remove.textContent="×"; remove.setAttribute("aria-label","Remove shortcut");
    remove.addEventListener("click",()=>wrapper.remove());
    wrapper.append(name,template,remove);
    return wrapper;
  }
  function populateShortcuts(rows) {
    shortcutList.replaceChildren(...rows.map(shortcutRow));
    shortcutError.textContent="";
  }
  function openShortcutEditor() {
    hide(); hideSuggestions(); closeLinkEditor();closeSearchEditor(); populateShortcuts(getShortcuts());
    if(shortcutDialog.showModal) shortcutDialog.showModal(); else shortcutDialog.setAttribute("open","");
    shortcutDialog.querySelector("[data-add]").focus();
  }
  function closeShortcutEditor() {
    if(shortcutDialog.close) shortcutDialog.close(); else shortcutDialog.removeAttribute("open");
    view.focus();
  }
  function refreshShortcutFormatting() {
    for(const [name,state] of pages) if(state!==view.state) pages.set(name,state.update({effects:refreshSearches.of(null)}).state);
    view.dispatch({effects:refreshSearches.of(null)});
    hideSuggestions();
  }
  shortcutList.addEventListener("input",()=>{shortcutError.textContent="";});
  shortcutDialog.querySelector("[data-add]").addEventListener("click",()=>{
    const row=shortcutRow(); shortcutList.append(row); row.querySelector("input").focus();
  });
  shortcutDialog.querySelector("[data-reset]").addEventListener("click",()=>populateShortcuts(defaultShortcuts()));
  shortcutDialog.querySelector("[data-cancel]").addEventListener("click",closeShortcutEditor);
  shortcutDialog.addEventListener("cancel",e=>{e.preventDefault();closeShortcutEditor();});
  shortcutDialog.querySelector("form").addEventListener("submit",e=>{
    e.preventDefault();
    const rows=Array.from(shortcutList.querySelectorAll(".shortcut-row"),row=>({
      name:row.querySelector("[name=shortcut-name]").value,template:row.querySelector("[name=shortcut-url]").value,
    })).filter(row=>row.name.trim()||row.template.trim());
    try { saveShortcuts(rows); }
    catch(error) { shortcutError.textContent=error.name==="QuotaExceededError"?"Unable to save settings in this browser.":error.message;return; }
    refreshShortcutFormatting();
    closeShortcutEditor();
  });
  window.addEventListener("storage",event=>{if(event.key===SEARCH_KEY){reloadShortcuts();refreshShortcutFormatting();}});
  function linkPair(action) {
    if(!action)return null;
    if(action.pair) return action.pair;
    if(action.dest && !action.dest.startsWith("#") && action.style!=="link search" && action.dest!=="toggle") {
      const value=view.state.sliceDoc(action.start,action.end);
      return {label:compactLabel(action.dest),value,href:action.dest};
    }
    return null;
  }
  function restoreStandalone(form){
    if(lineFields.contains(form))parent.closest("main").append(form);
  }
  function closeLinkEditor() { popup.hidden=true; popupAction=null;restoreStandalone(popup); }
  function closeSearchEditor(){searchPopup.hidden=true;searchAction=null;searchPopup.classList.remove("bulk");restoreStandalone(searchPopup);}
  function closeEditingForm(form){
    const embedded=lineFields.contains(form);
    if(form===popup)closeLinkEditor();else closeSearchEditor();
    if(embedded)hideLineActions();
  }
  function canEditAction(action){return !!(action?.search||linkPair(action));}
  function showActionEditor(action){if(action?.search)showSearchEditor(action);else showLinkEditor(action);}
  function googleDefault(row){return row.name.toLowerCase()==="google"&&row.template===SEARCHES.Google;}
  function populateSearchDestinations(){
    const rows=getShortcuts();
    const options=[{value:DEFAULT_GOOGLE,label:rows.some(row=>row.name.toLowerCase()==="google"&&!googleDefault(row))?"Google (default)":"Google"},...rows.filter(row=>!googleDefault(row)).map(row=>({value:row.name,label:row.name}))];
    destinationInput.replaceChildren(...options.map(({value,label})=>{const el=document.createElement("option");el.value=value;el.textContent=label;return el;}));
    return rows;
  }
  function showBulkSearch(){
    const doc=view.state.doc,actions=[...view.state.field(layout).actions.values()];
    const lines=selectionLines().flatMap(line=>{
      const start=line.from+prefixOf(line.text).offset,body=line.text.slice(start-line.from).trim();
      if(!body||sectionTag(line.text)||linePair(line.text))return [];
      const action=actions.find(a=>a.start>=start&&a.end===line.to&&a.search);
      if(!action&&actions.some(a=>a.start>=start&&a.end<=line.to&&a.dest!=="toggle"))return [];
      const query=action?.search.query??body;
      return query?[{from:start,to:line.to,query}]:[];
    });
    if(!lines.length)return;
    const rect=selectionMenu.getBoundingClientRect();
    hideLineActions();hideSelectionActions();closeLinkEditor();closeSearchEditor();
    populateSearchDestinations();
    const placeholder=document.createElement("option");
    placeholder.value="";placeholder.textContent="Choose destination";placeholder.disabled=true;
    destinationInput.prepend(placeholder);destinationInput.value="";
    searchAction={bulk:lines,doc};
    searchPopup.classList.add("bulk");searchPopup.hidden=false;queryInput.value="";queryInput.setCustomValidity("");
    positionBox(searchPopup,rect);destinationInput.focus();
    try{destinationInput.showPicker?.();}catch{}
  }
  function applyBulkSearch(){
    const {bulk,doc}=searchAction??{};
    const value=destinationInput.value;
    if(!bulk||!value)return;
    if(view.state.doc!==doc){closeSearchEditor();return;}
    const rows=getShortcuts(),alias=value===DEFAULT_GOOGLE?rows.find(googleDefault)?.name:rows.find(r=>r.name===value)?.name;
    if(!alias&&value!==DEFAULT_GOOGLE)return;
    const changes=bulk.map(({from,to,query})=>{
      const insert=alias?"@"+alias+" "+query:"@ "+query;
      return {from,to,insert};
    });
    closeSearchEditor();view.dispatch({changes,annotations:isolateHistory.of("full"),userEvent:"input.format"});
    view.focus();
  }
  function showSearchEditor(action,embedded=false){
    if(!action?.search)return;
    hide();hideSuggestions();if(!embedded)hideLineActions();closeLinkEditor();
    if(embedded)lineFields.append(searchPopup);else restoreStandalone(searchPopup);
    const rows=populateSearchDestinations();
    const meta=action.search;
    const row=rows.find(row=>row.name.toLowerCase()===meta.name.toLowerCase());
    const selected=meta.mode==="default"||row&&googleDefault(row)?DEFAULT_GOOGLE:row?.name;
    if(!selected)return;
    destinationInput.value=selected;
    queryInput.value=meta.query;
    queryInput.setCustomValidity("");
    searchAction={...action,selected,original:view.state.sliceDoc(action.start,action.end),doc:view.state.doc};
    searchPopup.hidden=false;
    let rect;try{rect=view.coordsAtPos(action.start);}catch{}
    if(!embedded){positionBox(searchPopup,rect);queryInput.focus();queryInput.select();}
  }
  searchPopup.addEventListener("submit",event=>{
    event.preventDefault();
    if(!searchAction)return;
    if(searchAction.bulk){applyBulkSearch();return;}
    const {start,end,search,selected,original,doc}=searchAction;
    if(view.state.doc!==doc||view.state.sliceDoc(start,end)!==original){closeEditingForm(searchPopup);flash("The note changed. Open the search form again.");return;}
    const query=queryInput.value.trim(),value=destinationInput.value,rows=getShortcuts();
    let insert;
    if(!searchAction.creating&&value===selected&&query===search.query){closeEditingForm(searchPopup);view.focus();return;}
    const alias=value===DEFAULT_GOOGLE?rows.find(googleDefault)?.name:rows.find(row=>row.name===value)?.name;
    if(value!==DEFAULT_GOOGLE&&!alias){closeEditingForm(searchPopup);flash("That shortcut changed. Open the search form again.");return;}
    const sameInherited=search.mode==="inherited"&&value===selected&&query&&!/^[@/#]/.test(query)&&!webAddress(query)&&!linePair(query);
    if(sameInherited)insert=query;
    else if(value===DEFAULT_GOOGLE){
      if(!query){
        if(!alias){queryInput.setCustomValidity("Enter a Google search query.");queryInput.reportValidity();return;}
        insert="@"+alias;
      }else if(search.mode==="explicit"&&value===selected&&alias)insert="@"+alias+" "+query;
      else{
        const first=/^([a-z][\w-]*)(?:\s|$)/i.exec(query)?.[1];
        insert="@"+(rows.some(row=>row.name.toLowerCase()===first?.toLowerCase())?" ":"")+query;
      }
    }else insert="@"+alias+(query?" "+query:"");
    closeEditingForm(searchPopup);
    view.dispatch({changes:{from:start,to:end,insert},selection:{anchor:start+insert.length},effects:edit.of(-1),userEvent:"input.complete"});
    view.focus();
  });
  queryInput.addEventListener("input",()=>queryInput.setCustomValidity(""));
  destinationInput.addEventListener("change",()=>{queryInput.setCustomValidity("");if(searchAction?.bulk)applyBulkSearch();});
  searchPopup.querySelector("[type=button]").addEventListener("click",()=>{closeEditingForm(searchPopup);view.focus();});
  searchPopup.addEventListener("keydown",e=>{
    if(e.key==="Escape"){e.preventDefault();e.stopPropagation();closeEditingForm(searchPopup);view.focus();}
    else if(e.key==="Enter" && !e.isComposing && e.target.matches("input")){e.preventDefault();searchPopup.requestSubmit();}
  });

  function createOrEditLink() {
    const a=currentAction();
    if(canEditAction(a)){showActionEditor(a);return true;}
    const {from,to}=view.state.selection.main;
    const selected=view.state.sliceDoc(from,to);
    if(selected.includes("\n")){flash("Select text on one line to add a link.");return true;}
    const label=webAddress(selected.trim())?"":selected.trim();
    showLinkEditor({start:from,end:to,creating:true,pair:{label,value:webAddress(selected.trim())?selected.trim():"",href:null}});
    return true;
  }
  function showLinkEditor(action,embedded=false) {
    const pair=linkPair(action);
    if(!pair)return;
    hide(); hideSuggestions();if(!embedded)hideLineActions();hideSelectionActions();closeSearchEditor();
    if(embedded)lineFields.append(popup);else restoreStandalone(popup);
    popupAction={...action,pair,original:view.state.sliceDoc(action.start,action.end),doc:view.state.doc};
    const isURL=action.creating||!!pair.href;
    labelInput.required=!action.creating;
    labelInput.placeholder=action.creating?"Auto-name from URL":"";
    labelInput.value=pair.label; urlInput.value=pair.value;
    urlInput.type="text";
    urlInput.inputMode=isURL?"url":"text";
    urlInput.setCustomValidity("");
    popup.querySelector("label[for=link-value]").textContent=isURL?"URL":"Value";
    popup.querySelector("button[type=submit]").textContent=action.creating?"Add link":"Save";
    popup.hidden=false;
    let rect;
    try { rect=view.coordsAtPos(action.start); } catch {}
    if(!embedded){positionBox(popup,rect);if(action.creating)urlInput.focus();else {labelInput.focus();labelInput.select();}}
  }
  popup.addEventListener("submit",event=>{
    event.preventDefault();
    if(!popupAction)return;
    const {start,end,pair,original,creating,doc}=popupAction;
    if(view.state.doc!==doc||view.state.sliceDoc(start,end)!==original) {closeEditingForm(popup);flash("The note changed. Open the link form again.");return;}
    const value=urlInput.value.trim();
    const href=webAddress(value);
    const label=labelInput.value.trim().replace(/[\r\n]+/g," ")||(creating&&href?compactLabel(href):"");
    if(!label || !value || ((creating||pair.href)&&!href)) {urlInput.setCustomValidity("Enter a valid web address.");urlInput.reportValidity();return;}
    urlInput.setCustomValidity("");
    const insert=href?titledLink(label,value):label+"="+value;
    closeEditingForm(popup);
    view.dispatch({changes:{from:start,to:end,insert},selection:{anchor:start+insert.length},effects:edit.of(-1),userEvent:"input.complete"});
    view.focus();
  });
  urlInput.addEventListener("input",()=>urlInput.setCustomValidity(""));
  popup.querySelector("[type=button]").addEventListener("click",()=>{closeEditingForm(popup);view.focus();});
  popup.addEventListener("keydown",e=>{
    if(e.key==="Escape"){e.preventDefault();e.stopPropagation();closeEditingForm(popup);view.focus();}
    else if(e.key==="Enter" && !e.isComposing && e.target.matches("input")){e.preventDefault();popup.requestSubmit();}
  });
  document.addEventListener("pointerdown",e=>{if(!popup.hidden&&!lineFields.contains(popup)&&!popup.contains(e.target))closeLinkEditor();if(!searchPopup.hidden&&!lineFields.contains(searchPopup)&&!searchPopup.contains(e.target))closeSearchEditor();});
  const pendingTitles=new Set();
  function mapPendingTitles(update) {
    for(const pending of pendingTitles) {
      let touched=false;
      update.changes.iterChangedRanges((from,to)=>{
        if(from<pending.to && to>pending.from || from===to && from>pending.from && from<pending.to)touched=true;
      });
      if(touched){pendingTitles.delete(pending);continue;}
      pending.from=update.changes.mapPos(pending.from,1);
      pending.to=update.changes.mapPos(pending.to,-1);
    }
  }
  async function enrichTitle(v,from,insert,value) {
    const pending={from,to:from+insert.length};
    pendingTitles.add(pending);
    const title=await pastedLinkTitle(value);
    if(!pendingTitles.delete(pending) || !title || v!==view)return;
    const line=v.state.doc.lineAt(pending.from);
    if(line.to!==pending.to || line.from+prefixOf(line.text).offset!==pending.from || v.state.sliceDoc(pending.from,pending.to)!==insert)return;
    if(!popup.hidden || !searchPopup.hidden)return;
    const replacement=titledLink(title,value);
    if(!replacement || replacement===insert)return;
    // Replace just the label/link representation, without selecting it or
    // stealing focus when the user has already started writing another line.
    v.dispatch({changes:{from:pending.from,to:pending.to,insert:replacement},effects:edit.of(-1),userEvent:"input.paste"});
  }
  function smartPaste(event,v) {
    const plain=event.clipboardData?.getData("text/plain")?.trim();
    if(!plain)return false;
    let value=plain,hint="";
    // Clipboard HTML is parsed only in an inert template; never render it.
    // A single copied anchor may already carry the actual title.
    const html=event.clipboardData?.getData("text/html");
    if(html){
      const template=document.createElement("template");
      template.innerHTML=html;
      const anchors=template.content.querySelectorAll("a[href]");
      if(anchors.length===1){
        const href=anchors[0].getAttribute("href"),url=webAddress(href??"");
        const label=anchors[0].textContent.trim();
        const text=template.content.textContent.trim().replace(/\s+/g," ");
        if(url && ((webAddress(plain)===url) || (!webAddress(plain)&&text===plain.replace(/\s+/g," ")&&label===plain))){
          if(!webAddress(plain))value=href;
          if(label&&!webAddress(label))hint=safeLinkLabel(label);
        }
      }
    }
    if(!webAddress(value))return false;
    const {from,to}=v.state.selection.main;
    const line=v.state.doc.lineAt(from), prefix=prefixOf(line.text);
    if(to!==line.to || from!==line.from+prefix.offset) return false;
    const selected=v.state.sliceDoc(from,to).trim();
    const explicitLabel=selected&&!webAddress(selected)?selected:hint;
    const videoId=!explicitLabel?youtubeVideoId(webAddress(value)):null;
    const label=explicitLabel || (videoId?"YouTube":compactLabel(webAddress(value)));
    const insert=titledLink(label,value);
    if(!insert)return false;
    event.preventDefault();
    v.dispatch({changes:{from,to,insert},selection:{anchor:from+insert.length},effects:edit.of(-1),userEvent:"input.paste"});
    if(!explicitLabel)void enrichTitle(v,from,insert,value);
    return true;
  }
  function copyHeadingSelection(event,v){
    if(!event.clipboardData)return false;
    const {from,to,empty}=v.state.selection.main;
    const line=v.state.doc.lineAt(from),section=sectionTag(line.text);
    if(!section||to>line.to||v.state.selection.ranges.length!==1)return false;
    const markerStart=line.from+section.start;
    const markerEnd=markerStart+/^#[ \t]*/.exec(line.text.slice(section.start))[0].length;
    if(!empty&&(from>=markerEnd||to<=markerStart))return false;
    const text=empty?section.name:v.state.doc.sliceString(from,Math.max(from,Math.min(to,markerStart)))+v.state.doc.sliceString(Math.min(to,Math.max(from,markerEnd)),to);
    event.clipboardData.setData("text/plain",text);event.preventDefault();return true;
  }
  const keys = [
    {key:"Backspace",run:v=>deleteHeadingBoundary(v,true)||deleteTaskMarker(v,true)||deleteVisible(v,true)},
    {key:"Delete",run:v=>deleteHeadingBoundary(v,false)||deleteTaskMarker(v,false)||deleteVisible(v,false)},
    {key:"ArrowDown",run:()=>stepSuggestion(1)},
    {key:"ArrowUp",run:()=>stepSuggestion(-1)},
    {key:"Tab",run:v=>suggestion?chooseSuggestion():indentMore(v)},
    {key:"Shift-Tab",run:indentLess},
    {key:"Enter",run:enter},
    {key:"Shift-Enter",run:insertNewline},
    {key:"Escape",run:()=>{
      if(!lineMenu.hidden){hideLineActions();return true;}
      if(!selectionMenu.hidden){hideSelectionActions();return true;}
      if(suggestion){hideSuggestions();return true;}
      if(!popup.hidden){closeLinkEditor();return true;}
      if(!searchPopup.hidden){closeSearchEditor();return true;}
      if(shortcutDialog.open){closeShortcutEditor();return true;}
      hide();finish();view.contentDOM.blur();
      view.dispatch({effects:syntaxFocus.of(false)});
      return true;
    }},
    {key:"Mod-Enter",run:()=>{const a=currentAction(); if(!a)return false;activate(a);return true;}},
    {key:"Mod-b",run:()=>keyboardEmphasis("bold")},
    {key:"Mod-i",run:()=>keyboardEmphasis("italic")},
    {key:"Mod-k",run:createOrEditLink},
    {key:"Alt-Enter",run:()=>{const a=currentAction();if(!canEditAction(a))return false;showActionEditor(a);return true;}},
  ];
  function stateFor(name,text,anchor=text.length) {
    return EditorState.create({doc:text,selection:{anchor},extensions:[
      history(),layout,focusedSection,preserveEmphasis,EditorView.lineWrapping,
      EditorView.contentAttributes.of({"aria-label":"Linksaw — "+name,spellcheck:"false",autocapitalize:"off",autocomplete:"off"}),
      keymap.of([...keys,...historyKeymap,...defaultKeymap]),
      EditorView.domEventHandlers({paste:smartPaste,copy:copyHeadingSelection}),
      EditorView.updateListener.of(update=>{
        if(update.focusChanged || update.selectionSet || update.docChanged)queueMicrotask(()=>{
          if(view===update.view && view.state.field(layout).focused!==view.hasFocus) view.dispatch({effects:syntaxFocus.of(view.hasFocus)});
        });
        if (update.docChanged || update.selectionSet) {hide();renderSuggestions(update.view);}
        if(update.docChanged){
          mobileToolbar=false;
          if(!lineMenu.hidden)hideLineActions();
        }
        if(update.docChanged || update.selectionSet || update.focusChanged)queueMicrotask(refreshActionUI);
        pages.set(name,update.state);
        if (update.docChanged) {mapPendingTitles(update);change(update.state.doc.toString());}
      }),
    ]});
  }
  parent.addEventListener("pointermove",event=>{
    if(pointer&&Math.hypot(event.clientX-pointer.x,event.clientY-pointer.y)>8)clearTimeout(holdTimer);
    if(isMobile())return;
    if(lineMenu.classList.contains("has-editor"))return;
    const action=actionAt(event.target);
    if(hovered===action)return;
    hovered=action;
    // The destination is part of the hover toolbar, never its own floating popup.
    if(lineMenu.hidden || (lineTarget && action && view.state.doc.lineAt(action.start).from===lineTarget.from)){
      showDestination(action);
      if(!lineMenu.hidden){updateCopyLabel(view.state.doc.lineAt(lineTarget.from));positionLineMenu();}
    }else if(!lineMenu.hidden&&lineTarget){
      const row=event.target.closest?.(".cm-line");
      const at=rowAt(event);
      // Keep the last link's destination visible while moving from its
      // text through the row/gap into the toolbar.
      if(row&&at?.start===lineTarget.from){updateCopyLabel(view.state.doc.lineAt(lineTarget.from));positionLineMenu();}
    }
  });
  parent.addEventListener("pointerleave",event=>{
    if(lineMenu.contains(event.relatedTarget))return;
    if(lineMenu.hidden)hide();
  });
  let focusScrollReady=false,focusScrollGeneration=0,focusScrollY=0;
  function revealSections(){
    if(view?.state.field(focusedSection)){
      ++focusScrollGeneration;focusScrollReady=false;
      view.dispatch({effects:sectionFocus.of(null)});
    }
  }
  window.addEventListener("wheel",revealSections,{passive:true,capture:true});
  // A mobile browser may emit delayed scroll events while its address bar
  // settles or the editor aligns a section. Reveal only on a deliberate
  // page swipe, not as a result of opening or scrolling the sidebar.
  window.addEventListener("touchmove",event=>{
    if(!document.getElementById("page-sidebar")?.contains(event.target))revealSections();
  },{passive:true,capture:true});
  window.addEventListener("keydown",event=>{
    if(["PageUp","PageDown","Home","End","ArrowUp","ArrowDown"," "].includes(event.key)&&!view?.hasFocus)revealSections();
  },true);
  window.addEventListener("scroll",()=>{
    hide();
    if(!isMobile()&&focusScrollReady&&Math.abs(window.scrollY-focusScrollY)>2)revealSections();
  },true);
  window.addEventListener("blur",()=>{hide();hideSuggestions();});
  document.addEventListener("visibilitychange",()=>{if(document.hidden){hide();hideSuggestions();}});
  // Clicking an action must not move the caret onto its line.
  parent.addEventListener("mousedown",event=>{
    const action=actionAt(event.target);
    if (event.button === 0 && action && !event.shiftKey) event.preventDefault();
  },true);
  parent.addEventListener("pointerdown",event=>{
    clearTimeout(holdTimer); held=false;
    pointer={x:event.clientX,y:event.clientY,action:actionAt(event.target)};
    if(pointer.action && event.button===0 && !event.shiftKey)event.preventDefault();
    if((event.pointerType==="touch"||isMobile()) && pointer.action && canEditAction(pointer.action)) {
      holdTimer=setTimeout(()=>{held=true;showActionEditor(pointer.action);},480);
    }
  },true);
  parent.addEventListener("pointerup",()=>clearTimeout(holdTimer),true);
  parent.addEventListener("pointercancel",()=>{clearTimeout(holdTimer);pointer=null;},true);
  parent.addEventListener("contextmenu",event=>{
    const action=actionAt(event.target);
    if(isMobile()&&action&&canEditAction(action)){event.preventDefault();clearTimeout(holdTimer);held=true;showActionEditor(action);}
  });
  parent.addEventListener("click",event=>{
    const down = pointer;
    pointer = null;
    clearTimeout(holdTimer);
    if(held){held=false;event.preventDefault();return;}
    if (!down || event.shiftKey || Math.hypot(event.clientX-down.x,event.clientY-down.y)>6) return;
    if(!down.action){
      if(isMobile())mobileToolbar=true;
      if(isMobile()&&view.state.selection.main.empty){
        const row=rowAt(event);
        if(row && view.state.doc.lineAt(view.state.selection.main.head).from!==row.start){
          const line=view.state.doc.lineAt(row.start);
          let pos;try{pos=view.posAtCoords({x:event.clientX,y:event.clientY},false);}catch{}
          const anchor=Math.max(line.from,Math.min(line.to,pos??line.to));
          view.focus();view.dispatch({selection:{anchor},effects:syntaxFocus.of(true)});
        }
      }
      if(view.state.selection.main.empty){
        const a=currentAction();
        if(a && a.dest!=="toggle" && a.end===view.state.selection.main.head)view.dispatch({effects:edit.of(-1)});
      }
      if(isMobile()||!view.state.doc.lineAt(view.state.selection.main.head).text.trim())queueMicrotask(refreshActionUI);
      return;
    }
    if (event.altKey) {
      if(canEditAction(down.action)) showActionEditor(down.action);
      else { view.focus(); view.dispatch({selection:{anchor:down.action.start},effects:syntaxFocus.of(true)}); }
      return;
    }
    // Opening is not editing. If the link was already being edited, collapse
    // its raw notation before opening; otherwise leave the existing caret alone.
    if(down.action.dest && down.action.dest!=="toggle" && view.state.field(layout).activeLine===view.state.doc.lineAt(down.action.start).from){
      view.contentDOM.blur();
      view.dispatch({effects:syntaxFocus.of(false)});
    }
    activate(down.action);
  });
  // Beside a complete web link, the existing left margin is an edit target.
  // On other lines it places the caret at the true source start.
  const main=parent.closest("main");
  let marginPointer=null;
  function leadingLink(line){
    const start=line.from+prefixOf(line.text).offset;
    const action=view.state.field(layout).actions.get(start);
    return action&&action.end===line.to&&canEditAction(action)?action:null;
  }
  function rowAt(event){
    if(!view || parent.inert || popup.contains(event.target)||searchPopup.contains(event.target)||suggestions.contains(event.target)||shortcutDialog.contains(event.target)||lineMenu.contains(event.target)||selectionMenu.contains(event.target))return null;
    const rect=view.contentDOM.getBoundingClientRect();
    if(!rect.width||!rect.height||event.clientY<rect.top || event.clientY>rect.bottom)return null;
    const y=event.clientY-view.documentTop;
    const block=view.lineBlockAtHeight(y);
    if(y<block.top || y>block.bottom)return null;
    const line=view.state.doc.lineAt(block.from);
    const focused=view.state.field(focusedSection);
    if(focused&&(line.from<focused.from||line.from>=focused.to))return null;
    const action=leadingLink(line);
    const label=action&&parent.querySelector('[data-start="'+action.start+'"]');
    const leftEdge=label?Math.max(rect.left,label.getBoundingClientRect().left):rect.left;
    return {start:line.from,action,label,leftEdge,block};
  }
  function marginStart(event){
    if(event.button!==0 || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey)return null;
    const row=rowAt(event);
    return row&&event.clientX<row.leftEdge?row:null;
  }
  function textRow(event){
    const row=rowAt(event);
    const node=event.target.closest?.(".cm-line");
    if(!row||!node||!view.state.doc.lineAt(row.start).text.trim())return null;
    if(event.target.closest?.(".search-home"))return row;
    // Test rendered text ranges, not the full-width CodeMirror line box.
    // Each wrapped visual line has its own range rectangle.
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    while(walker.nextNode()){
      const text=walker.currentNode;
      const first=text.data.search(/\S/);
      if(first<0 || text.parentElement.closest(".task,.task-source,[hidden]"))continue;
      const style=getComputedStyle(text.parentElement);
      if(style.visibility!=="visible"||style.display==="none")continue;
      range.setStart(text,first);
      range.setEnd(text,text.data.trimEnd().length);
      for(const rect of range.getClientRects()){
        if(rect.width>0&&rect.height>0&&event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom)return row;
      }
    }
    return null;
  }
  function approachingToolbar(event){
    if(!lineTarget||lineMenu.hidden||lineTarget.doc!==view.state.doc)return false;
    const menu=lineMenu.getBoundingClientRect(),block=view.lineBlockAt(lineTarget.from);
    const top=view.documentTop+block.top,bottom=view.documentTop+block.bottom;
    const anchor=hoverAnchor?.x??menu.left;
    // Allow moving sideways across the source row or diagonally through the
    // gap to any toolbar button. Only an already-open toolbar gets this grace.
    return event.clientX>=Math.min(anchor,menu.left)-12&&event.clientX<=Math.max(anchor,menu.right)+12&&
      event.clientY>=Math.min(top,menu.top)-8&&event.clientY<=Math.max(bottom,menu.bottom)+8;
  }
  function scheduleHover(row,x=null,approach=false){
    const from=row?.start??null,grace=from===null&&approach;
    pendingHoverX=x;
    if(from===null&&copyFeedbackTimer!==null)return;
    if(from===hoverFrom&&hoverTimer!==null&&!grace&&!hoverGrace)return;
    clearTimeout(hoverTimer);hoverFrom=from;hoverGrace=grace;
    if(from!==null && lineTarget?.from===from&&!lineMenu.hidden){hoverTimer=null;return;}
    hoverTimer=setTimeout(()=>{
      hoverTimer=null;hoverGrace=false;
      if(lineMenu.classList.contains("has-editor"))return;
      if(from===null){hideLineActions();return;}
      const line=view.state.doc.lineAt(Math.min(from,view.state.doc.length));
      // Capture the current pointer when opening, not on every movement afterward.
      showLineAction(line,pendingHoverX);
    },from===null?(grace?450:120):350);
  }
  main.addEventListener("pointermove",event=>{
    if(isMobile()||lineMenu.classList.contains("has-editor"))return;
    if(lineMenu.contains(event.target)){clearTimeout(hoverTimer);hoverTimer=null;hoverFrom=null;hoverGrace=false;return;}
    if(event.buttons||!selectionMenu.hidden){hideLineActions();return;}
    const row=textRow(event);
    if(!row&&lineMenu.classList.contains("empty-line")&&rowAt(event)?.start===lineTarget?.from){clearTimeout(hoverTimer);hoverTimer=null;hoverFrom=null;hoverGrace=false;return;}
    scheduleHover(row,event.clientX,approachingToolbar(event));
  });
  main.addEventListener("pointerleave",()=>{if(!isMobile()&&!lineMenu.classList.contains("has-editor"))scheduleHover(null);});
  window.addEventListener("scroll",event=>{if(lineMenu.classList.contains("has-editor")){if(!lineMenu.contains(event.target))positionLineMenu();return;}hideLineActions();hideSelectionActions();if(isMobile())queueMicrotask(refreshActionUI);},true);
  function onResize(){if(!lineMenu.hidden){positionLineMenu();return;}hideLineActions();hideSelectionActions();queueMicrotask(refreshActionUI);}
  window.addEventListener("resize",onResize);
  window.visualViewport?.addEventListener("resize",onResize);
  main.addEventListener("pointerdown",event=>{
    const target=marginStart(event);
    if(!target)return;
    event.preventDefault();
    marginPointer={id:event.pointerId,x:event.clientX,y:event.clientY,...target};
  },true);
  main.addEventListener("pointercancel",()=>{marginPointer=null;});
  main.addEventListener("pointerup",event=>{
    const down=marginPointer;
    marginPointer=null;
    if(!down || down.id!==event.pointerId || Math.hypot(event.clientX-down.x,event.clientY-down.y)>8)return;
    event.preventDefault();
    hide();hideSuggestions();closeLinkEditor();closeSearchEditor();
    const action=down.action&&leadingLink(view.state.doc.lineAt(down.start));
    if(action){
      hideSelectionActions();
      const line=view.state.doc.lineAt(down.start);
      showLineAction(line,down.x);if(lineEditable.length)showInlineAction(lineEditable[0]);return;
    }
    const line=view.state.doc.lineAt(down.start),heading=prefixOf(line.text).heading;
    const anchor=heading?line.from+heading.end:down.start;
    view.dispatch({selection:{anchor},effects:syntaxFocus.of(true),scrollIntoView:true});
    view.focus();
    view.dispatch({selection:{anchor},scrollIntoView:true});
  });
  main.addEventListener("click",event=>{if(marginStart(event)!==null)event.preventDefault();});
  parent.addEventListener("focusout",()=>{hide();hideSuggestions();queueMicrotask(()=>{if (!view.hasFocus) finish();});});
  return {
    show(name,text,{focus=true}={}) {
      pendingTitles.clear();
      revealSections();
      hide(); hideSuggestions();  hideLineActions();hideSelectionActions();closeLinkEditor();closeSearchEditor();
      parent.inert = false;
      const previous = pages.get(name);
      const state = previous?.doc.toString()===text ? previous : stateFor(name,text);
      if (view) view.setState(state);
      else view = new EditorView({parent,state});
      document.title = name==="home" ? "Linksaw" : name+" — Linksaw";
      if (focus&&!matchMedia("(pointer:coarse)").matches) view.focus();
      if(view.state.field(layout).focused!==view.hasFocus) view.dispatch({effects:syntaxFocus.of(view.hasFocus)});
      pages.set(name,view.state);
    },
    sync(name,text) {
      if (view && view.state.doc.toString()!==text) {
        pendingTitles.clear();hideLineActions();hideSelectionActions();
        view.setState(stateFor(name,text,Math.min(view.state.selection.main.head,text.length)));
      }
    },
    reorder(text,anchor) {
      if(text===view.state.doc.toString())return;
      revealSections();hideLineActions();hideSelectionActions();
      view.dispatch({changes:{from:0,to:view.state.doc.length,insert:text},selection:{anchor},annotations:isolateHistory.of("full"),userEvent:"move.section"});
      view.focus();
    },
    jumpTo(from,end=null) {
      hide();hideSuggestions();hideLineActions();hideSelectionActions();
      view.contentDOM.blur();
      const line=view.state.doc.lineAt(Math.min(from,view.state.doc.length));
      const anchor=line.from+prefixOf(line.text).offset;
      const generation=++focusScrollGeneration;
      focusScrollReady=false;
      view.dispatch({selection:{anchor},effects:[syntaxFocus.of(false),sectionFocus.of(end===null?null:{from:line.from,to:end}),EditorView.scrollIntoView(anchor,{y:"start",yMargin:72})]});
      if(end!==null)requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(generation!==focusScrollGeneration)return;
        focusScrollY=window.scrollY;
        focusScrollReady=true;
      }));
    },
    lock() { parent.inert = true;hideLineActions();hideSelectionActions(); },
    reset() { pendingTitles.clear();pages.clear(); },
  };
}
