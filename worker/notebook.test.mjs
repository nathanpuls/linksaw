import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

test("notebook formats Markdown without changing the saved source or #page links", t => {
  const dom = new JSDOM(readFileSync(new URL("../web/index.html", import.meta.url), "utf8"), {
    url: "https://linksaw.com/", runScripts: "dangerously",
    beforeParse(w) {
      w.matchMedia = () => ({ matches:true });
      w.scrollTo = () => {};
    },
  });
  t.after(() => dom.window.close());
  const { document, Event, KeyboardEvent, localStorage } = dom.window;
  const editor = document.querySelector("#editor");
  const mirror = document.querySelector("#mirror");
  const source = "# News\n## Today\n- **Read** *this* #news\n- [ ] Call\n<img src=x>";
  editor.value = source;
  editor.dispatchEvent(new Event("input"));
  assert.equal(mirror.textContent, source + "\u200b");
  assert.equal(mirror.querySelector(".heading").textContent, "# News");
  assert.equal(mirror.querySelector(".subheading").textContent, "## Today");
  assert.equal(mirror.querySelector("strong").textContent, "Read");
  assert.equal(mirror.querySelector("em").textContent, "this");
  assert.equal(mirror.querySelector(".bullet").textContent, "-");
  assert.equal(mirror.querySelector(".page").textContent, "#news");
  assert.equal(mirror.querySelector("img"), null);
  const pos = source.indexOf("[ ]");
  editor.setSelectionRange(pos,pos);
  editor.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",metaKey:true}));
  assert.equal(mirror.querySelector(".done .task").textContent, "- [x]");
  editor.dispatchEvent(new KeyboardEvent("keydown", {key:"z",metaKey:true}));
  assert.equal(JSON.parse(localStorage.getItem("linksaw.notebook.v1")).home, source);
});

test("slash searches send only the activated line and hashes open local notes", t => {
  const opened = [];
  const dom = new JSDOM(readFileSync(new URL("../web/index.html", import.meta.url), "utf8"), {
    url: "https://linksaw.com/", runScripts: "dangerously",
    beforeParse(w) {
      w.matchMedia = () => ({matches:true});
      w.scrollTo = () => {};
      w.open = (...args) => opened.push(args);
    },
  });
  t.after(() => dom.window.close());
  const {document, Event, KeyboardEvent, location} = dom.window;
  const editor = document.querySelector("#editor");
  function enter(line, shiftKey = false) {
    editor.value = "private note\n" + line;
    editor.dispatchEvent(new Event("input"));
    editor.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",shiftKey}));
  }
  for (const line of ["/", "# News", "https://example.com/news", "plain /text"]) enter(line);
  enter("/news", true);
  assert.equal(opened.length, 0);
  enter("/C++ & café #1");
  assert.equal(opened.length, 1);
  const [href, target, flags] = opened[0];
  const url = new URL(href);
  assert.equal(url.origin + url.pathname, "https://www.google.com/search");
  assert.equal(url.searchParams.get("q"), "C++ & café #1");
  assert.equal(target, "_blank");
  assert.equal(flags, "noopener,noreferrer");
  enter("#news");
  assert.equal(location.hash, "#news");
  assert.equal(opened.length, 1);
});
