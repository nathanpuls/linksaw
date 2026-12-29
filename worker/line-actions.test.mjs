import test from "node:test";
import assert from "node:assert/strict";
import {Text} from "@codemirror/state";
import {paragraphAt, removeLineRange, headingChange} from "../notebook/line-actions.mjs";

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
