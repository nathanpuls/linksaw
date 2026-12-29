import {previewAddress} from "../notebook/preview-url.mjs";

const LIMIT=256*1024;
async function readLimited(body,limit) {
  if(!body)return new Uint8Array();
  const reader=body.getReader(), bytes=new Uint8Array(limit);
  let offset=0;
  try{
    while(offset<limit){
      const {done,value}=await reader.read();
      if(done)break;
      const part=value.subarray(0,limit-offset);
      bytes.set(part,offset);offset+=part.length;
    }
  }finally{await reader.cancel().catch(()=>{});}
  return bytes.subarray(0,offset);
}
function cleanTitle(value) {
  const title=String(value??"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,180);
  if(!title || /^(?:just a moment|access denied|attention required|robot check|request blocked|verify (?:that )?you are human|page not found|403 forbidden|404 not found|sign in|log in|captcha|security check|amazon\.com:? online shopping)(?:[\s.!:–—|].*)?$/i.test(title))return null;
  return title;
}
async function extractTitle(bytes) {
  let og="",twitter="",title="";
  // HTMLRewriter parses metadata without executing scripts or returning HTML.
  const rewriter=new HTMLRewriter()
    .on('head meta[property="og:title"]',{element(e){og ||= e.getAttribute("content")??"";}})
    .on('head meta[name="twitter:title"],head meta[property="twitter:title"]',{element(e){twitter ||= e.getAttribute("content")??"";}})
    .on("head title",{text(t){if(title.length<1024)title+=t.text;}});
  await rewriter.transform(new Response(bytes,{headers:{"Content-Type":"text/html; charset=utf-8"}})).arrayBuffer();
  return cleanTitle(og)||cleanTitle(twitter)||cleanTitle(title);
}

export async function fetchPublicTitle(address,{request=fetch,parse=extractTitle}={}) {
  let target=previewAddress(address);
  if(!target)return null;
  // Workers' public fetch rejects non-public DNS/IP targets. Every redirect
  // is checked again; no cookies, auth headers, user-agent spoofing or body.
  const signal=AbortSignal.timeout(4500);
  try{
    for(let i=0;i<4;i++){
      const response=await request(target,{redirect:"manual",signal,headers:{Accept:"text/html,application/xhtml+xml"}});
      if([301,302,303,307,308].includes(response.status)){
        await response.body?.cancel();
        const location=response.headers.get("Location");
        target=location?previewAddress(new URL(location,target).href):null;
        if(!target)return null;
        continue;
      }
      if(!response.ok || !/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(response.headers.get("Content-Type")??"")){
        await response.body?.cancel();return null;
      }
      return cleanTitle(await parse(await readLimited(response.body,LIMIT)));
    }
  }catch{/* blocked, unavailable, or timed out */}
  return null;
}

export async function handleTitlePreview(request,env){
  const reply=(title,status=200)=>Response.json({title},{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
  if(request.method!=="POST")return reply(null,405);
  if(request.headers.get("Origin")!=="https://linksaw.com" || request.headers.get("Sec-Fetch-Site")==="cross-site")return reply(null,403);
  if(!/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type")??""))return reply(null,415);
  if(!env.TITLE_PREVIEW_LIMIT)return reply(null,503);
  const ip=request.headers.get("CF-Connecting-IP")??"unknown";
  try{
    if(!(await env.TITLE_PREVIEW_LIMIT.limit({key:"ip:"+ip})).success || !(await env.TITLE_PREVIEW_LIMIT.limit({key:"all"})).success)return reply(null,429);
    const data=JSON.parse(new TextDecoder().decode(await readLimited(request.body,4096)));
    const address=previewAddress(data?.url);
    if(!address)return reply(null,400);
    return reply(await fetchPublicTitle(address));
  }catch{return reply(null,400);}
}
