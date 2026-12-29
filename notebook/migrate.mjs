import { namedValue, webAddress, prefixOf, sectionTag, linePair, searchGroup } from "./format.mjs";
import { searchAddress } from "./searches.mjs";

// v1 used #page for pages, # heading for headings, and /query for Google.
// Only migrate once. Keep original v1 data intact in its own storage key.
const LEGACY_LINK = /https?:\/\/[^\s<>"']+|(?<![\w@./#-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:[/?#][^\s<>"']*)?|(?<![\w/@#-])#[a-z0-9][a-z0-9_-]{0,79}(?![\w-])/gi;

function google(query) {
  const first=/^([a-z][\w-]*)(?:\s|$)/i.exec(query)?.[1];
  // A leading space explicitly selects Google even if the first word is
  // a configured shortcut. Most queries need no space.
  return "@"+(first && searchAddress(first)?" ":"")+query;
}

function migrateLinks(text) {
  return text.replace(LEGACY_LINK,m=>m.startsWith("#")?"/"+m.slice(1):m);
}

function oldPrefix(text) {
  const indent=/^[ \t]*/.exec(text)[0];
  let body=text.slice(indent.length), prefix="",heading=false,task=false;
  for(let i=0;i<2;i++){
    const h=!heading && /^(#{1,2})[ \t]/.exec(body);
    const t=!task && /^- (?:\[([ xX])\](?=\s|$))?/.exec(body);
    if(h){heading=true;prefix+=h[1];body=body.slice(h[0].length);}
    else if(t){task=true;prefix+=t[1]?.toLowerCase()==="x"?"-[x]":"-";body=body.slice(t[0].length).replace(/^[ \t]/,"");}
    else break;
  }
  return {indent,prefix,body};
}

export function migrateLine(text,inherited=false) {
  const {indent,prefix,body}=oldPrefix(text);
  if(namedValue(body) || webAddress(body))return indent+prefix+body;
  const slash=/^\/(?!\/)(.*)$/.exec(body);
  const quick=/^@\s+(.+)$/.exec(body);
  const explicit=/^@([a-z][\w-]*)(?:\s+(.*))?$/i.exec(body);
  if(slash && slash[1].trim())return indent+prefix+google(slash[1].trim());
  if(quick)return indent+prefix+google(quick[1]);
  if(explicit && searchAddress(explicit[1],explicit[2]??""))return indent+prefix+body;
  if(inherited && body.trim() && !/^[@/#]/.test(body.trimStart()))return indent+prefix+body;
  // Existing renamed links are atomic: their labels and destinations are
  // not page links, so leave both untouched.
  let last=0,result="";
  for(const m of body.matchAll(/\[((?:\\.|[^\]\\])+)\]\((\S+?)\)(?=$|\s|[.,;!?])/g)){
    if(!webAddress(m[2]))continue;
    result+=migrateLinks(body.slice(last,m.index))+m[0];
    last=m.index+m[0].length;
  }
  return indent+prefix+result+migrateLinks(body.slice(last));
}

export function migrateNote(text){
  const groups=[];
  return text.split("\n").map(line=>{
    const {indent,body}=oldPrefix(line);
    const depth=indent.replace(/\t/g,"    ").length;
    if(line.trim())while(groups.length && depth<=groups.at(-1))groups.pop();
    const result=migrateLine(line,groups.length>0);
    const parent=/^@([a-z][\w-]*)\s*$/i.exec(body);
    if(parent && searchAddress(parent[1]))groups.push(depth);
    return result;
  }).join("\n");
}

// v2 used #Heading and /page. Transform only recognized prefixes and page
// links, retaining full URLs, named values, and the original search query.
const V2_LINK = /https?:\/\/[^\s<>"']+|(?<![\w@./#-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:[/?#][^\s<>"']*)?|(?<![\w@./-])\/(?!\/)[a-z0-9][a-z0-9_-]{0,79}(?![\w/-])/gi;
function v2Prefix(line){
  const indent=/^[ \t]*/.exec(line)[0];
  let offset=indent.length, heading=false, task=false, converted=line;
  for(let i=0;i<2;i++){
    const rest=line.slice(offset);
    const h=!heading && /^(#{1,2})(?!#)[ \t]*/.exec(rest);
    const t=!task && /^-(?:[ \t]?\[([ xX])\])?/.exec(rest);
    if(h){
      heading=true;
      converted=converted.slice(0,offset)+"!".repeat(h[1].length)+converted.slice(offset+h[1].length);
      offset+=h[0].length;
    }else if(t){
      task=true;offset+=t[0].length;
      if(/[ \t]/.test(line[offset]||""))offset++;
    }else break;
  }
  return {indent,prefix:converted.slice(0,offset),body:line.slice(offset)};
}
function v2Links(text){return text.replace(V2_LINK,m=>m.startsWith("/")?"#"+m.slice(1):m);}
export function migrateV2Note(text){
  const groups=[];
  return text.split("\n").map(line=>{
    const {indent,prefix,body}=v2Prefix(line);
    const depth=indent.replace(/\t/g,"    ").length;
    if(line.trim())while(groups.length && depth<=groups.at(-1))groups.pop();
    const inherited=groups.length>0 && body.trim() && !/^[@/#]/.test(body.trimStart()) && !webAddress(body.trim());
    const parent=/^@([a-z][\w-]*)\s*$/i.exec(body);
    if(parent && searchAddress(parent[1]))groups.push(depth);
    if(namedValue(body)||webAddress(body)||/^@/.test(body.trimStart())||inherited)return prefix+body;
    let last=0,result="";
    for(const m of body.matchAll(/\[((?:\\.|[^\]\\])+)\]\((\S+?)\)(?=$|\s|[.,;!?])/g)){
      if(!webAddress(m[2]))continue;
      result+=v2Links(body.slice(last,m.index))+m[0];last=m.index+m[0].length;
    }
    return prefix+result+v2Links(body.slice(last));
  }).join("\n");
}


// Retire the old ! heading syntax for ordinary headings, keeping specialized
// legacy link/search headings intact so their destinations are not changed.
export function migrateSections(text){
  const groups=[];
  return text.split("\n").map(line=>{
    const depth=/^[ \t]*/.exec(line)[0].replace(/\t/g,"    ").length;
    if(line.trim())while(groups.length&&depth<=groups.at(-1))groups.pop();
    const {heading,offset}=prefixOf(line),body=line.slice(offset);
    const group=searchGroup(line);if(group)groups.push(depth);
    if(!heading)return line;
    const tag=sectionTag(line);
    if(!tag&&(!/^[a-z0-9]/i.test(body)||linePair(line)||webAddress(body)||groups.length))return line;
    return line.slice(0,heading.start)+line.slice(heading.end,offset)+(tag?"":"#")+body;
  }).join("\n");
}
