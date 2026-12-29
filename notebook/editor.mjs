import {EditorState, StateEffect, StateField} from "@codemirror/state";
import {EditorView, Decoration, WidgetType, keymap} from "@codemirror/view";
import {defaultKeymap, history, historyKeymap, insertNewline} from "@codemirror/commands";
import {namedValue, formatLine} from "./format.mjs";

const edit = StateEffect.define();
const revise = StateEffect.define();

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

// Text, clipboard selections, undo and shared snapshots always use the source.
// Replacement widgets affect only how completed name=value lines are displayed.
function format(doc, editing = -1, revising = false) {
  const marks = [], replacements = [], actions = new Map();
  function mark(style, start, end, dest) {
    if (start === end) {
      marks.push(Decoration.line({class:style}).range(start));
      return;
    }
    const attributes = {};
    if (dest) {
      actions.set(start, {start,end,dest,style});
      attributes["data-start"] = String(start);
    }
    const tagName = style === "strong" || style === "em" ? style : "span";
    marks.push(Decoration.mark({class:style,tagName,attributes}).range(start,end));
  }
  for (let n=1;n<=doc.lines;n++) {
    const {text,from,to} = doc.line(n);
    const pair = namedValue(text);
    if (!pair) formatLine(text,from,mark);
    else if (editing !== from) {
      const range = Decoration.replace({widget:new Label(pair,from)}).range(from,to);
      replacements.push(range);
      marks.push(range);
      actions.set(from,{start:from,end:to,pair});
    }
  }
  return {editing,revising,actions,decorations:Decoration.set(marks,true),atoms:Decoration.set(replacements)};
}

const layout = StateField.define({
  create: state => format(state.doc),
  update(old,tr) {
    const cursor = tr.newSelection.main;
    const line = tr.newDoc.lineAt(cursor.head);
    let {editing, revising} = old;
    if (editing !== line.from) revising = false;
    if (tr.docChanged) {
      editing = revising || tr.isUserEvent("input.type") || tr.isUserEvent("delete") ? line.from : -1;
    }
    if (editing !== line.from) editing = -1;
    for (const effect of tr.effects) {
      if (effect.is(edit)) { editing = effect.value; revising = false; }
      if (effect.is(revise)) { editing = effect.value; revising = true; }
    }
    if (editing === old.editing && revising === old.revising && !tr.docChanged) return old;
    return format(tr.newDoc,editing,revising);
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
  let view, pointer, hovered;
  function hide() { preview.hidden = true; hovered = null; }
  function actionAt(target) {
    const node = target.closest("[data-start]");
    return node && view.state.field(layout).actions.get(Number(node.dataset.start));
  }
  function reveal(action) {
    hide();
    view.focus();
    view.dispatch({
      effects:revise.of(action.start),
      selection:{anchor:action.start+action.pair.label.length+1,head:action.end},
      scrollIntoView:true,
    });
  }
  function activate(action) {
    hide();
    const {pair,dest,start} = action;
    if (pair) {
      if (pair.href) window.open(pair.href,"_blank","noopener,noreferrer");
      else {
        const failed = () => {
          if (view.state.field(layout).actions.get(start) === action) reveal(action);
          flash("Copy unavailable. Select the value and press ⌘C or Ctrl+C.");
        };
        if (!navigator.clipboard) return failed();
        navigator.clipboard.writeText(pair.value).then(()=>flash("Copied"),failed);
      }
    } else if (dest === "toggle") {
      const from = start+3;
      view.dispatch({changes:{from,to:from+1,insert:view.state.sliceDoc(from,from+1)===" "?"x":" "},userEvent:"input.toggle"});
    } else if (dest.startsWith("#")) go(dest.slice(1));
    else window.open(dest,"_blank","noopener,noreferrer");
  }
  function finish() {
    const start = view.state.field(layout).editing;
    if (start < 0 || !namedValue(view.state.doc.lineAt(start).text)) return false;
    view.dispatch({effects:edit.of(-1),selection:{anchor:view.state.doc.lineAt(start).to}});
    return true;
  }
  function enter({state}) {
    const pos = state.selection.main;
    const line = state.doc.lineAt(pos.head);
    const data = state.field(layout);
    const mobile = matchMedia("(pointer:coarse)").matches;
    if (!mobile && data.revising && finish()) return true;
    if (line.from === data.editing && namedValue(line.text) && (pos.empty || (mobile && data.revising))) {
      view.dispatch({changes:{from:line.to,insert:"\n"},selection:{anchor:line.to+1},
        effects:edit.of(-1),userEvent:"input.complete",scrollIntoView:true});
      return true;
    }
    // Touch keyboards use Return for writing, not link activation.
    if (mobile || !pos.empty || pos.head !== line.to) return false;
    const action = data.actions.get(line.from+line.text.length-line.text.trimStart().length);
    if (action && (action.style==="link search" || (action.style==="link page" && line.text.trim()===action.dest))) {
      activate(action);
      return true;
    }
    return false;
  }
  function currentAction() {
    const pos = view.state.selection.main.head;
    return Array.from(view.state.field(layout).actions.values()).find(a=>a.start<=pos && pos<=a.end);
  }
  const keys = [
    {key:"Enter",run:enter},
    {key:"Shift-Enter",run:insertNewline},
    {key:"Escape",run:finish},
    {key:"Mod-Enter",run:()=>{const a=currentAction(); if(!a)return false;activate(a);return true;}},
    {key:"Alt-Enter",run:()=>{const a=currentAction(); if(!a?.pair)return false;reveal(a);return true;}},
  ];
  function stateFor(name,text,anchor=text.length) {
    return EditorState.create({doc:text,selection:{anchor},extensions:[
      history(),layout,EditorView.lineWrapping,
      EditorView.contentAttributes.of({"aria-label":"Linksaw — "+name,spellcheck:"false",autocapitalize:"off",autocomplete:"off"}),
      keymap.of([...keys,...historyKeymap,...defaultKeymap]),
      EditorView.updateListener.of(update=>{
        if (update.docChanged || update.selectionSet) hide();
        pages.set(name,update.state);
        if (update.docChanged) change(update.state.doc.toString());
      }),
    ]});
  }
  parent.addEventListener("pointermove",event=>{
    const action = actionAt(event.target);
    if (!action?.pair) return hide();
    if (hovered === action) return;
    hovered = action;
    preview.textContent = action.pair.value;
    preview.hidden = false;
    const r = event.target.getBoundingClientRect();
    preview.style.left = Math.max(8,Math.min(r.left,innerWidth-preview.offsetWidth-8))+"px";
    const above = r.top-preview.offsetHeight-8;
    preview.style.top = (above>=8 ? above : Math.min(r.bottom+8,innerHeight-preview.offsetHeight-8))+"px";
  });
  parent.addEventListener("pointerleave",hide);
  window.addEventListener("scroll",hide,true);
  window.addEventListener("blur",hide);
  // Clicking a collapsed label must not put the native caret inside the widget.
  parent.addEventListener("mousedown",event=>{
    if (event.button === 0 && actionAt(event.target)?.pair) event.preventDefault();
  },true);
  parent.addEventListener("pointerdown",event=>{
    pointer = {x:event.clientX,y:event.clientY,action:actionAt(event.target)};
  },true);
  parent.addEventListener("click",event=>{
    const down = pointer;
    pointer = null;
    if (!down?.action || event.shiftKey || Math.hypot(event.clientX-down.x,event.clientY-down.y)>6) return;
    if (event.altKey) {
      if (down.action.pair) reveal(down.action);
      return;
    }
    if (down.action.pair || view.state.selection.main.empty) activate(down.action);
  });
  parent.addEventListener("focusout",()=>{hide();queueMicrotask(()=>{if (!view.hasFocus) finish();});});
  return {
    show(name,text) {
      hide();
      parent.inert = false;
      const previous = pages.get(name);
      const state = previous?.doc.toString()===text ? previous : stateFor(name,text);
      if (view) view.setState(state);
      else view = new EditorView({parent,state});
      document.title = name==="home" ? "Linksaw" : name+" — Linksaw";
      if (!matchMedia("(pointer:coarse)").matches) view.focus();
      pages.set(name,state);
    },
    sync(name,text) {
      if (view && view.state.doc.toString()!==text) {
        view.setState(stateFor(name,text,Math.min(view.state.selection.main.head,text.length)));
      }
    },
    lock() { parent.inert = true; },
    reset() { pages.clear(); },
  };
}
