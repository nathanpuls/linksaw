import test from "node:test";
import assert from "node:assert/strict";
import {previewAddress} from "../notebook/preview-url.mjs";
import {fetchPublicTitle,handleTitlePreview} from "./title-preview.mjs";

test("only public HTTPS metadata addresses, no tracking or secrets",()=>{
  assert.equal(previewAddress("https://news.example.com/an-article?utm_source=abc#section"),"https://news.example.com/an-article");
  assert.equal(previewAddress("https://blog.example.com/?p=123"),"https://blog.example.com/?p=123");
  for(const value of ["http://example.com/","https://127.0.0.1/","https://[::1]/","https://localhost/","https://foo.internal/","https://example.com:8443/","https://a:b@example.com/","https://linksaw.com/title-preview","https://mail.google.com/mail/","https://docs.google.com/document/d/123","https://example.com/reset/123","https://example.com/article?access_token=secret","https://example.com/?q=search"])
    assert.equal(previewAddress(value),null,value);
});
test("metadata fetch checks each redirect, caps body size and returns only title",async()=>{
  const targets=[];
  const request=async(url,options)=>{
    targets.push(url);assert.equal(options.redirect,"manual");assert.deepEqual(Object.keys(options.headers),["Accept"]);
    return targets.length===1?new Response(null,{status:302,headers:{Location:"https://news.example.com/story?utm_source=abc"}}):new Response("x".repeat(300000),{headers:{"Content-Type":"text/html; charset=utf-8"}});
  };
  const title=await fetchPublicTitle("https://news.example.com/redirect",{request,parse:async bytes=>{assert.equal(bytes.length,256*1024);return "A real title";}});
  assert.equal(title,"A real title");assert.deepEqual(targets,["https://news.example.com/redirect","https://news.example.com/story"]);
  let calls=0;
  assert.equal(await fetchPublicTitle("https://news.example.com/redirect",{request:async()=>{calls++;return new Response(null,{status:302,headers:{Location:"https://127.0.0.1/"}});}}),null);
  assert.equal(calls,1);
  assert.equal(await fetchPublicTitle("https://news.example.com/story",{request:async()=>new Response("image",{headers:{"Content-Type":"image/png"}}),parse:()=>assert.fail()}),null);
});
test("preview endpoint requires a same-origin JSON request and rate limiter",async()=>{
  const request=(url,headers={})=>new Request("https://linksaw.com/title-preview",{method:"POST",headers:{"Origin":"https://linksaw.com","Content-Type":"application/json",...headers},body:JSON.stringify({url})});
  let keys=[];
  const env={TITLE_PREVIEW_LIMIT:{limit:async({key})=>{keys.push(key);return {success:true};}}};
  assert.equal((await handleTitlePreview(request("https://example.com",{Origin:"https://evil.example"}),env)).status,403);
  assert.equal((await handleTitlePreview(request("https://example.com"),{})).status,503);
  assert.equal((await handleTitlePreview(request("https://127.0.0.1"),env)).status,400);
  assert.deepEqual(keys,["ip:unknown","all"]);
  assert.equal((await handleTitlePreview(request("https://example.com"),{TITLE_PREVIEW_LIMIT:{limit:async()=>({success:false})}})).status,429);
});
