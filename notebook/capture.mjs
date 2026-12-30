import {webAddress, safeLinkLabel, compactLabel} from "./format.mjs";

export const CAPTURE_KEY="linksaw.capture.v1";

// A token is generated in the browser and embedded only in that browser's
// bookmarklet. Arbitrary external links cannot silently append to the board.
export function captureText(params,token){
  if(!token||params.get("k")!==token)return null;
  const text=(params.get("add")??"").trim();
  const source=params.get("url")??"";
  if(text.length>200000||source.length>16000)return null;
  const url=source&&webAddress(source);
  if(source&&!url)return null;
  let link="";
  if(url){
    const label=safeLinkLabel(params.get("title"))||compactLabel(url);
    link=label+"="+source;
  }
  if(!text&&!link)return null;
  return [text,link].filter(Boolean).join("\n");
}
export function appendCapture(board,item){
  if(!board.trim())return item;
  return board+(board.endsWith("\n\n")?"":board.endsWith("\n")?"\n":"\n\n")+item;
}
export function bookmarklet(token,origin="https://linksaw.com"){
  // Only explicit user selection plus page title/URL. No fetching or
  // clipboard access from the source page.
  return "javascript:void(()=>{const p=new URLSearchParams({add:String(window.getSelection()||'').trim(),url:location.href,title:document.title,k:"+JSON.stringify(token)+",close:'1'});window.open("+JSON.stringify(origin+"/#")+"+p.toString(),'_blank','noopener,noreferrer')})()";
}
