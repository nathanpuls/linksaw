import test from "node:test";
import assert from "node:assert/strict";
import {captureText,appendCapture,bookmarklet} from "../notebook/capture.mjs";

test("captures a page title and exact URL including parameters",()=>{
  const params=new URLSearchParams({k:"secret",add:"",url:"https://example.com/article?x=1#part",title:"A useful article"});
  assert.equal(captureText(params,"secret"),"[A useful article](https://example.com/article?x=1#part)");
  assert.equal(captureText(params,"unknown"),null);
});
test("selected text and source append after the existing board without replacing it",()=>{
  const params=new URLSearchParams({k:"secret",add:"First line\nSecond line",url:"https://example.com/",title:"Example"});
  const item=captureText(params,"secret");
  assert.equal(appendCapture("#Notes\nKeep this",item),"#Notes\nKeep this\nFirst line\nSecond line\n[Example](https://example.com/)");
  assert.equal(appendCapture("Existing\n\n","New"),"Existing\n\nNew");
  assert.equal(appendCapture("Existing\n","New"),"Existing\nNew");
  assert.equal(appendCapture(appendCapture("Existing","One"),"Two"),"Existing\nOne\nTwo");
  assert.equal(appendCapture("","New"),"New");
});
test("rejects unauthorized, empty, non-web, or oversized captures",()=>{
  for(const p of [{add:"Hi"},{k:"secret"},{k:"secret",url:"javascript:alert(1)"},{k:"secret",add:"x".repeat(200001)}]){
    assert.equal(captureText(new URLSearchParams(p),"secret"),null);
  }
  assert.equal(captureText(new URLSearchParams({k:"secret",add:"Clipboard text"}),"secret"),"Clipboard text");
});
test("bookmarklet captures only explicitly selected text, title and URL in a fragment",()=>{
  const code=bookmarklet("secret");
  assert.match(code,/^javascript:/);
  assert.match(code,/window.getSelection/);
  assert.match(code,/location.href/);
  assert.match(code,/https:\/\/linksaw\.com\/#/);
  assert.doesNotMatch(code,/fetch\(|clipboard/);
});
