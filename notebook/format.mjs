import {previewAddress} from "./preview-url.mjs";
import {searchAddress, legacyGoogle, getShortcuts, SEARCHES} from "./searches.mjs";

const LINK = /https?:\/\/[^\s<>"']+|(?<![\w@./#-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:[/?#][^\s<>"']*)?|(?<![\w/@#-])#[a-z0-9][a-z0-9_-]{0,79}(?![\w-])/gi;

function trimUrl(text) {
  text = text.replace(/[.,;:!?]+$/g, "");
  for (const [open, close] of [["(",")"],["[","]"],["{","}"]]) {
    while (text.endsWith(close) && text.split(close).length > text.split(open).length) text = text.slice(0,-1);
  }
  return text;
}

// Only web addresses are actionable. Never treat arbitrary URI schemes as links.
export function webAddress(value) {
  if (/[\s<>"\\]/.test(value)) return null;
  const explicit = /^https?:\/\/[^/]/i.test(value);
  if (!explicit && !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:[/?#]|$)/i.test(value)) return null;
  try {
    const url = new URL(explicit ? value : "https://" + value);
    return url.username || url.password ? null : url.href;
  } catch { return null; }
}

export function namedValue(text) {
  // Split once. Query parameters and embedded equals signs belong to the value.
  const i = text.indexOf("=");
  if (i < 1 || i === text.length-1 || /[\s=]/.test(text[i-1]+text[i+1])) return null;
  const label = text.slice(0,i);
  const value = text.slice(i+1);
  if (/^(?:[\s!/#@-])|[:/?&<>]/.test(label) || (webAddress(label) && !webAddress(value))) return null;
  return {label, value, href:webAddress(value)};
}


export function prefixOf(text) {
  let offset=/^[ \t]*/.exec(text)[0].length, heading=null, task=null;
  // Prefixes compose without spaces, e.g. "!-Call" or "-!Call".
  for(let i=0;i<2;i++) {
    const rest=text.slice(offset);
    const h=!heading && /^(!{1,2})(?!!)[ \t]*/.exec(rest);
    const t=!task && /^-(?:[ \t]?\[([ xX])\])?/.exec(rest);
    if(h) {
      heading={start:offset,end:offset+h[0].length,style:h[1].length===1?"heading":"subheading"};
      offset=heading.end;
    } else if(t) {
      const end=offset+t[0].length;
      task={start:offset,end,done:/x/i.test(t[1]||"")};
      offset=end+(/\s/.test(text[end]||"")?1:0);
    } else break;
  }
  return {offset,heading,task};
}

// A hashtag at the start of a logical line is both a heading and anchor.
export function sectionTag(text){
  const {offset}=prefixOf(text);
  const body=text.slice(offset);
  const match=/^#(?!#)[ \t]*(\S.*)$/u.exec(body);
  const name=match?.[1].trim();
  return name?{name,start:offset,end:offset+body.trimEnd().length}:null;
}

// The source URL remains exact. Prefer a meaningful local title from its
// path (or search query) without fetching the destination or using an API.
export function safeLinkLabel(value) {
  return String(value??"").replace(/[\r\n:<>/?&=]/g," ").trim().replace(/^[!#@-]+/,"").replace(/\s+/g," ").trim().slice(0,120).trim();
}

export function compactLabel(url) {
  try {
    const parsed=new URL(url),host=parsed.hostname.replace(/^www\./i,"");
    const segments=parsed.pathname.split("/").filter(Boolean);
    const amazon=/(?:^|\.)amazon\.(?:com|co\.uk|ca|de|fr|it|es|com\.au|co\.jp|in)$/i.test(host);
    const dp=segments.indexOf("dp");
    // Amazon's human-readable product slug comes BEFORE the ASIN.
    if(amazon && dp>0){
      const product=safeLinkLabel(decodeURIComponent(segments[dp-1]).replace(/[-_]+/g," "));
      if(product)return product.charAt(0).toUpperCase()+product.slice(1);
    }
    let slug=decodeURIComponent(segments.at(-1)??"");
    if(/^(search|results)$/i.test(slug) || /(^|\.)amazon\.com$/i.test(host)&&slug==="s"){
      const query=parsed.searchParams.get("q")??parsed.searchParams.get("search_query")??parsed.searchParams.get("query")??parsed.searchParams.get("k");
      if(query){const label=safeLinkLabel(query);if(label)return label;}
    }
    slug=slug.replace(/\.(?:html?|php|aspx?|pdf|md|txt)$/i,"").replace(/^(?:19|20)\d{2}[-_]\d{2}[-_]\d{2}[-_]/,"").replace(/[-_]\d{6,}$/,"");
    // Skip generic endpoints and opaque identifiers (document IDs, UUIDs,
    // tracking codes, and videos whose titles are absent from the address).
    if(!slug || /^(?:index|home|default|watch|view|edit|open|share|download|login|signin|search|results|s|id|embed)$/i.test(slug)
      || /^[a-f0-9-]{16,}$/i.test(slug) || /^[a-z0-9]{24,}$/i.test(slug)
      || /^[a-z0-9_-]{16,}$/i.test(slug)&&!/[aeiou]/i.test(slug) || !/\p{L}/u.test(slug)
      || /(?:^|\.)(?:youtu\.be)$/i.test(host))return host;
    const label=safeLinkLabel(slug.replace(/[-_]+/g," "));
    return label ? label.charAt(0).toUpperCase()+label.slice(1) : host;
  } catch { return url; }
}

export function linePair(text) {
  const prefix=prefixOf(text);
  const pair=namedValue(text.slice(prefix.offset));
  return pair ? {...pair,offset:prefix.offset} : null;
}

export function searchGroup(text) {
  const body=text.slice(prefixOf(text).offset);
  const parent=/^@([a-z][\w-]*)(?:\s+.*)?$/i.exec(body);
  return parent && searchAddress(parent[1]) ? parent[1] : null;
}

function searchTooltip(name, destination, explicit, defaultGoogle) {
  if(defaultGoogle)return null;
  const row=getShortcuts().find(row=>row.name.toLowerCase()===name.toLowerCase());
  const builtIn=Object.keys(SEARCHES).find(key=>key.toLowerCase()===name.toLowerCase()&&row?.template===SEARCHES[key]);
  // A custom alias may have an entirely different destination. Show the
  // actual URL; for standard named searches, the visible name is sufficient.
  if(!builtIn)return destination;
  if(explicit||builtIn==="Google"||builtIn==="Maps")return null;
  return (builtIn==="Maps"?"Google Maps":builtIn)+" Search";
}

// Emphasis uses a bit mask: italic = 1, bold = 2, both = 3.
// Parse once for rendering and toolbar state. Adjacent spans can share
// a run of delimiters because each match consumes its own closing marker.
export function emphasisRuns(text){
  const runs=[];
  let last=0;
  for(const m of text.matchAll(/(\*{1,3})(?![\s*])([^*\n]*?[^\s*])\1/g)){
    if(m.index>last)runs.push({start:last,end:m.index,mask:0,text:text.slice(last,m.index)});
    const start=m.index+m[1].length,end=start+m[2].length;
    runs.push({start,end,mask:m[1].length,text:m[2],open:m.index,close:m.index+m[0].length});
    last=m.index+m[0].length;
  }
  if(last<text.length)runs.push({start:last,end:text.length,mask:0,text:text.slice(last)});
  return runs;
}
export function emphasisActive(text,mask,from=0,to=text.length){
  const selected=emphasisRuns(text).filter(r=>r.text.slice(Math.max(0,from-r.start),Math.max(0,Math.min(r.end,to)-r.start)).trim());
  return selected.length>0&&selected.every(r=>(r.mask&mask)===mask);
}
export function toggleEmphasis(text,mask,from=0,to=text.length){
  const remove=emphasisActive(text,mask,from,to),pieces=[];
  const add=(text,mask)=>{
    if(!text)return;
    if(pieces.at(-1)?.mask===mask)pieces.at(-1).text+=text;
    else pieces.push({text,mask});
  };
  for(const run of emphasisRuns(text)){
    const a=Math.max(run.start,Math.min(run.end,from)),b=Math.max(a,Math.min(run.end,to));
    add(run.text.slice(0,a-run.start),run.mask);
    const mid=run.text.slice(a-run.start,b-run.start);
    const start=mid.search(/\S/),end=mid.trimEnd().length;
    if(start<0)add(mid,run.mask);
    else{
      add(mid.slice(0,start),run.mask);
      add(mid.slice(start,end),remove?run.mask&~mask:run.mask|mask);
      add(mid.slice(end),run.mask);
    }
    add(run.text.slice(b-run.start),run.mask);
  }
  return pieces.map(({text,mask})=>{
    if(!mask||!text.trim())return text;
    const a=text.search(/\S/),b=text.trimEnd().length,marker="*".repeat(mask);
    return text.slice(0,a)+marker+text.slice(a,b)+marker+text.slice(b);
  }).join("");
}

export function formatLine(text, from, mark, {skipBody=false,inheritedSearch=null}={}) {
  const {offset:prefix,heading,task}=prefixOf(text);
  const section=sectionTag(text);
  if(section)mark("heading",from,from);
  if(heading) {
    if(!section)mark(heading.style,from,from);
    mark(text.length>heading.end?"heading-syntax":"syntax",from+heading.start,from+heading.end);
  }
  if(task) {
    mark(task.done?"done":"todo",from,from);
    mark("task",from+task.start,from+task.end,"toggle");
    if(text.length>prefix) mark("item",from+prefix,from+text.length);
  }
  if(skipBody) return;
  const body=text.slice(prefix);
  if(section){
    mark("page",from+section.start,from+section.end,"#"+section.name);
    const marker=/^#[ \t]*/.exec(text.slice(section.start))[0];
    mark("heading-syntax",from+section.start,from+section.start+marker.length);
  }
  const command=/^(\s*)@([a-z][\w-]*)(?:\s+(.*))?$/i.exec(body);
  const quick=/^(\s*)@(.*)$/.exec(body);
  const inherited=(body.trim() && !/^[@/#]/.test(body.trimStart()) && !webAddress(body.trim())) ? inheritedSearch : null;
  const explicit=command && searchAddress(command[2],command[3]??"");
  const destination=explicit || (quick ? legacyGoogle(quick[2]) : inherited ? searchAddress(inherited,body) : null);
  if(destination) {
    const indentation=(command||quick)?.[1].length??0;
    const start=from+prefix+indentation;
    const name=explicit?command[2]:quick?"Google":inherited;
    const mode=explicit?"explicit":quick?"default":"inherited";
    const query=(explicit?command[3]??"":quick?quick[2]:body).trim();
    mark("link search",start,from+text.length,destination,null,searchTooltip(name,destination,!!explicit,!explicit&&!!quick),{name,query,mode});
    if((command||quick)&&!(explicit&&!query)){
      // Searches display only their query beside the favicon. Standalone
      // shortcuts are rendered as a single icon widget by the editor.
      const marker=(explicit&&query?/^@[a-z][\w-]*[ \t]+/i:/^@[ \t]*/).exec(body.slice(indentation))[0];
      mark("link-syntax",start,start+marker.length);
    }
    return;
  }

  function links(chunk, offset) {
    for (const m of chunk.matchAll(LINK)) {
      const page = m[0].startsWith("#");
      if(page&&section)continue;
      const label = page ? m[0] : trimUrl(m[0]);
      const dest = page ? label : webAddress(label);
      if(!dest) continue;
      if(!page && label.length>55) {
        mark("compact",offset+m.index,offset+m.index+label.length,dest,{label:compactLabel(dest),value:label,href:dest});
      } else {
        mark(page?"page":"link",offset+m.index,offset+m.index+label.length,dest);
      }
    }
  }
  function emphasis(chunk, offset) {
    for(const run of emphasisRuns(chunk)){
      if(run.mask){
        mark("emphasis-syntax",offset+run.open,offset+run.start);
        if(run.mask&2)mark("strong",offset+run.start,offset+run.end);
        if(run.mask&1)mark("em",offset+run.start,offset+run.end);
        mark("emphasis-syntax",offset+run.end,offset+run.close);
      }
      links(run.text,offset+run.start);
    }
  }
  // Internal representation of renamed links in prose. Users needn't type this.
  let last=0;
  for(const m of body.matchAll(/\[((?:\\.|[^\]\\])+)\]\((\S+?)\)(?=$|\s|[.,;!?])/g)) {
    const href=webAddress(m[2]);
    if(!href) continue;
    emphasis(body.slice(last,m.index),from+prefix+last);
    const start=from+prefix+m.index;
    mark("compact",start,start+m[0].length,href,{label:m[1].replace(/\\([\\\]])/g,"$1"),value:m[2],href});
    last=m.index+m[0].length;
  }
  emphasis(body.slice(last),from+prefix+last);
}

// The sidebar follows the same actual hashtags as the editor, not arbitrary
// hash characters inside URLs, copyable values or search queries.
export function pageAnchors(text) {
  const locations=new Map(),groups=[];
  let offset=0;
  for(const line of text.split("\n")) {
    const depth=/^[ \t]*/.exec(line)[0].replace(/\t/g,"    ").length;
    if(line.trim())while(groups.length && depth<=groups.at(-1).depth)groups.pop();
    const prefix=prefixOf(line);
    if(!linePair(line))formatLine(line,0,(style,start,end,dest)=>{
      if(style!=="page"||!dest)return;
      const name=dest.slice(1);
      // Prefer a section heading, then a leading hashtag, then a reference.
      // Duplicate tags jump to the first best match in the document.
      const rank=start===prefix.offset?(prefix.heading?3:2):1;
      if(!locations.has(name)||locations.get(name).rank<rank)locations.set(name,{name,from:offset,rank});
    },{inheritedSearch:groups.at(-1)?.name??null});
    const group=searchGroup(line);
    if(group)groups.push({depth,name:group});
    offset+=line.length+1;
  }
  // A short inline reference can point to a unique multiword heading.
  // Do not give that reference a second, misleading sidebar entry.
  const headings=[...locations.values()].filter(a=>a.rank>=2);
  return [...locations.values()].filter(a=>a.rank>=2||headings.filter(h=>h.name.split(/\s+/)[0]===a.name).length!==1)
    .sort((a,b)=>a.from-b.from).map(({name,from})=>({name,from}));
}
export function pageLinks(text){return pageAnchors(text).map(a=>a.name);}

// Fetch metadata only for actual YouTube videos, never arbitrary destinations.
// The original URL (including timestamps and playlist context) is retained.
export function youtubeVideoId(value) {
  try {
    const u=new URL(value), host=u.hostname.toLowerCase(), path=u.pathname.split("/").filter(Boolean);
    let id=null;
    if(host==="youtu.be" && path.length===1)id=path[0];
    else if(["youtube.com","www.youtube.com","m.youtube.com","music.youtube.com"].includes(host)){
      if(u.pathname==="/watch")id=u.searchParams.get("v");
      else if(path.length===2 && ["shorts","live","embed"].includes(path[0]))id=path[1];
    }
    return /^[-_a-zA-Z0-9]{11}$/.test(id??"")?id:null;
  }catch{return null;}
}

export async function youtubeTitle(id) {
  if(!/^[-_a-zA-Z0-9]{11}$/.test(id??""))return null;
  const endpoint=new URL("https://www.youtube.com/oembed");
  endpoint.searchParams.set("url","https://www.youtube.com/watch?v="+id);
  endpoint.searchParams.set("format","json");
  try {
    const response=await fetch(endpoint,{credentials:"omit",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(5000)});
    if(!response.ok)return null;
    const data=await response.json();
    return typeof data.title==="string"?data.title.replace(/\s+/g," ").trim().slice(0,180)||null:null;
  }catch{return null;}
}

export function titledLink(title,value) {
  const label=String(title).replace(/\s+/g," ").trim();
  const named=label+"="+value;
  if(linePair(named)?.value===value && linePair(named)?.label===label)return named;
  // Markdown representation preserves punctuation that named syntax cannot.
  if(!/[()]/.test(value))return "["+label.replace(/[\\\]]/g,"\\$&")+"]("+value+")";
  const fallback=safeLinkLabel(label);
  return fallback && linePair(fallback+"="+value)?.value===value?fallback+"="+value:null;
}

export async function pastedLinkTitle(value) {
  const address=webAddress(value), id=youtubeVideoId(address);
  if(id)return youtubeTitle(id);
  const url=previewAddress(address);
  if(!url)return null;
  try{
    const response=await fetch("/title-preview",{method:"POST",credentials:"omit",referrerPolicy:"no-referrer",headers:{"Content-Type":"application/json"},body:JSON.stringify({url}),signal:AbortSignal.timeout(5500)});
    if(!response.ok)return null;
    const {title}=await response.json();
    return typeof title==="string"?title.replace(/\s+/g," ").trim().slice(0,180)||null:null;
  }catch{return null;}
}
