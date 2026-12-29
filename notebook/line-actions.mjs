import {prefixOf} from "./format.mjs";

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
