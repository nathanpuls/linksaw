import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { EditorView } from "@codemirror/view";
import { homepage } from "../scripts/build-home.mjs";
import { migrateNote, migrateV2Note, migrateSections } from "../notebook/migrate.mjs";
import { namedValue, youtubeVideoId, compactLabel, pageAnchors } from "../notebook/format.mjs";

const html = homepage();
function notebook(t, text, {mobile=false,fetch,pages={}}={}) {
  const opened = [], copied = [];
  const dom = new JSDOM(html, {
    url:"https://linksaw.com/", runScripts:"dangerously", pretendToBeVisual:true,
    beforeParse(w) {
      w.localStorage.setItem("linksaw.notebook.v3", JSON.stringify({home:text,...pages}));
      w.matchMedia = query => ({matches:query === '(pointer:coarse)' ? mobile : true,addListener(){},removeListener(){}});
      w.requestAnimationFrame = () => 1; w.scrollTo = () => {};
      if(fetch)w.fetch=fetch;
      w.open = (...args) => opened.push(args);
      w.navigator.clipboard = {writeText: async value=>copied.push(value)};
    },
  });
  t.after(()=>dom.window.close());
  const {document,MouseEvent,KeyboardEvent,localStorage} = dom.window;
  const editor = document.querySelector(".cm-content");
  assert.ok(editor);
  function click(node,altKey=false) {
    for (const type of ["pointerdown","click"]) node.dispatchEvent(new MouseEvent(type,{bubbles:true,altKey}));
  }
  function key(key,modifiers={}) {
    editor.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true,...modifiers}));
  }
  const source = ()=>JSON.parse(localStorage.getItem("linksaw.notebook.v3")).home;
  return {opened,copied,editor,click,key,source,window:dom.window};
}

test("notebook formats Markdown, toggles tasks and preserves the original text on undo", t=>{
  const text = "!News\n!!Today\n-**Read** *this* #news\n- [ ] Call\n<img src=x>";
  const {editor,source,click,key} = notebook(t,text);
  for(const [selector,label] of Object.entries({
    ".heading":"News",strong:"Read",em:"this",".task":"-",".todo .page":"#news"
  })) assert.equal(editor.querySelector(selector).textContent,label);
  assert.equal(editor.querySelectorAll("img[src]").length,0);
  click(editor.querySelectorAll(".task")[1]);
  assert.equal(editor.querySelector(".done .task").textContent,"- [x]");
  key("z",{ctrlKey:true});
  assert.equal(source(),migrateSections(text));
});

test("@ searches send only the activated line and hashtags jump to sections", t=>{
  const {opened,editor,key,click,window} = notebook(t,"private note\n#news\n@C++ & café #1");
  assert.equal(opened.length,0);
  key("Enter");
  assert.equal(opened.length,0);
  click(editor.querySelector(".search"));
  assert.equal(opened.length,1);
  const [href,target,flags] = opened[0];
  const url = new URL(href);
  assert.equal(url.origin+url.pathname,"https://www.google.com/search");
  assert.equal(url.searchParams.get("q"),"C++ & café #1");
  assert.equal(target,"_self");
  assert.equal(flags,"noopener,noreferrer");
  assert.equal(editor.querySelector(".page").classList.contains("link"),false);
  click(editor.querySelector(".page"));
  assert.equal(window.location.hash,"");
  click(window.document.querySelector("[data-anchor=news]"));
  assert.equal(window.document.querySelector("[data-anchor=news]").getAttribute("aria-current"),"location");
  assert.deepEqual(Object.keys(JSON.parse(window.localStorage.getItem("linksaw.notebook.v3"))),["home"]);
  assert.equal(opened.length,1);
});

test("named links, notes, and ordinary URLs are distinct",()=>{
  for(const plain of ["https://example.com?q=x","example.com/api?k=v","a = b","=x","a==b","/news?q=a","# Heading=one"])
    assert.equal(namedValue(plain),null);
  for(const text of ["123 Main Street","a=b","javascript:alert(1)","hello@example.com","data:text/html,foo","https://example.com and more"])
    assert.deepEqual(namedValue("Label="+text),{label:"Label",value:text,href:null});
  assert.equal(namedValue("Map=maps.google.com").href,"https://maps.google.com/");
  assert.equal(namedValue("Local=http://localhost:8000").href,"http://localhost:8000/");
});

test("named values preview, activate and reveal without losing source", t=>{
  const url = "https://www.google.com/search?q=ai+news&source=chrome";
  const text = "AI news="+url+"\nAddress=123 Main Street\n";
  const {opened,copied,editor,click,key,source,window} = notebook(t,text);
  const [news,address] = editor.querySelectorAll(".named");
  assert.equal(news.textContent,"AI news");
  assert.equal(address.textContent,"Address");
  assert(!editor.textContent.includes(url));
  news.dispatchEvent(new window.MouseEvent("pointermove",{bubbles:true}));
  assert.equal(window.document.querySelector("#preview").textContent,url);
  click(news);
  click(address);
  assert.deepEqual(opened,[[url,"_self","noopener,noreferrer"]]);
  assert.deepEqual(copied,["123 Main Street"]);
  click(news,true);
  const popup=window.document.querySelector("#link-editor");
  assert.equal(popup.hidden,false);
  assert.equal(popup.querySelector("[name=url]").value,url);
  popup.dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
  key("Enter");
  assert.equal(editor.querySelectorAll(".named").length,2);
  assert.equal(source(),"[AI news]("+url+")\n\nAddress=123 Main Street\n");
});

test("mobile Return writes a newline instead of activating a search or page", t=>{
  for(const text of ["@find cheap hosting", "#news", "https://example.com/long-link", "Map=https://example.com/"]) {
    const {opened,key,source,window} = notebook(t,text,{mobile:true});
    key("Enter");
    assert.equal(source(),text+"\n",text);
    assert.equal(opened.length,0);
    assert.equal(window.location.hash,"");
  }
});

test("mobile tap still opens a link and Return after revealing its value keeps the URL", t=>{
  const text = "Map=https://example.com/";
  const {editor,opened,key,click,source,window} = notebook(t,text,{mobile:true});
  click(editor.querySelector(".named"));
  assert.deepEqual(opened,[["https://example.com/","_self","noopener,noreferrer"]]);
  click(editor.querySelector(".named"),true);
  window.document.querySelector("#link-editor").dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
  key("Enter");
  assert.equal(source(),"[Map](https://example.com/)\n");
  assert.equal(opened.length,1);
});

test("single dash becomes a task and prefixes compose with links and emphasis", t=>{
  const text="!Google=https://google.com\n!#ideas\n-**Call**\n!-Maps=https://maps.google.com\n";
  const {editor,click,source,key,opened}=notebook(t,text);
  assert.equal(editor.querySelector(".heading .named").textContent,"Google");
  assert.equal(editor.querySelector(".heading .page").textContent,"ideas");
  assert.equal(editor.querySelector(".todo strong").textContent,"Call");
  assert.equal(editor.querySelector(".heading.todo .named").textContent,"Maps");
  click(editor.querySelector(".todo .task"));
  assert.equal(source(),migrateSections(text).replace("-**Call**","-[x]**Call**"));
  click(editor.querySelector(".done .task"));
  assert.equal(source(),migrateSections(text));
  click(editor.querySelector(".heading .named"));
  assert.equal(opened[0][0],"https://google.com/");
  key("z",{ctrlKey:true});
});

test("search commands encode only the query and mobile Return does not activate", t=>{
  const {editor,click,key,source,opened}=notebook(t,"@Amazon a & b",{mobile:true});
  key("Enter");
  assert.equal(source(),"@Amazon a & b\n");
  assert.equal(opened.length,0);
  click(editor.querySelector(".search"));
  assert.equal(opened[0][0],"https://www.amazon.com/s?k=a%20%26%20b");
});

test("pasting a single URL gives it a compact label and preserves its source", t=>{
  const {editor,window,source,click,opened,key}=notebook(t,"");
  const url="https://example.com/"+ "long".repeat(40)+"?q=a%20b";
  const event=new window.Event("paste",{bubbles:true,cancelable:true});
  Object.defineProperty(event,"clipboardData",{value:{getData:()=>url}});
  editor.dispatchEvent(event);
  assert.equal(source(),"[example.com]("+url+")");
  assert.equal(editor.querySelector(".named").textContent,"example.com");
  key("Enter");
  assert.equal(source(),"[example.com]("+url+")\n");
  assert.equal(editor.querySelector(".named").textContent,"example.com");
  click(editor.querySelector(".named"));
  assert.equal(opened[0][0],url);
});

test("mobile link editing changes the label and URL without opening the link",t=>{
  const {editor,window,source,opened}=notebook(t,"Maps=https://example.com/",{mobile:true});
  editor.querySelector(".named").dispatchEvent(new window.MouseEvent("contextmenu",{bubbles:true,cancelable:true}));
  const form=window.document.querySelector("#link-editor");
  assert.equal(form.hidden,false);
  form.querySelector("[name=label]").value="My map";
  form.querySelector("[name=url]").value="https://example.org/path";
  form.dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
  assert.equal(source(),"[My map](https://example.org/path)");
  assert.equal(editor.querySelector(".named").textContent,"My map");
  assert.equal(opened.length,0);
});

test("long raw URL in prose displays compactly without changing the stored text",t=>{
  const url="https://example.com/"+ "long".repeat(40);
  const text="See "+url+" for details.\n";
  const {editor,source,click,opened}=notebook(t,text);
  assert.equal(editor.querySelector(".named").textContent,"example.com");
  assert.equal(source(),text);
  click(editor.querySelector(".named"));
  assert.equal(opened[0][0],url);
});

test("shared snapshot opens independently and retains source notebook data",async t=>{
  const primary=JSON.stringify({home:"Keep my own notes"});
  const detached=JSON.stringify({home:"Another person's notes",news:"News"});
  const data=Buffer.from(detached).toString("base64url");
  const dom=new JSDOM(html,{url:"https://linksaw.com/#s=raw3."+data,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
    w.localStorage.setItem("linksaw.notebook.v3",primary);
    w.matchMedia=()=>({matches:true,addListener(){},removeListener(){}});
    w.requestAnimationFrame=()=>1;w.scrollTo=()=>{};
    w.TextDecoder=TextDecoder;w.TextEncoder=TextEncoder;
  }});
  t.after(()=>dom.window.close());
  await new Promise(r=>setTimeout(r,50));
  assert.equal(dom.window.document.querySelector(".cm-content").textContent,"Another person's notes");
  assert.equal(dom.window.localStorage.getItem("linksaw.notebook.v3"),primary);
  assert.equal(dom.window.sessionStorage.getItem("linksaw.notebook.v3.snapshot."+dom.window.history.state.snapshotId),JSON.stringify({home:"Another person's notes"}));
});

test("checked task source is hidden rather than wrapped inside its checkbox",t=>{
  const {editor,click,window,source}=notebook(t,"- Keep this on one line\n");
  click(editor.querySelector(".task"));
  const task=editor.querySelector(".done .task");
  assert.equal(task.textContent,"- [x]");
  assert.equal(window.getComputedStyle(task.querySelector(".task-source")).display,"none");
  assert.equal(window.getComputedStyle(task).whiteSpace,"nowrap");
  assert.equal(source(),"- [x] Keep this on one line\n");
});

test("desktop Return also inserts a new line after hashtags and searches",t=>{
  for(const text of ["#news","@Google flowers","@flowers","@Go","https://example.com/"]) {
    const {key,source,opened,window}=notebook(t,text);
    key("Enter");
    assert.equal(source(),text+"\n",text);
    assert.equal(opened.length,0);
    assert.equal(window.location.hash,"");
  }
});

test("search suggestions disappear when activating a completed search or leaving the tab", t=>{
  const {editor,key,click,window,opened}=notebook(t,"@Amazon wallet\n@");
  key("ArrowLeft");
  key("ArrowRight");
  const suggestions=window.document.querySelector("#suggestions");
  assert.equal(suggestions.hidden,false);
  window.dispatchEvent(new window.Event("blur"));
  assert.equal(suggestions.hidden,true);
  key("ArrowLeft"); key("ArrowRight");
  assert.equal(suggestions.hidden,false);
  click(editor.querySelector(".search"));
  assert.equal(suggestions.hidden,true);
  assert.equal(opened[0][0],"https://www.amazon.com/s?k=wallet");
});

test("Return chooses an explicitly highlighted suggestion, otherwise inserts a newline",t=>{
  const first=notebook(t,"@");
  first.key("ArrowLeft");first.key("ArrowRight");
  assert.equal(first.window.document.querySelector("[aria-selected=true]"),null);
  first.key("Enter");
  assert.equal(first.source(),"@\n");
  const second=notebook(t,"@");
  second.key("ArrowLeft");second.key("ArrowRight");
  second.key("ArrowDown");second.key("ArrowDown");second.key("ArrowDown");
  assert.equal(second.window.document.querySelector("[aria-selected=true]").textContent,"@YouTube");
  second.key("Enter");
  assert.equal(second.source(),"@YouTube ");
  assert.equal(second.opened.length,0);
  assert.equal(second.window.document.querySelector("#suggestions").hidden,true);
});

test("Maps shortcut launches a Google Maps search with encoded address",t=>{
  const {editor,click,opened}=notebook(t,"@Maps Kingwood, TX & parks");
  click(editor.querySelector(".search"));
  const url=new URL(opened[0][0]);
  assert.equal(url.origin+url.pathname,"https://www.google.com/maps/search/");
  assert.equal(url.searchParams.get("api"),"1");
  assert.equal(url.searchParams.get("query"),"Kingwood, TX & parks");
});

test("shortcut name alone opens the site's homepage; Return still writes a newline",t=>{
  for(const [text,href] of [["@YouTube","https://www.youtube.com/"],["@Maps ","https://www.google.com/maps/"],["@Amazon","https://www.amazon.com/"]]){
    const {editor,click,key,source,opened}=notebook(t,text);
    click(editor.querySelector(".search"));
    assert.equal(opened[0][0],href);
    key("Enter");
    assert.equal(source(),text+"\n");
    assert.equal(opened.length,1);
  }
});

test("custom shortcuts are validated, stored separately and can replace built-ins",t=>{
  const {editor,window,key,source,click,opened}=notebook(t,"@");
  key("ArrowLeft");key("ArrowRight");
  window.document.querySelector(".edit-shortcuts").click();
  const dialog=window.document.querySelector("#shortcut-dialog");
  assert.equal(dialog.hasAttribute("open"),true);
  const first=dialog.querySelector(".shortcut-row");
  first.querySelector("[name=shortcut-name]").value="MyGitHub";
  first.querySelector("[name=shortcut-url]").value="https://github.com/nathanpuls?tab=repositories&q=$";
  dialog.querySelector("form").dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
  assert.equal(dialog.hasAttribute("open"),false);
  const rows=JSON.parse(window.localStorage.getItem("linksaw.searches.v1"));
  assert.equal(rows[0].name,"MyGitHub");
  assert.equal(source(),"");
  // Existing notebook source does not contain the shortcut settings.
  assert.equal(window.localStorage.getItem("linksaw.notebook.v3"),JSON.stringify({home:""}));
});

test("unknown aliases default to Google; optional space explicitly selects Google",t=>{
  const {editor,click,opened}=notebook(t,"@ cats & dogs\n@random something");
  assert.equal(editor.querySelectorAll(".search").length,2);
  click(editor.querySelector(".search"));
  assert.equal(new URL(opened[0][0]).searchParams.get("q"),"cats & dogs");
  click(editor.querySelectorAll(".search")[1]);
  assert.equal(new URL(opened[1][0]).searchParams.get("q"),"random something");
  const bare=notebook(t,"@ ");
  bare.key("ArrowLeft");bare.key("ArrowRight");
  assert.equal(bare.window.document.querySelector("#suggestions").hidden,false);
  assert.ok(bare.window.document.querySelector(".edit-shortcuts"));
});

test("Tab indents a search while keeping editor focus, Shift-Tab outdents",t=>{
  const {editor,key,source,click,opened,window}=notebook(t,"@Google parent\n@YouTube child");
  editor.focus();
  key("Tab");
  assert.equal(source(),"@Google parent\n  @YouTube child");
  assert.equal(window.document.activeElement,editor);
  assert.equal(editor.querySelectorAll(".search").length,2);
  click(editor.querySelectorAll(".search")[1]);
  assert.equal(new URL(opened[0][0]).searchParams.get("search_query"),"child");
  key("Tab",{shiftKey:true});
  assert.equal(source(),"@Google parent\n@YouTube child");
});

test("indented plain lines inherit the nearest @ shortcut group",t=>{
  const home="@Maps \n  houston\n  austin\n  @YouTube\n    live music\n  los angeles\nOutside";
  const {editor,click,opened,source,key}=notebook(t,home);
  const links=Array.from(editor.querySelectorAll(".search"));
  assert.deepEqual(links.map(n=>n.textContent.trim()),["","houston","austin","","live music","los angeles"]);
  for(const node of links)click(node);
  assert.equal(opened[0][0],"https://www.google.com/maps/");
  assert.equal(new URL(opened[1][0]).searchParams.get("query"),"houston");
  assert.equal(new URL(opened[2][0]).searchParams.get("query"),"austin");
  assert.equal(opened[3][0],"https://www.youtube.com/");
  assert.equal(new URL(opened[4][0]).searchParams.get("search_query"),"live music");
  assert.equal(new URL(opened[5][0]).searchParams.get("query"),"los angeles");
  assert.equal(source(),home);
});

test("explicit Google fallback, URLs and named values retain their own behavior in groups",t=>{
  const {editor,source}=notebook(t,"@Maps\n  @Random text\n  google.com\n  Site=https://example.com/\n  @Google cafes\n  boston");
  assert.deepEqual([...editor.querySelectorAll(".search")].map(n=>n.textContent),["","Random text","cafes","boston"]);
  assert.equal(editor.querySelector(".named").textContent,"Site");
});

test("migrate old syntax once without rewriting URLs, named values or search queries",()=>{
  const old="# Heading\n## Today\n#news\nSee #news and https://example.com/#news\n# #ideas\n- Buy milk\n- [x] Call\n/C++ & café #1\n/Amazon wallet\n@ cats\n@Maps\n  houston #1\nAddress=Hello #news\n[Link #news](https://example.com/#hash)";
  const expected="#Heading\n##Today\n/news\nSee /news and https://example.com/#news\n#/ideas\n-Buy milk\n-[x]Call\n@C++ & café #1\n@ Amazon wallet\n@cats\n@Maps\n  houston #1\nAddress=Hello #news\n[Link #news](https://example.com/#hash)";
  assert.equal(migrateNote(old),expected);
});

test("old local notebook migrates its whiteboard and retires old page URLs",async t=>{
  const primary=JSON.stringify({home:"# Heading\n#news\n/flowers",news:"- Call"});
  const detached=JSON.stringify({home:"# Other\n#other",other:"/Amazon wallet"});
  const data=Buffer.from(detached).toString("base64url");
  const dom=new JSDOM(html,{url:"https://linksaw.com/#home?s=raw."+data,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
    w.localStorage.setItem("linksaw.notebook.v1",primary);
    w.matchMedia=()=>({matches:true,addListener(){},removeListener(){}});
    w.requestAnimationFrame=()=>1;w.scrollTo=()=>{};
    w.TextDecoder=TextDecoder;w.TextEncoder=TextEncoder;
  }});
  t.after(()=>dom.window.close());
  await new Promise(r=>setTimeout(r,50));
  assert.match(dom.window.document.querySelector(".cm-content").textContent,/Headingnews/);
  assert.equal(dom.window.localStorage.getItem("linksaw.notebook.v1"),null);
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem("linksaw.notebook.v3")),{home:"#Heading\n#news\n@flowers"});
  assert.equal(dom.window.sessionStorage.length,0);
});

test("no-space headings and tasks compose with page links; Return writes a newline",t=>{
  const text="!Heading\n#Projects\n!#Ideas\n-Buy milk\n- [x] Done\n@Coffee shops\n@Maps\n  Houston";
  const {editor,click,key,source,opened,window}=notebook(t,text);
  assert.equal([...editor.querySelectorAll(".heading .page")].find(e=>e.textContent==="Ideas").textContent,"Ideas");
  assert.equal(editor.querySelectorAll(".task").length,2);
  click(editor.querySelector(".task"));
  assert.equal(source(),migrateSections(text).replace("-Buy milk","-[x]Buy milk"));
  click(editor.querySelector(".task"));
  assert.equal(source(),migrateSections(text));
  click(editor.querySelectorAll(".search")[0]);
  assert.equal(new URL(opened[0][0]).searchParams.get("q"),"Coffee shops");
  click([...editor.querySelectorAll(".heading .page")].find(e=>e.textContent==="Ideas"));
  assert.equal(window.location.hash,"");
  click(window.document.querySelector("[data-anchor=Ideas]"));
  assert.equal(window.document.querySelector("[data-anchor=Ideas]").getAttribute("aria-current"),"location");
  assert.equal(opened.length,1);
});

test("inactive formatting hides syntax without changing source and Alt-click reveals local link syntax",async t=>{
  const text="!Heading\n!#Ideas\n**Bold** *Italic*\n@Coffee shops\n";
  const {editor,window,source,click}=notebook(t,text);
  assert.equal(editor.querySelector(".heading").textContent,"Heading");
  assert.equal([...editor.querySelectorAll(".heading .page")].find(e=>e.textContent==="Ideas").textContent,"Ideas");
  const em=editor.querySelector("em");
  assert.equal(em.closest(".cm-line").textContent,"Bold Italic");
  assert.equal(editor.querySelector(".search").textContent,"Coffee shops");
  click([...editor.querySelectorAll(".heading .page")].find(e=>e.textContent==="Ideas"),true);
  assert.equal([...editor.querySelectorAll(".heading .page")].find(e=>e.textContent==="Ideas").textContent,"Ideas");
  assert.equal([...editor.querySelectorAll(".heading .page")].find(e=>e.textContent==="Ideas").closest(".cm-line").textContent,"Ideas");
  assert.equal(window.location.hash,"");
  assert.equal(source(),migrateSections(text));
});

test("active links stay compact, tasks keep their checkbox without changing data",t=>{
  const link=notebook(t,"Google=https://google.com");
  assert.equal(link.editor.textContent,"Google");
  link.key("ArrowLeft");
  assert.equal(link.editor.textContent,"Google");
  assert.equal(link.editor.querySelector(".named").textContent,"Google");
  for(let i=0;i<"Google=https://google.com".length;i++)link.key("ArrowRight");
  assert.equal(link.editor.querySelector(".named").textContent,"Google");
  link.key("Enter");
  assert.equal(link.source(),"Google=https://google.com\n");
  assert.equal(link.editor.querySelector(".named").textContent,"Google");
  link.click(link.editor.querySelector(".named"));
  assert.equal(link.opened[0][0],"https://google.com/");
  const task=notebook(t,"-Call Mom");
  assert.equal(task.editor.textContent,"-Call Mom");
  assert.equal(task.editor.querySelector(".task").getAttribute("aria-checked"),"false");
  task.key("Enter");
  assert.equal(task.source(),"-Call Mom\n-");
  task.click(task.editor.querySelector(".task"));
  assert.equal(task.source(),"-[x]Call Mom\n-");
  assert.equal(task.editor.querySelector(".task").getAttribute("aria-checked"),"true");
});

test("Escape first dismisses autocomplete, then blurs and renders clean source",t=>{
  const {editor,key,window,source}=notebook(t,"@");
  editor.focus();key("ArrowLeft");key("ArrowRight");
  const menu=window.document.querySelector("#suggestions");
  assert.equal(menu.hidden,false);
  key("Escape");
  assert.equal(menu.hidden,true);
  assert.equal(window.document.activeElement,editor);
  key("Escape");
  assert.notEqual(window.document.activeElement,editor);
  assert.equal(source(),"@");
  const link=notebook(t,"Google=https://google.com");
  link.key("ArrowLeft");
  assert.equal(link.editor.textContent,"Google");
  link.key("Escape");
  assert.notEqual(link.window.document.activeElement,link.editor);
  assert.equal(link.editor.querySelector(".named").textContent,"Google");
  assert.equal(link.source(),"Google=https://google.com");
});

test("search marker remains hidden on the active line",t=>{
  const {editor,source,window,key,click,opened}=notebook(t,"@Amazon wallet\n@Maps\n  Houston\n@coffee shops");
  assert.equal(editor.querySelector(".search").textContent,"wallet");
  assert.equal(editor.querySelectorAll(".search")[1].textContent,"");
  assert.equal(editor.querySelectorAll(".search")[3].textContent,"coffee shops");
  key("ArrowLeft");
  assert.equal(editor.querySelectorAll(".search")[3].textContent,"coffee shops");
  key("Escape");
  assert.equal(editor.querySelectorAll(".search")[3].textContent,"coffee shops");
  click(editor.querySelector(".search"),true);
  const popup=window.document.querySelector("#search-editor");
  assert.equal(popup.hidden,false);
  assert.equal(popup.querySelector("[name=query]").value,"wallet");
  popup.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
  click(editor.querySelector(".search"));
  assert.equal(opened[0][0],"https://www.amazon.com/s?k=wallet");
  assert.equal(source(),"@Amazon wallet\n@Maps\n  Houston\n@coffee shops");
});

test("only unclear destinations show short previews",t=>{
  const {editor,window,opened}=notebook(t,"#Ideas\n@Maps\n  Houston\n@Amazon wallet\n@coffee shops\n@YouTube\nhttps://example.com/test\n-Call Mom\n");
  const preview=window.document.querySelector("#preview");
  const hover=node=>node.dispatchEvent(new window.MouseEvent("pointermove",{bubbles:true}));
  const links=editor.querySelectorAll(".link");
  for(const [i,wanted] of [null,null,null,null,null,null].entries()){
    hover(links[i]);if(wanted){assert.equal(preview.textContent,wanted);assert.equal(preview.hidden,false);}else assert.equal(preview.hidden,true);
  }
  hover(editor.querySelector(".task"));assert.equal(preview.hidden,true);assert.equal(opened.length,0);
});

test("v2 whiteboard migrates once, retaining URLs and search queries",async t=>{
  const old="#Heading\n##Small\n#/Ideas\n/Projects\nSee /other and https://example.com/path/#fragment\n#-Call Mom\n@Maps\n  houston /parks\n@ Google /lookup\nAddress=Use /here";
  const converted="!Heading\n!!Small\n!#Ideas\n#Projects\nSee #other and https://example.com/path/#fragment\n!-Call Mom\n@Maps\n  houston /parks\n@ Google /lookup\nAddress=Use /here";
  assert.equal(migrateV2Note(old),converted);
  const primary=JSON.stringify({home:old,Projects:"-Call"});
  const detached=JSON.stringify({home:"#Shared\n/Projects",Projects:"##Notes"});
  const data=Buffer.from(detached).toString("base64url");
  const dom=new JSDOM(html,{url:"https://linksaw.com/#home?s=raw2."+data,runScripts:"dangerously",pretendToBeVisual:true,beforeParse(w){
    w.localStorage.setItem("linksaw.notebook.v2",primary);
    w.matchMedia=()=>({matches:true,addListener(){},removeListener(){}});
    w.requestAnimationFrame=()=>1;w.scrollTo=()=>{};
    w.TextDecoder=TextDecoder;w.TextEncoder=TextEncoder;
  }});
  t.after(()=>dom.window.close());
  await new Promise(r=>setTimeout(r,50));
  assert.match(dom.window.document.querySelector(".cm-content").textContent,/HeadingSmallIdeasProjects/);
  assert.equal(dom.window.localStorage.getItem("linksaw.notebook.v2"),null);
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem("linksaw.notebook.v3")),{home:migrateSections(converted)});
  assert.equal(dom.window.sessionStorage.length,0);
});

test("pasted article links get meaningful labels with no changes to the target address",t=>{
  const {editor,window,source,key,click,opened}=notebook(t,"");
  const url="https://en.wikipedia.org/wiki/Peter_Thiel";
  const event=new window.Event("paste",{bubbles:true,cancelable:true});
  Object.defineProperty(event,"clipboardData",{value:{getData:type=>type==="text/plain"?url:""}});
  editor.dispatchEvent(event);
  assert.equal(source(),"[Peter Thiel]("+url+")");
  key("Enter");
  assert.equal(editor.querySelector(".named").textContent,"Peter Thiel");
  click(editor.querySelector(".named"));assert.equal(opened[0][0],url);
});
test("a copied HTML link uses its real title instead of the URL slug",t=>{
  const {editor,window,source}=notebook(t,"");
  const url="https://example.com/article/123456";
  const event=new window.Event("paste",{bubbles:true,cancelable:true});
  Object.defineProperty(event,"clipboardData",{value:{getData:type=>type==="text/plain"?"A very helpful article":'<a href="'+url+'">A very helpful article</a>'}});
  editor.dispatchEvent(event);
  assert.equal(source(),"[A very helpful article]("+url+")");
});

test("Cmd/Ctrl+K creates a link and Option-click edits it in the same popup",t=>{
  const {editor,window,key,source,click,opened}=notebook(t,"");
  key("k",{ctrlKey:true});
  const form=window.document.querySelector("#link-editor");
  assert.equal(form.hidden,false);
  assert.equal(form.querySelector("button[type=submit]").textContent,"Add link");
  assert.equal(window.document.activeElement,form.querySelector("[name=url]"));
  form.querySelector("[name=url]").value="https://en.wikipedia.org/wiki/Peter_Thiel";
  form.dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
  assert.equal(source(),"[Peter Thiel](https://en.wikipedia.org/wiki/Peter_Thiel)");
  assert.equal(form.hidden,true);
  click(editor.querySelector(".named"),true);
  assert.equal(form.hidden,false);
  form.querySelector("[name=label]").value="Peter";
  form.querySelector("[name=url]").value="https://example.com/article";
  form.dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
  assert.equal(source(),"[Peter](https://example.com/article)");
  assert.equal(opened.length,0);
  click(editor.querySelector(".named"));
  assert.equal(opened[0][0],"https://example.com/article");
});

test("search pop-up edits a query, preserves inheritance, and lets users override it",t=>{
  const {editor,window,source,click,opened}=notebook(t,"@Maps\n  Houston\n  Austin\n@coffee shops\n@Amazon wallet\n");
  const popup=window.document.querySelector("#search-editor");
  const destination=popup.querySelector("[name=destination]"),query=popup.querySelector("[name=query]");
  const links=()=>editor.querySelectorAll(".search");
  const save=()=>popup.dispatchEvent(new window.Event("submit",{bubbles:true,cancelable:true}));
  click(links()[1],true);assert.equal(destination.value,"Maps");assert.equal(query.value,"Houston");
  query.value="Kingwood";save();assert.ok(source().includes("  Kingwood\n"));
  click(links()[1]);assert.equal(new URL(opened.at(-1)[0]).searchParams.get("query"),"Kingwood");
  click(links()[2],true);destination.value="Amazon";query.value="picnic blanket";save();
  assert.ok(source().includes("  @Amazon picnic blanket\n"));
  click(links()[2]);assert.equal(new URL(opened.at(-1)[0]).searchParams.get("k"),"picnic blanket");
  click(links()[3],true);assert.equal(query.value,"coffee shops");query.value="Amazon river";save();
  assert.ok(source().includes("@ Amazon river\n"));click(links()[3]);assert.equal(new URL(opened.at(-1)[0]).searchParams.get("q"),"Amazon river");
  click(links()[4],true);destination.value="YouTube";query.value="funny otters";save();
  assert.ok(source().includes("@YouTube funny otters\n"));assert.equal(popup.hidden,true);
});

test("sidebar collects real section anchors, deduplicates and preserves order",t=>{
  const {window,editor,click,source}=notebook(t,"!#Projects\n#Ideas #Projects\n-**#Family**\nhttps://example.com/#fragment\n@coffee #search\nAddress=Use #value\n[example #label](https://example.com)\n#home");
  const doc=window.document,links=()=>[...doc.querySelectorAll("#page-list a")];
  assert.deepEqual(links().map(a=>a.textContent),["All","Projects","Ideas #Projects","Family","home"]);
  assert.equal(links()[0].getAttribute("aria-current"),"page");
  click(links()[1]);assert.equal(new URLSearchParams(window.location.hash.slice(1)).get("a"),"Projects");
  assert.equal(links()[1].getAttribute("aria-current"),"location");
  assert.ok(editor.textContent.includes("Projects"));
  click(links()[0]);assert.equal(new URLSearchParams(window.location.hash.slice(1)).get("a"),null);assert.ok(editor.textContent.includes("Projects"));
  assert.equal(source().split("\n")[0],"#Projects");
});

test("sidebar follows edits and hides when no page links remain",t=>{
  const {window,editor,key}=notebook(t,"",{mobile:true});
  const doc=window.document,sidebar=doc.querySelector("#page-sidebar"),button=doc.querySelector("#page-menu-toggle");
  assert.equal(sidebar.hidden,true);
  assert.equal(doc.body.classList.contains("has-section-anchors"),false);
  const paste=new window.Event("paste",{bubbles:true,cancelable:true});
  Object.defineProperty(paste,"clipboardData",{value:{getData:type=>type==="text/plain"?"#Recipes\n#Work":""}});
  editor.dispatchEvent(paste);
  assert.equal(sidebar.hidden,false);
  assert.equal(doc.body.classList.contains("has-section-anchors"),true);
  assert.deepEqual([...doc.querySelectorAll("#page-list a")].map(a=>a.textContent),["All","Recipes","Work"]);
  button.click();assert.equal(button.getAttribute("aria-expanded"),"true");
  button.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));
  assert.equal(button.getAttribute("aria-expanded"),"false");
  key("a",{ctrlKey:true});key("Backspace");
  assert.equal(sidebar.hidden,true);
  assert.equal(doc.body.classList.contains("has-section-anchors"),false);
});

test("YouTube video IDs are restricted to supported hosts and paths",()=>{
  for(const url of ["https://youtu.be/GZ5yON9Bhpk?t=22","https://www.youtube.com/watch?v=GZ5yON9Bhpk&list=other","https://m.youtube.com/shorts/GZ5yON9Bhpk","https://youtube.com/live/GZ5yON9Bhpk","https://www.youtube.com/embed/GZ5yON9Bhpk"])
    assert.equal(youtubeVideoId(url),"GZ5yON9Bhpk");
  for(const url of ["https://youtube.com.evil.example/watch?v=GZ5yON9Bhpk","https://youtu.be/short","https://youtube.com/playlist?list=GZ5yON9Bhpk"])
    assert.equal(youtubeVideoId(url),null);
});

test("YouTube paste looks up only the video ID and preserves exact URL and title punctuation",async t=>{
  let resolve,request;
  const fetch=(url,options)=>{request={url,options};return new Promise(r=>resolve=r);};
  const {editor,window,source,key,click,opened}=notebook(t,"",{fetch});
  const url="https://youtu.be/GZ5yON9Bhpk?t=22&si=private-tracking";
  const event=new window.Event("paste",{bubbles:true,cancelable:true});
  Object.defineProperty(event,"clipboardData",{value:{getData:type=>type==="text/plain"?url:""}});
  editor.dispatchEvent(event);
  assert.equal(source(),"[YouTube]("+url+")");
  assert.equal(request.url.origin,"https://www.youtube.com");
  assert.equal(request.url.pathname,"/oembed");
  assert.equal(request.url.searchParams.get("url"),"https://www.youtube.com/watch?v=GZ5yON9Bhpk");
  assert.equal(request.options.credentials,"omit");
  key("Enter");
  resolve({ok:true,json:async()=>({title:"Cats: A [Funny] Adventure!"})});
  await new Promise(r=>setTimeout(r,0));
  assert.equal(editor.querySelector(".named").textContent,"Cats: A [Funny] Adventure!");
  assert.ok(source().endsWith(url+")\n"));
  click(editor.querySelector(".named"));
  assert.equal(opened[0][0],url);
});

test("failed YouTube lookup keeps the original link, manual edit and deleted link win",async t=>{
  let resolve;
  const fetch=()=>new Promise(r=>resolve=r);
  const {editor,window,source,key}=notebook(t,"",{fetch});
  const url="https://youtu.be/GZ5yON9Bhpk";
  function paste(){
    const e=new window.Event("paste",{bubbles:true,cancelable:true});
    Object.defineProperty(e,"clipboardData",{value:{getData:type=>type==="text/plain"?url:""}});
    editor.dispatchEvent(e);
  }
  paste();resolve({ok:false});await new Promise(r=>setTimeout(r,0));assert.equal(source(),"[YouTube]("+url+")");
  key("a",{ctrlKey:true});key("Backspace");paste();key("a",{ctrlKey:true});key("Backspace");
  resolve({ok:true,json:async()=>({title:"Do not resurrect"})});
  await new Promise(r=>setTimeout(r,0));assert.equal(source(),"");
});

test("public article title lookup and Amazon URL slug share the paste flow",async t=>{
  let resolve,request;
  const fetch=(url,options)=>{request={url,options};return new Promise(r=>resolve=r);};
  const {editor,window,source,key,click,opened}=notebook(t,"",{fetch});
  const url="https://news.example.com/a-story?utm_source=abc";
  const event=new window.Event("paste",{bubbles:true,cancelable:true});
  Object.defineProperty(event,"clipboardData",{value:{getData:type=>type==="text/plain"?url:""}});
  editor.dispatchEvent(event);assert.equal(request.url,"/title-preview");
  assert.deepEqual(JSON.parse(request.options.body),{url:"https://news.example.com/a-story"});
  key("Enter");resolve({ok:true,json:async()=>({title:"A better title: Our big story"})});
  await new Promise(r=>setTimeout(r,0));
  assert.equal(editor.querySelector(".named").textContent,"A better title: Our big story");
  click(editor.querySelector(".named"));assert.equal(opened[0][0],url);
  assert.equal(compactLabel("https://www.amazon.com/Compact-Travel-Mug/dp/B0ABCDEF12/ref=sr_1"),"Compact Travel Mug");
});

test("legacy headings migrate to hidden-syntax sections without retaining old backup",t=>{
  const text="!Heading\n!!Subheading";
  const {editor,key,source,window}=notebook(t,text);
  assert.equal(editor.querySelectorAll(".heading")[1].textContent,"Subheading");
  key("Home");
  assert.equal(editor.querySelectorAll(".heading")[1].textContent,"Subheading");
  key("ArrowUp");
  assert.equal(editor.querySelector(".heading").textContent,"Heading");
  assert.equal(source(),"#Heading\n#Subheading");
  assert.equal(window.localStorage.getItem("linksaw.notebook.v3.before-sections"),null);
  assert.equal(window.document.querySelectorAll("#line-actions [data-line]").length,6);
  assert.equal(window.document.querySelector("#page-editor"),null);
  assert.equal(window.document.querySelector("#line-actions-toggle"),null);
  assert.ok(window.document.querySelector("#line-actions").contains(window.document.querySelector("#preview")));
});


test("heading hashtags take priority over earlier references without collecting URL fragments",()=>{
  const text="See #Projects\n#Ideas\n!#Projects\nhttps://example.com/#hidden\n@search #ignore";
  assert.deepEqual(pageAnchors(text),[{name:"Ideas",from:14},{name:"Projects",from:21}]);
});

test("legacy pages are removed from storage and navigation",t=>{
  const {window,editor,click,source}=notebook(t,"#Projects\n!#New",{pages:{Projects:"Old project content",Orphan:"Unlinked page"}});
  const doc=window.document;
  click(doc.querySelector("[data-anchor=Projects]"));
  assert.equal(source(),"#Projects\n#New");
  assert.ok(editor.textContent.includes("Projects"));
  assert.equal(doc.querySelectorAll("[data-page]").length,0);
  assert.deepEqual([...doc.querySelectorAll("#page-list a")].map(a=>a.textContent),["All","Projects","New"]);
  assert.deepEqual(JSON.parse(window.localStorage.getItem("linksaw.notebook.v3")),{home:"#Projects\n#New"});
});
test("legacy page data alone does not show a sidebar",t=>{
  const {window}=notebook(t,"Plain note",{pages:{Old:"Old content"}});
  assert.equal(window.document.querySelector("#page-sidebar").hidden,true);
});
test("new URL snapshots have no home route or legacy pages",async t=>{
  const {window,click}=notebook(t,"#Work\nDo things",{pages:{Old:"Archived content"}});
  window.TextEncoder=TextEncoder;window.TextDecoder=TextDecoder;
  click(window.document.querySelector("[data-anchor=Work]"));
  await new Promise(r=>setTimeout(r,140));
  assert.match(window.location.hash,/^#s=raw3\./);
  const params=new URLSearchParams(window.location.hash.slice(1));
  assert.equal(params.get("a"),"Work");
  assert.deepEqual(JSON.parse(Buffer.from(params.get("s").slice(5),"base64url").toString()),{home:"#Work\nDo things"});
});
test("ordinary hashtag sections are headings while inline references remain normal text",t=>{
  const {editor,window}=notebook(t,"#Weekend plans\nSee #Weekend later");
  assert.equal(editor.querySelector(".heading").textContent,"Weekend plans");
  assert.equal(editor.querySelectorAll(".heading").length,1);
  assert.deepEqual([...window.document.querySelectorAll("[data-anchor]")].map(a=>a.dataset.anchor),["Weekend plans"]);
  assert.equal(migrateSections("!Weekend plans\n!!Notes\n!#Things\n!Google=https://google.com\n!-Call Mom"),"#Weekend plans\n#Notes\n#Things\n!Google=https://google.com\n-#Call Mom");
});

test("successful copy is silent while failed copy still explains the problem",async t=>{
  const {editor,window,click,copied}=notebook(t,"Address=123 Main Street");
  const status=window.document.querySelector("#status");
  click(editor.querySelector(".named"));
  await Promise.resolve();
  assert.deepEqual(copied,["123 Main Street"]);
  assert.equal(status.textContent,"");
  window.navigator.clipboard.writeText=async()=>{throw Error("blocked");};
  click(editor.querySelector(".named"));
  await Promise.resolve();
  await Promise.resolve();
  assert.match(status.textContent,/Copy unavailable/);
});

test("sidebar focus hides other sections without changing the note, scrolling restores them",t=>{
  const text="Before\n#One\nFirst\n#Two\nSecond\n#Three";
  const {window,editor,click,source}=notebook(t,text);
  click(window.document.querySelector("[data-anchor=Two]"));
  assert.deepEqual([...editor.querySelectorAll(".outside-focus-section")].map(e=>e.textContent),["Before","One","First","Three"]);
  assert.equal(source(),text);
  window.dispatchEvent(new window.WheelEvent("wheel"));
  assert.equal(editor.querySelectorAll(".outside-focus-section").length,0);
  assert.equal(source(),text);
});

test("multiword hashtags use the entire heading and distinct anchors",async t=>{
  const text="#Weekend plans\nFirst\n#Weekend chores\nSecond\n#A heading with spaces";
  const {window,editor,click,source}=notebook(t,text);
  assert.deepEqual([...window.document.querySelectorAll("[data-anchor]")].map(a=>a.dataset.anchor),["Weekend plans","Weekend chores","A heading with spaces"]);
  assert.deepEqual([...editor.querySelectorAll(".heading .page")].map(a=>a.textContent),["Weekend plans","Weekend chores","A heading with spaces"]);
  window.TextEncoder=TextEncoder;window.TextDecoder=TextDecoder;
  click(window.document.querySelector('[data-anchor="Weekend chores"]'));
  await new Promise(r=>setTimeout(r,140));
  assert.equal(new URLSearchParams(window.location.hash.slice(1)).get("a"),"Weekend chores");
  assert.equal(source(),text);
});

test("bold and italic punctuation stays hidden even on the active line",t=>{
  const text="**Bold** *Italic*";
  const {editor,key,source}=notebook(t,text);
  key("ArrowLeft");key("ArrowLeft");
  assert.equal(editor.textContent,"Bold Italic");
  assert.equal(editor.querySelector("strong").textContent,"Bold");
  assert.equal(editor.querySelector("em").textContent,"Italic");
  assert.equal(source(),text);
});

test("combined bold and italic renders without any visible asterisks",t=>{
  const {editor,key,source}=notebook(t,"***Patent pending***");
  key("ArrowLeft");
  assert.equal(editor.textContent,"Patent pending");
  assert.equal(editor.querySelector("strong").textContent,"Patent pending");
  assert.equal(editor.querySelector("em").textContent,"Patent pending");
  assert.equal(source(),"***Patent pending***");
});

test("external links get one favicon, anchors and copy values get none",t=>{
  const {editor,source}=notebook(t,"#Heading\n@Google private query\n@Maps Houston\nSite=https://example.com/page?token=abc\nNote=copy me\nhttp://localhost:8000");
  assert.equal(editor.querySelectorAll(".link-favicon").length,4);
  assert.equal(editor.querySelectorAll(".link-favicon img").length,3);
  const urls=[...editor.querySelectorAll(".link-favicon img")].map(e=>new URL(e.src));
  assert.deepEqual(urls.map(u=>u.searchParams.get("domain")),["www.google.com","maps.google.com","example.com"]);
  assert.ok(urls.every(u=>!u.href.includes("private")&&!u.href.includes("token")&&!u.href.includes("abc")));
  assert.equal(editor.querySelector(".heading .link-favicon"),null);
  assert.ok(source().includes("token=abc"));
});

test("explicit searches show only the query beside the favicon, and home shortcuts show only the favicon",t=>{
  const input="@Amazon tiny duck\n@YouTube funny otters\n@Google coffee\n@YouTube\n@Maps Houston";
  const {editor,click,opened,source}=notebook(t,input);
  const links=[...editor.querySelectorAll(".search")];
  assert.deepEqual(links.map(e=>e.textContent),["tiny duck","funny otters","coffee","","Houston"]);
  assert.equal(links[0].getAttribute("aria-label"),"Amazon search: tiny duck");
  click(links[0]);assert.equal(new URL(opened[0][0]).searchParams.get("k"),"tiny duck");
  assert.equal(source(),input);
});

test("an explicit search with a query establishes the destination for indented follow-ups",t=>{
  const input="@Maps Best tacos in Houston\n  Pickleball courts\n  Ice cream near Kingwood\nNormal note";
  const {editor,click,opened,source}=notebook(t,input);
  const links=[...editor.querySelectorAll(".search")];
  assert.deepEqual(links.map(e=>e.textContent.trim()),["Best tacos in Houston","Pickleball courts","Ice cream near Kingwood"]);
  for(const [i,link] of links.entries()){click(link);assert.equal(new URL(opened[i][0]).searchParams.get("query"),link.textContent.trim());}
  assert.equal(source(),input);
});

test("hashtags are editable text, while menu anchors retain navigation",t=>{
  const {editor,window,click,source}=notebook(t,"#Heading\nSee #Heading\nhttps://example.com");
  assert.equal(editor.querySelectorAll(".page").length,2);
  assert.equal(editor.querySelectorAll(".page.link,.page[data-start]").length,0);
  assert.equal(editor.querySelectorAll(".link").length,1);
  click(editor.querySelector(".page"));assert.equal(window.location.hash,"");
  click(window.document.querySelector("[data-anchor=Heading]"));assert.equal(window.document.querySelector("[data-anchor=Heading]").getAttribute("aria-current"),"location");
  assert.equal(source(),"#Heading\nSee #Heading\nhttps://example.com");
});

test("unknown search words dismiss autocomplete instead of showing only Edit shortcuts",t=>{
  const {window,editor,key,source,click,opened}=notebook(t,"@toys");
  editor.focus();key("ArrowLeft");key("ArrowRight");
  assert.equal(window.document.querySelector("#suggestions").hidden,true);
  click(editor.querySelector(".search"));assert.equal(new URL(opened[0][0]).searchParams.get("q"),"toys");
  key("Enter");assert.equal(source(),"@toys\n");
});

test("Return continues task lists unchecked, preserves indentation and exits empty tasks",t=>{
  for(const [original,continued,exited] of [
    ["-Coffee","-Coffee\n-","-Coffee\n"],
    ["-[x]Done","-[x]Done\n-","-[x]Done\n"],
    ["  -Coffee","  -Coffee\n  -","  -Coffee\n  "],
    ["-**Bold**","-**Bold**\n-","-**Bold**\n"],
    ["-Google=https://google.com","-Google=https://google.com\n-","-Google=https://google.com\n"]
  ]){
    const {key,source,editor,opened}=notebook(t,original);
    key("Enter");assert.equal(source(),continued);assert.equal(editor.querySelectorAll(".task").length,2);
    assert.equal(editor.querySelectorAll(".task")[1].getAttribute("aria-checked"),"false");
    key("Enter");assert.equal(source(),exited);assert.equal(editor.querySelectorAll(".task").length,1);
    assert.equal(opened.length,0);
  }
});

test("splitting a formatted task keeps both task markers and emphasis",t=>{
  const {key,source,editor}=notebook(t,"-**Coffee**");
  key("ArrowLeft");key("ArrowLeft");key("ArrowLeft");
  key("Enter");
  assert.equal(editor.querySelectorAll(".task").length,2);
  assert.equal(editor.querySelectorAll("strong").length,2);
  assert.equal(source().replace(/[-*\n]/g,""),"Coffee");
});

test("backspace at a heading removes the preceding blank line, never its marker",t=>{
  const {editor,key,source}=notebook(t,"Intro\n\n#Weekend plans\nDetails");
  const view=EditorView.findFromDOM(editor);
  assert.ok(view);
  editor.focus();
  view.dispatch({selection:{anchor:"Intro\n\n#".length}});
  key("Backspace");
  assert.equal(source(),"Intro\n#Weekend plans\nDetails");
  assert.equal(editor.querySelector(".heading").textContent,"Weekend plans");
  key("Backspace"); // A nonblank previous line is preserved below the heading.
  assert.equal(source(),"#Weekend plans\nIntro\nDetails");
  key("z",{ctrlKey:true});
  assert.equal(source(),"Intro\n#Weekend plans\nDetails");
  key("z",{ctrlKey:true});
  assert.equal(source(),"Intro\n\n#Weekend plans\nDetails");
});

test("forward Delete at a heading start deletes visible text, not its marker",t=>{
  const {editor,key,source}=notebook(t,"#Weekend plans");
  const view=EditorView.findFromDOM(editor);
  editor.focus();view.dispatch({selection:{anchor:1}});
  key("Delete");
  assert.equal(source(),"#eekend plans");
  assert.equal(editor.querySelector(".heading").textContent,"eekend plans");
});

test("the open line toolbar uses D to delete the targeted section",async t=>{
  const {editor,key,source,window}=notebook(t,"#Heading\nBody\n#Next\nTail");
  const view=EditorView.findFromDOM(editor);
  editor.focus();view.dispatch({selection:{anchor:0,head:8}});
  await Promise.resolve();await Promise.resolve();
  const menu=window.document.querySelector("#line-actions");
  assert.equal(menu.hidden,false);
  key("d");
  assert.equal(source(),"#Next\nTail");
  assert.equal(menu.hidden,true);
  key("z",{ctrlKey:true});
  assert.equal(source(),"#Heading\nBody\n#Next\nTail");
});

test("moving from a link into its toolbar keeps the destination visible",async t=>{
  const {editor,window}=notebook(t,"Article=https://example.com/story?x=1");
  const view=EditorView.findFromDOM(editor);
  const rect={left:0,top:0,right:600,bottom:24,width:600,height:24};
  view.contentDOM.getBoundingClientRect=()=>rect;
  Object.defineProperty(view,"documentTop",{get:()=>0,configurable:true});
  view.lineBlockAtHeight=()=>({from:0,to:37,top:0,bottom:24});
  view.lineBlockAt=()=>({from:0,to:37,top:0,bottom:24});
  window.Range.prototype.getClientRects=()=>[{left:10,right:110,top:0,bottom:24,width:100,height:24}];
  window.Range.prototype.getBoundingClientRect=()=>rect;
  const move=(node,x,y)=>node.dispatchEvent(new window.MouseEvent("pointermove",{bubbles:true,clientX:x,clientY:y}));
  move(editor.querySelector(".named"),50,10);
  await new Promise(r=>setTimeout(r,420));
  const menu=window.document.querySelector("#line-actions"),preview=window.document.querySelector("#preview");
  assert.equal(menu.hidden,false);
  assert.equal(preview.hidden,false);
  assert.equal(preview.textContent,"https://example.com/story?x=1");
  move(editor.querySelector(".cm-line"),150,20);
  move(menu.querySelector('[data-line="copy-line"]'),150,30);
  assert.equal(preview.hidden,false);
  assert.equal(preview.textContent,"https://example.com/story?x=1");
});
