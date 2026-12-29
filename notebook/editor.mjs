import {EditorState, StateEffect, StateField} from "@codemirror/state";
import {EditorView, Decoration, WidgetType, keymap} from "@codemirror/view";
import {defaultKeymap, history, historyKeymap, insertNewline, indentMore, indentLess} from "@codemirror/commands";
import {linePair, prefixOf, formatLine, searchGroup, webAddress, compactLabel, safeLinkLabel, youtubeVideoId, youtubeTitle, titledVideoLink} from "./format.mjs";
import {SEARCH_KEY, getShortcuts, saveShortcuts, reloadShortcuts, defaultShortcuts, SEARCHES} from "./searches.mjs";

const edit = StateEffect.define();
const revise = StateEffect.define();
const refreshSearches=StateEffect.define();
const syntaxFocus=StateEffect.define();

class Label extends WidgetType {
  constructor(pair, from) { super(); this.pair = pair; this.from = from; }
  eq(other) {
    return other.from === this.from && other.pair.label === this.pair.label && other.pair.value === this.pair.value;
  }
  toDOM() {
    const node = document.createElement("span");
    node.className = "link named";
    node.textContent = this.pair.label;
    node.dataset.start = String(this.from);
    const action = this.pair.href ? "Open link" : "Copy text";
    node.setAttribute("role",this.pair.href ? "link" : "button");
    node.setAttribute("aria-label",action + ": " + this.pair.label);
    return node;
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
}

// Text, clipboard selections, undo and shared snapshots always use the source.
// Replacement widgets affect the display only; source is shown on the active line.
function format(doc, editing = -1, revising = false, activeLine = -1, focused = false, caret = -1) {
  const marks = [], replacements = [], actions = new Map();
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
    // Hide punctuation only on inactive lines. The document and undo history
    // retain it, and a caret on the line reveals the original notation.
    if((style==="syntax" && doc.lineAt(start).from!==activeLine) || (style==="link-syntax" && !expanded(start,actions.get(start)?.end??end,true))) {
      marks.push(Decoration.replace({}).range(start,end));
      return;
    }
    if(style==="task" || style==="compact") {
      actions.set(start,{start,end,dest,style,pair,inline:style==="compact"});
      if(style==="task"?doc.lineAt(start).from===activeLine:expanded(start,end))return;
      const widget=style==="task"?new Task(doc.sliceString(start,end),start):new Label(pair,start);
      const range=Decoration.replace({widget}).range(start,end);
      marks.push(range); replacements.push(range);
      return;
    }
    const attributes = {};
    if (dest) {
      actions.set(start, {start,end,dest,style,tooltip,search});
      attributes["data-start"] = String(start);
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
      if(!expanded(start,to,true)) {
        const range=Decoration.replace({widget:new Label(pair,start)}).range(start,to);
        replacements.push(range); marks.push(range);
      }
    }
    const group=searchGroup(text);
    if(group)groups.push({depth,name:group});
  }
  return {editing,revising,activeLine,focused,caret,actions,decorations:Decoration.set(marks,true),atoms:Decoration.set(replacements)};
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

export function createEditor({go,change,flash}) {
  const parent = document.querySelector("#editor");
  const preview = document.querySelector("#preview");
  const pages = new Map();
  const suggestions=document.querySelector("#suggestions");
  const popup=document.querySelector("#link-editor");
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
        navigator.clipboard.writeText(pair.value).then(()=>flash("Copied"),failed);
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
    const data=state.field(layout);
    if(line.from===data.editing && linePair(line.text) && (pos.empty||data.revising)) {
      view.dispatch({changes:{from:line.to,insert:"\n"},selection:{anchor:line.to+1},
        effects:edit.of(-1),userEvent:"input.complete",scrollIntoView:true});
      return true;
    }
    // Without an explicitly selected suggestion, Return is a writing action, never navigation.
    hideSuggestions();
    return false;
  }
  function currentAction() {
    const pos = view.state.selection.main.head;
    return Array.from(view.state.field(layout).actions.values()).find(a=>a.start<=pos && pos<=a.end);
  }
  function isMobile() { return matchMedia("(pointer:coarse)").matches; }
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
    names.push(null); // "Edit shortcuts" stays available even with no matching names.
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
  function closeLinkEditor() { popup.hidden=true; popupAction=null; }
  function closeSearchEditor(){searchPopup.hidden=true;searchAction=null;}
  function canEditAction(action){return !!(action?.search||linkPair(action));}
  function showActionEditor(action){if(action?.search)showSearchEditor(action);else showLinkEditor(action);}
  function googleDefault(row){return row.name.toLowerCase()==="google"&&row.template===SEARCHES.Google;}
  function showSearchEditor(action){
    if(!action?.search)return;
    hide();hideSuggestions();hideEditHint();closeLinkEditor();
    const rows=getShortcuts(),google=rows.find(googleDefault);
    const options=[{value:DEFAULT_GOOGLE,label:rows.some(row=>row.name.toLowerCase()==="google"&&!googleDefault(row))?"Google (default)":"Google"},...rows.filter(row=>!googleDefault(row)).map(row=>({value:row.name,label:row.name}))];
    destinationInput.replaceChildren(...options.map(({value,label})=>{const el=document.createElement("option");el.value=value;el.textContent=label;return el;}));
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
    positionBox(searchPopup,rect);
    queryInput.focus();queryInput.select();
  }
  searchPopup.addEventListener("submit",event=>{
    event.preventDefault();
    if(!searchAction)return;
    const {start,end,search,selected,original,doc}=searchAction;
    if(view.state.doc!==doc||view.state.sliceDoc(start,end)!==original){closeSearchEditor();flash("The note changed. Open the search form again.");return;}
    const query=queryInput.value.trim(),value=destinationInput.value,rows=getShortcuts();
    let insert;
    if(value===selected&&query===search.query){closeSearchEditor();view.focus();return;}
    const alias=value===DEFAULT_GOOGLE?rows.find(googleDefault)?.name:rows.find(row=>row.name===value)?.name;
    if(value!==DEFAULT_GOOGLE&&!alias){closeSearchEditor();flash("That shortcut changed. Open the search form again.");return;}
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
    closeSearchEditor();
    view.dispatch({changes:{from:start,to:end,insert},selection:{anchor:start+insert.length},effects:edit.of(-1),userEvent:"input.complete"});
    view.focus();
  });
  queryInput.addEventListener("input",()=>queryInput.setCustomValidity(""));
  destinationInput.addEventListener("change",()=>queryInput.setCustomValidity(""));
  searchPopup.querySelector("[type=button]").addEventListener("click",()=>{closeSearchEditor();view.focus();});
  searchPopup.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();closeSearchEditor();view.focus();}});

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
  function showLinkEditor(action) {
    const pair=linkPair(action);
    if(!pair)return;
    hide(); hideSuggestions();hideEditHint();closeSearchEditor();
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
    positionBox(popup,rect);
    // A tap can focus the fields on iOS even when Safari suppresses programmatic focus.
    if(action.creating)urlInput.focus();else {labelInput.focus();labelInput.select();}
  }
  popup.addEventListener("submit",event=>{
    event.preventDefault();
    if(!popupAction)return;
    const {start,end,pair,original,creating,doc}=popupAction;
    if(view.state.doc!==doc||view.state.sliceDoc(start,end)!==original) {closeLinkEditor();flash("The note changed. Open the link form again.");return;}
    const value=urlInput.value.trim();
    const href=webAddress(value);
    const label=labelInput.value.trim().replace(/[\r\n]+/g," ")||(creating&&href?compactLabel(href):"");
    if(!label || !value || ((creating||pair.href)&&!href)) {urlInput.setCustomValidity("Enter a valid web address.");urlInput.reportValidity();return;}
    urlInput.setCustomValidity("");
    const line=view.state.doc.lineAt(start);
    const prefix=prefixOf(line.text);
    const wholeLine=start===line.from+prefix.offset && end===line.to;
    const asNamed=label+"="+value;
    const insert=wholeLine&&linePair(asNamed)?.value===value?asNamed:href?"["+label.replace(/[\\\]]/g,"\\$&")+"]("+value+")":asNamed;
    closeLinkEditor();
    view.dispatch({changes:{from:start,to:end,insert},selection:{anchor:start+insert.length},effects:edit.of(-1),userEvent:"input.complete"});
    view.focus();
  });
  urlInput.addEventListener("input",()=>urlInput.setCustomValidity(""));
  popup.querySelector("[type=button]").addEventListener("click",()=>{closeLinkEditor();view.focus();});
  popup.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();closeLinkEditor();view.focus();}});
  document.addEventListener("pointerdown",e=>{if(!popup.hidden&&!popup.contains(e.target))closeLinkEditor();if(!searchPopup.hidden&&!searchPopup.contains(e.target))closeSearchEditor();});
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
  async function enrichVideo(v,from,insert,value,id) {
    const pending={from,to:from+insert.length};
    pendingTitles.add(pending);
    const title=await youtubeTitle(id);
    if(!pendingTitles.delete(pending) || !title || v!==view)return;
    const line=v.state.doc.lineAt(pending.from);
    if(line.to!==pending.to || line.from+prefixOf(line.text).offset!==pending.from || v.state.sliceDoc(pending.from,pending.to)!==insert)return;
    if(!popup.hidden || !searchPopup.hidden)return;
    const replacement=titledVideoLink(title,value);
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
    const insert=label+"="+value;
    if(linePair(insert)?.value!==value) return false;
    event.preventDefault();
    v.dispatch({changes:{from,to,insert},selection:{anchor:from+insert.length},effects:edit.of(-1),userEvent:"input.paste"});
    if(videoId)void enrichVideo(v,from,insert,value,videoId);
    return true;
  }
  const keys = [
    {key:"ArrowDown",run:()=>stepSuggestion(1)},
    {key:"ArrowUp",run:()=>stepSuggestion(-1)},
    {key:"Tab",run:v=>suggestion?chooseSuggestion():indentMore(v)},
    {key:"Shift-Tab",run:indentLess},
    {key:"Enter",run:enter},
    {key:"Shift-Enter",run:insertNewline},
    {key:"Escape",run:()=>{
      if(suggestion){hideSuggestions();return true;}
      if(!popup.hidden){closeLinkEditor();return true;}
      if(!searchPopup.hidden){closeSearchEditor();return true;}
      if(shortcutDialog.open){closeShortcutEditor();return true;}
      hide();finish();view.contentDOM.blur();
      view.dispatch({effects:syntaxFocus.of(false)});
      return true;
    }},
    {key:"Mod-Enter",run:()=>{const a=currentAction(); if(!a)return false;activate(a);return true;}},
    {key:"Mod-k",run:createOrEditLink},
    {key:"Alt-Enter",run:()=>{const a=currentAction();if(!canEditAction(a))return false;showActionEditor(a);return true;}},
  ];
  function stateFor(name,text,anchor=text.length) {
    return EditorState.create({doc:text,selection:{anchor},extensions:[
      history(),layout,EditorView.lineWrapping,
      EditorView.contentAttributes.of({"aria-label":"Linksaw — "+name,spellcheck:"false",autocapitalize:"off",autocomplete:"off"}),
      keymap.of([...keys,...historyKeymap,...defaultKeymap]),
      EditorView.domEventHandlers({paste:smartPaste}),
      EditorView.updateListener.of(update=>{
        if(update.focusChanged || update.selectionSet || update.docChanged)queueMicrotask(()=>{
          if(view===update.view && view.state.field(layout).focused!==view.hasFocus) view.dispatch({effects:syntaxFocus.of(view.hasFocus)});
        });
        if (update.docChanged || update.selectionSet) {hide();renderSuggestions(update.view);}
        pages.set(name,update.state);
        if (update.docChanged) {mapPendingTitles(update);change(update.state.doc.toString());}
      }),
    ]});
  }
  parent.addEventListener("pointermove",event=>{
    if(pointer&&Math.hypot(event.clientX-pointer.x,event.clientY-pointer.y)>8)clearTimeout(holdTimer);
    if(isMobile())return;
    const action = actionAt(event.target);
    const pair=action?.pair;
    const message=action?.tooltip??(pair&&(!pair.href||webAddress(pair.label)!==pair.href)?pair.value:null);
    if (!message) return hide();
    if (hovered === action) return;
    hovered = action;
    preview.textContent = message;
    preview.hidden = false;
    const r=(event.target.closest?.("[data-start]")??event.target).getBoundingClientRect();
    const w=preview.offsetWidth,h=preview.offsetHeight,gap=8;
    const right=r.right+gap,left=r.left-w-gap,above=r.top-h-gap,below=r.bottom+gap;
    const clamp=(value,min,max)=>Math.max(min,Math.min(value,max));
    if(right+w<=innerWidth-gap || left>=gap){
      preview.style.left=(right+w<=innerWidth-gap?right:left)+"px";
      preview.style.top=clamp(r.top+(r.height-h)/2,gap,innerHeight-h-gap)+"px";
    }else{
      preview.style.left=clamp(r.left,gap,innerWidth-w-gap)+"px";
      preview.style.top=(below+h<=innerHeight-gap?below:Math.max(gap,above))+"px";
    }
  });
  parent.addEventListener("pointerleave",hide);
  window.addEventListener("scroll",hide,true);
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
      if(view.state.selection.main.empty){
        const a=currentAction();
        if(a && a.dest!=="toggle" && a.end===view.state.selection.main.head)view.dispatch({effects:edit.of(-1)});
      }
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
  const linkEditHint=document.getElementById("link-edit-hint");
  function hideEditHint(){linkEditHint.hidden=true;main.classList.remove("link-edit-margin");}
  function leadingLink(line){
    const start=line.from+prefixOf(line.text).offset;
    const action=view.state.field(layout).actions.get(start);
    return action&&action.end===line.to&&canEditAction(action)?action:null;
  }
  function rowAt(event){
    if(!view || parent.inert || popup.contains(event.target)||searchPopup.contains(event.target)||suggestions.contains(event.target)||shortcutDialog.contains(event.target))return null;
    const rect=view.contentDOM.getBoundingClientRect();
    if(!rect.width||!rect.height||event.clientY<rect.top || event.clientY>rect.bottom)return null;
    const y=event.clientY-view.documentTop;
    const block=view.lineBlockAtHeight(y);
    if(y<block.top || y>block.bottom)return null;
    const line=view.state.doc.lineAt(block.from);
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
  main.addEventListener("pointermove",event=>{
    if(isMobile()||!popup.hidden||!searchPopup.hidden)return hideEditHint();
    const row=rowAt(event);
    if(!row?.action)return hideEditHint();
    const rect=row.label?.getBoundingClientRect();
    const top=rect?rect.top+(rect.height-24)/2:view.documentTop+(row.block.top+row.block.bottom-24)/2;
    linkEditHint.style.left=Math.max(0,row.leftEdge-30)+"px";
    linkEditHint.style.top=top+"px";
    linkEditHint.hidden=false;
    main.classList.toggle("link-edit-margin",event.clientX<row.leftEdge);
  });
  main.addEventListener("pointerleave",hideEditHint);
  window.addEventListener("scroll",hideEditHint,true);
  window.addEventListener("blur",hideEditHint);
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
    if(action){showActionEditor(action);return;}
    view.dispatch({selection:{anchor:down.start},effects:syntaxFocus.of(true),scrollIntoView:true});
    view.focus();
    view.dispatch({selection:{anchor:down.start},scrollIntoView:true});
  });
  main.addEventListener("click",event=>{if(marginStart(event)!==null)event.preventDefault();});
  parent.addEventListener("focusout",()=>{hide();hideSuggestions();queueMicrotask(()=>{if (!view.hasFocus) finish();});});
  return {
    show(name,text) {
      pendingTitles.clear();
      hide(); hideSuggestions(); hideEditHint(); closeLinkEditor();closeSearchEditor();
      parent.inert = false;
      const previous = pages.get(name);
      const state = previous?.doc.toString()===text ? previous : stateFor(name,text);
      if (view) view.setState(state);
      else view = new EditorView({parent,state});
      document.title = name==="home" ? "Linksaw" : name+" — Linksaw";
      if (!matchMedia("(pointer:coarse)").matches) view.focus();
      if(view.state.field(layout).focused!==view.hasFocus) view.dispatch({effects:syntaxFocus.of(view.hasFocus)});
      pages.set(name,view.state);
    },
    sync(name,text) {
      if (view && view.state.doc.toString()!==text) {
        pendingTitles.clear();
        view.setState(stateFor(name,text,Math.min(view.state.selection.main.head,text.length)));
      }
    },
    lock() { parent.inert = true; },
    reset() { pendingTitles.clear();pages.clear(); },
  };
}
