// Defaults; users can override these in Edit shortcuts. A $ is replaced by
// an encoded query. No request occurs until the user activates the command.
export const SEARCHES = Object.freeze({
  Google: "https://www.google.com/search?q=$",
  Amazon: "https://www.amazon.com/s?k=$",
  YouTube: "https://www.youtube.com/results?search_query=$",
  Maps: "https://www.google.com/maps/search/?api=1&query=$",
});
export const SEARCH_KEY="linksaw.searches.v1";
export function defaultShortcuts() { return Object.entries(SEARCHES).map(([name,template])=>({name,template})); }
export function validateShortcuts(rows) {
  if(!Array.isArray(rows))throw Error("Invalid shortcuts.");
  const names=new Set();
  return rows.map(row=>{
    const name=String(row?.name??"").trim().replace(/^@/,"");
    const template=String(row?.template??"").trim();
    if(!/^[a-z][a-z0-9_-]{0,39}$/i.test(name))throw Error("Use a name like Maps, without spaces.");
    if(names.has(name.toLowerCase()))throw Error("Each shortcut needs a unique name: @"+name+".");
    names.add(name.toLowerCase());
    if(!template.includes("$") || /[\s<>"]/u.test(template))throw Error("@"+name+" needs a web URL with a $ for the search.");
    try {
      const url=new URL(template.replaceAll("$","linksaw-query"));
      if(!["https:","http:"].includes(url.protocol)||url.username||url.password||url.hostname.includes("linksaw-query"))throw Error();
    } catch {throw Error("@"+name+" needs a valid http or https URL with $ in the path or query.");}
    return {name,template};
  });
}
let shortcuts=defaultShortcuts();
export function reloadShortcuts() {
  try {
    const saved=typeof window!=="undefined"?window.localStorage.getItem(SEARCH_KEY):null;
    shortcuts=saved===null||saved===undefined?defaultShortcuts():validateShortcuts(JSON.parse(saved));
  } catch { shortcuts=defaultShortcuts(); }
}
reloadShortcuts();
export function getShortcuts(){return shortcuts.map(row=>({...row}));}
export function saveShortcuts(rows) {
  const next=validateShortcuts(rows);
  window.localStorage.setItem(SEARCH_KEY,JSON.stringify(next));
  shortcuts=next;
}
function shortcutHomepage(row) {
  const known={
    "https://www.google.com/search?q=$":"https://www.google.com/",
    "https://www.amazon.com/s?k=$":"https://www.amazon.com/",
    "https://www.youtube.com/results?search_query=$":"https://www.youtube.com/",
    "https://www.google.com/maps/search/?api=1&query=$":"https://www.google.com/maps/",
  };
  if(known[row.template])return known[row.template];
  const url=new URL(row.template);
  for(const [key,value] of Array.from(url.searchParams.entries())) if(key.includes("$")||value.includes("$"))url.searchParams.delete(key);
  if(url.hash.includes("$"))url.hash="";
  const marker=url.pathname.indexOf("$");
  if(marker>=0)url.pathname=url.pathname.slice(0,marker);
  url.pathname=url.pathname.replace(/\/(search|results|s)\/?$/i,"/");
  return url.href;
}
export function searchAddress(name, query="") {
  const row=shortcuts.find(row=>row.name.toLowerCase()===name.toLowerCase());
  if(!row)return null;
  return query.trim()?row.template.replaceAll("$",encodeURIComponent(query.trim())):shortcutHomepage(row);
}
export function legacyGoogle(query) {
  return query.trim()?SEARCHES.Google.replace("$",encodeURIComponent(query.trim())):null;
}
