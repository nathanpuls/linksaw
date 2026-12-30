import {prefixOf, sectionTag, linePair, webAddress, pageAnchors} from "./format.mjs";

// A logical line ends at a newline, regardless of visual wrapping.
// A paragraph is a contiguous block of nonblank logical lines.
export function paragraphAt(doc,pos){
  const line=doc.lineAt(pos);
  let first=line.number,last=line.number;
  if(line.text.trim()){
    while(first>1 && doc.line(first-1).text.trim())first--;
    while(last<doc.lines && doc.line(last+1).text.trim())last++;
  }
  return {from:doc.line(first).from,to:doc.line(last).to,first,last};
}
export function removeLineRange(doc,from,to){
  if(to<doc.length)return {from,to:to+1};
  if(from>0)return {from:from-1,to};
  return {from,to};
}
export function headingChange(line,level){
  const {heading}=prefixOf(line.text);
  const marker=level===1?"!":level===2?"!!":"";
  if(heading){
    const existing=heading.style==="heading"?1:2;
    return {from:line.from+heading.start,to:line.from+heading.end,insert:existing===level?"":marker};
  }
  const start=line.from+/^[ \t]*/.exec(line.text)[0].length;
  return {from:start,to:start,insert:marker};
}


// The single # action creates or removes a section without rewriting its text.
export function sectionChange(line){
  const {offset,heading}=prefixOf(line.text);
  const tag=sectionTag(line.text);
  if(tag){
    // Also remove a legacy heading prefix when toggling an old section off.
    if(heading)return {from:line.from+heading.start,to:line.from+tag.start+1,insert:line.text.slice(heading.end,tag.start)};
    return {from:line.from+tag.start,to:line.from+tag.start+1,insert:""};
  }
  const body=line.text.slice(offset);
  if(!/^[a-z0-9]/i.test(body)||linePair(line.text)||webAddress(body))return null;
  if(heading)return {from:line.from+heading.start,to:line.from+offset,insert:line.text.slice(heading.end,offset)+"#"};
  return {from:line.from+offset,to:line.from+offset,insert:"#"};
}

// Toggle the task marker without changing the underlying line content.
export function taskChange(line){
  const {task}=prefixOf(line.text);
  if(task){
    const end=task.end+(/[ \t]/.test(line.text[task.end]??"")?1:0);
    return {from:line.from+task.start,to:line.from+end,insert:""};
  }
  const start=line.from+/^[ \t]*/.exec(line.text)[0].length;
  return {from:start,to:start,insert:"-"};
}

// Reorder a complete section as it appears in the sidebar. Preserve the
// preamble, each section's exact text, and the document's final newline.
export function reorderSection(text,name,target,after=false){
  const anchors=pageAnchors(text);
  const source=anchors.find(a=>a.name===name),destination=anchors.find(a=>a.name===target);
  if(!source||!destination||source.from===destination.from)return null;
  const offsets=[...new Set(anchors.map(a=>a.from))];
  const a=offsets.indexOf(source.from);
  const finalNewline=text.endsWith("\n")?"\n":"";
  const end=text.length-finalNewline.length;
  const blocks=offsets.map((from,i)=>({from,text:text.slice(from,i+1<offsets.length?offsets[i+1]-1:end)}));
  const [moved]=blocks.splice(a,1);
  const index=blocks.findIndex(x=>x.from===destination.from)+(after?1:0);
  if(index===a)return null;
  blocks.splice(index,0,moved);
  // The last section often has no trailing blank line. When moving it above
  // another heading, preserve a visual gap without multiplying existing gaps.
  if(index<blocks.length-1&&!moved.text.endsWith("\n"))moved.text+="\n";
  const prefix=text.slice(0,offsets[0]);
  const result=prefix+blocks.map(x=>x.text).join("\n")+finalNewline;
  if(result===text)return null;
  const anchor=prefix.length+blocks.slice(0,index).reduce((n,x)=>n+x.text.length+1,0);
  return {text:result,anchor};
}

function endOfSection(doc,line){
  let end=line.number;
  while(end<doc.lines&&!sectionTag(doc.line(end+1).text))end++;
  return end;
}

// Deleting a heading removes the entire section, including its separator,
// but never the next heading. Other rows keep ordinary line deletion.
export function deleteLineRange(doc,line){
  const end=sectionTag(line.text)?doc.line(endOfSection(doc,line)):line;
  return removeLineRange(doc,line.from,end.to);
}

// Clear body text only, keeping the heading and an empty line for writing.
export function clearSectionRange(doc,line){
  if(!sectionTag(line.text))return null;
  const end=endOfSection(doc,line);
  if(end===line.number||!doc.sliceString(line.to,doc.line(end).to).trim())return null;
  return {from:line.to,to:doc.line(end).to,insert:"\n"};
}

// Copy a whole section from its heading; ordinary rows still copy only their
// own source. Do not include the next heading or trailing separator lines.
export function copyLineText(doc,line){
  const section=sectionTag(line.text);
  if(!section)return line.text;
  let end=endOfSection(doc,line);
  while(end>line.number&&!doc.line(end).text.trim())end--;
  const title=section.name;
  return title+doc.sliceString(line.to,doc.line(end).to);
}
