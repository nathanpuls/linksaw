import test from "node:test";
import assert from "node:assert/strict";
import {EditorState, Text} from "@codemirror/state";
import {history, isolateHistory, undo} from "@codemirror/commands";
import {paragraphAt, removeLineRange, headingChange, deleteLineRange, clearSectionRange} from "../notebook/line-actions.mjs";

test("logical lines and blank-line-separated paragraphs are different ranges",()=>{
  const doc=Text.of(["First line","Second line","","Other paragraph",""]);
  assert.deepEqual(paragraphAt(doc,doc.line(2).from),{from:0,to:doc.line(2).to,first:1,last:2});
  assert.equal(paragraphAt(doc,doc.line(4).from).first,4);
  assert.equal(paragraphAt(doc,doc.line(3).from).last,3);
  const one=removeLineRange(doc,doc.line(2).from,doc.line(2).to);
  assert.equal(doc.replace(one.from,one.to,Text.empty).toString(),"First line\n\nOther paragraph\n");
  const paragraph=paragraphAt(doc,doc.line(2).from);
  const many=removeLineRange(doc,paragraph.from,paragraph.to);
  assert.equal(doc.replace(many.from,many.to,Text.empty).toString(),"\nOther paragraph\n");
});

test("heading actions preserve indentation, task syntax and exact links",()=>{
  for(const [source,level,want] of [
    ["Plain text",1,"!Plain text"],
    ["!Plain text",2,"!!Plain text"],
    ["!!Plain text",0,"Plain text"],
    ["!#Projects",1,"#Projects"],
    ["  -Call Mom",1,"  !-Call Mom"],
    ["  -!Call Mom",2,"  -!!Call Mom"],
    ["Google=https://google.com",1,"!Google=https://google.com"]
  ]){
    const doc=Text.of([source]),change=headingChange(doc.line(1),level);
    assert.equal(doc.replace(change.from,change.to,Text.of([change.insert])).toString(),want);
  }
});

test("deleting the final line does not leave an extra empty line",()=>{
  const doc=Text.of(["Keep","Remove"]);
  const last=doc.line(2),change=removeLineRange(doc,last.from,last.to);
  assert.equal(doc.replace(change.from,change.to,Text.empty).toString(),"Keep");
});

test("clear page undo restores exactly the current page without undoing an earlier edit",()=>{
  let state=EditorState.create({doc:"before",extensions:[history()]});
  const dispatch=tr=>{state=tr.state;};
  dispatch(state.update({changes:{from:0,to:6,insert:"after"},userEvent:"input.complete"}));
  dispatch(state.update({changes:{from:0,to:state.doc.length},annotations:isolateHistory.of("full"),userEvent:"delete.page"}));
  assert.equal(state.doc.toString(),"");
  assert.equal(undo({state,dispatch}),true);
  assert.equal(state.doc.toString(),"after");
});

test("task toggle adds or removes the marker without changing other syntax",async()=>{
  const {taskChange}=await import("../notebook/line-actions.mjs");
  for(const [original,expected] of [["Call Mom","-Call Mom"],["-[x]Call Mom","Call Mom"],["- Call Mom","Call Mom"],["  #Weekend plans","  -#Weekend plans"],["  -#Weekend plans","  #Weekend plans"],["-Google=https://google.com","Google=https://google.com"]]){
    const change=taskChange({text:original,from:0});
    assert.equal(original.slice(0,change.from)+change.insert+original.slice(change.to),expected);
  }
});

test("bold and italic compose and toggle independently",async()=>{
  const {toggleEmphasis:t,emphasisActive:a,emphasisRuns:r}=await import("../notebook/format.mjs");
  assert.equal(t("*Patent pending*",2),"***Patent pending***");
  assert.equal(t("***Patent pending***",2),"*Patent pending*");
  assert.equal(t("***Patent pending***",1),"**Patent pending**");
  assert.equal(t("**Patent pending**",1),"***Patent pending***");
  assert.ok(a("***Patent pending***",1)&&a("***Patent pending***",2));
  assert.ok(!a("*Patent pending*",2));
  assert.deepEqual(r(t("**Hello world**",1,8,13)).filter(x=>x.mask).map(x=>[x.text,x.mask]),[["Hello",2],["world",3]]);
  assert.deepEqual(r(t("**Hello world**",1,4,7)).map(x=>x.text).join(""),"Hello world");
});

test("sidebar reorder moves full sections, preserving preamble, text, and final newline",async()=>{
  const {reorderSection}=await import("../notebook/line-actions.mjs");
  const text="Preamble\n#One\nA\n\n#Two\nB\n#Three\nC\n";
  assert.deepEqual(reorderSection(text,"Three","One"),{text:"Preamble\n#Three\nC\n\n#One\nA\n\n#Two\nB\n",anchor:9});
  assert.equal(reorderSection(text,"One","Three",true).text,"Preamble\n#Two\nB\n#Three\nC\n#One\nA\n\n");
  assert.equal(reorderSection(text,"One","Two"),null);
});

test("copy from a heading includes its title and all section lines, not the next heading",async()=>{
  const {copyLineText}=await import("../notebook/line-actions.mjs");
  const doc=Text.of(["#Weekend adventures","@Maps tacos","-Buy coffee","","#Next","Done",""]);
  assert.equal(copyLineText(doc,doc.line(1)),"Weekend adventures\n@Maps tacos\n-Buy coffee");
  assert.equal(copyLineText(doc,doc.line(2)),"@Maps tacos");
  assert.equal(copyLineText(doc,doc.line(5)),"Next\nDone");
});

test("heading deletion removes only its entire section and undo restores it",()=>{
  const original="Preamble\n#First\n**A**\n-B\n\n#Middle\nC\n\n#Last\nD\n";
  for(const [line,expected] of [
    [2,"Preamble\n#Middle\nC\n\n#Last\nD\n"],
    [6,"Preamble\n#First\n**A**\n-B\n\n#Last\nD\n"],
    [9,"Preamble\n#First\n**A**\n-B\n\n#Middle\nC\n"],
    [3,"Preamble\n#First\n-B\n\n#Middle\nC\n\n#Last\nD\n"]
  ]){
    let state=EditorState.create({doc:original,extensions:[history()]});
    const dispatch=tr=>{state=tr.state;};
    const changes=deleteLineRange(state.doc,state.doc.line(line));
    dispatch(state.update({changes,annotations:isolateHistory.of("full"),userEvent:"delete.line"}));
    assert.equal(state.doc.toString(),expected);
    assert.equal(undo({state,dispatch}),true);
    assert.equal(state.doc.toString(),original);
  }
  const doc=Text.of(["#Only","Text"]);
  assert.deepEqual(deleteLineRange(doc,doc.line(1)),{from:0,to:doc.length});
});

test("clear section keeps its heading and a blank writing line without touching other sections",()=>{
  const doc=Text.of(["#One","**A**","-B","","#Two","C"]);
  const first=clearSectionRange(doc,doc.line(1));
  assert.equal(doc.replace(first.from,first.to,Text.of(first.insert.split("\n"))).toString(),"#One\n\n#Two\nC");
  const last=clearSectionRange(doc,doc.line(5));
  assert.equal(doc.replace(last.from,last.to,Text.of(last.insert.split("\n"))).toString(),"#One\n**A**\n-B\n\n#Two\n");
  assert.equal(clearSectionRange(doc,doc.line(2)),null);
  const empty=Text.of(["#Empty","","#Next"]);
  assert.equal(clearSectionRange(empty,empty.line(1)),null);
});
