import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { homepage } from "../scripts/build-home.mjs";
import { namedValue } from "../notebook/format.mjs";

const html = homepage();
function notebook(t, text, {mobile=false}={}) {
  const opened = [], copied = [];
  const dom = new JSDOM(html, {
    url:"https://linksaw.com/", runScripts:"dangerously", pretendToBeVisual:true,
    beforeParse(w) {
      w.localStorage.setItem("linksaw.notebook.v1", JSON.stringify({home:text}));
      w.matchMedia = query => ({matches:query === '(pointer:coarse)' ? mobile : true,addListener(){},removeListener(){}});
      w.requestAnimationFrame = () => 1; w.scrollTo = () => {};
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
  const source = ()=>JSON.parse(localStorage.getItem("linksaw.notebook.v1")).home;
  return {opened,copied,editor,click,key,source,window:dom.window};
}

test("notebook formats Markdown, toggles tasks and preserves the original text on undo", t=>{
  const text = "# News\n## Today\n- **Read** *this* #news\n- [ ] Call\n<img src=x>";
  const {editor,source,click,key} = notebook(t,text);
  for(const [selector,label] of Object.entries({
    ".heading":"# News",".subheading":"## Today",strong:"Read",em:"this",".bullet":"-",".page":"#news"
  })) assert.equal(editor.querySelector(selector).textContent,label);
  assert.equal(editor.querySelectorAll("img[src]").length,0);
  click(editor.querySelector(".task"));
  assert.equal(editor.querySelector(".done .task").textContent,"- [x]");
  key("z",{ctrlKey:true});
  assert.equal(source(),text);
});

test("slash searches send only the activated line and hashes open local notes", t=>{
  const {opened,editor,key,click,window} = notebook(t,"private note\n#news\n/C++ & café #1");
  assert.equal(opened.length,0);
  key("Enter");
  assert.equal(opened.length,1);
  const [href,target,flags] = opened[0];
  const url = new URL(href);
  assert.equal(url.origin+url.pathname,"https://www.google.com/search");
  assert.equal(url.searchParams.get("q"),"C++ & café #1");
  assert.equal(target,"_blank");
  assert.equal(flags,"noopener,noreferrer");
  click(editor.querySelector(".page"));
  assert.equal(window.location.hash,"#news");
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
  const text = "AI news="+url+"\nAddress=123 Main Street";
  const {opened,copied,editor,click,key,source,window} = notebook(t,text);
  const [news,address] = editor.querySelectorAll(".named");
  assert.equal(news.textContent,"AI news");
  assert.equal(address.textContent,"Address");
  assert(!editor.textContent.includes(url));
  news.dispatchEvent(new window.MouseEvent("pointermove",{bubbles:true}));
  assert.equal(window.document.querySelector("#preview").textContent,url);
  click(news);
  click(address);
  assert.deepEqual(opened,[[url,"_blank","noopener,noreferrer"]]);
  assert.deepEqual(copied,["123 Main Street"]);
  click(news,true);
  assert(editor.textContent.includes(url));
  key("Enter");
  assert.equal(editor.querySelectorAll(".named").length,2);
  assert.equal(source(),text);
});

test("mobile Return writes a newline instead of activating a search or page", t=>{
  for(const text of ["/find cheap hosting", "#news", "https://example.com/long-link", "Map=https://example.com/"]) {
    const {opened,key,source,window} = notebook(t,text,{mobile:true});
    key("Enter");
    assert.equal(source(),text+"\n",text);
    assert.equal(opened.length,0);
    assert.equal(window.location.hash,"");
  }
});

test("mobile tap still opens a link and Return after revealing its value keeps the URL", t=>{
  const text = "Map=https://example.com/";
  const {editor,opened,key,click,source} = notebook(t,text,{mobile:true});
  click(editor.querySelector(".named"));
  assert.deepEqual(opened,[["https://example.com/","_blank","noopener,noreferrer"]]);
  click(editor.querySelector(".named"),true);
  key("Enter");
  assert.equal(source(),text+"\n");
  assert.equal(opened.length,1);
});
