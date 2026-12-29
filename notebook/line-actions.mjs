import {prefixOf, sectionTag, linePair, webAddress} from "./format.mjs";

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
