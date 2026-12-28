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
  if (/^(?:[\s/#]|- )|[:/?&<>]/.test(label) || webAddress(label)) return null;
  const value = text.slice(i+1);
  return {label, value, href:webAddress(value)};
}

export function formatLine(text, from, mark) {
  const search = /^(\s*)\/(?!\/)(.*)$/.exec(text);
  if (search && search[2].trim()) {
    const url = new URL("https://www.google.com/search");
    url.searchParams.set("q", search[2].trim());
    mark("link search", from + search[1].length, from+text.length, url.href);
    return;
  }
  const heading = /^(#{1,2})[ \t]/.exec(text);
  const task = /^- \[([ xX])\](?=\s|$)/.exec(text);
  let prefix = 0;
  if (heading) {
    mark(heading[1].length===1 ? "heading" : "subheading",from,from);
    prefix = heading[0].length;
    mark("syntax", from, from+prefix);
  } else if (task) {
    prefix = 5;
    mark(task[1] === " " ? "todo" : "done",from,from);
    mark("task",from,from+5,"toggle");
    if (text.length > 5) mark("item",from+5,from+text.length);
  } else if (text.startsWith("- ")) {
    mark("bullet",from,from+1);
    prefix = 1;
  }

  function links(chunk, offset) {
    for (const m of chunk.matchAll(LINK)) {
      const page = m[0].startsWith("#");
      const label = page ? m[0] : trimUrl(m[0]);
      const dest = page ? label : webAddress(label);
      if (dest) mark(page ? "link page" : "link",offset+m.index,offset+m.index+label.length,dest);
    }
  }
  let last = prefix;
  for (const m of text.matchAll(/(?<!\*)(\*\*?)(?![\s*])([^*\n]*?[^\s*])\1(?!\*)/g)) {
    links(text.slice(last,m.index),from+last);
    const start = from+m.index, inner = start+m[1].length, end = inner+m[2].length;
    mark("syntax",start,inner);
    mark(m[1].length===2 ? "strong" : "em",inner,end);
    links(m[2],inner);
    mark("syntax",end,end+m[1].length);
    last = m.index+m[0].length;
  }
  links(text.slice(last),from+last);
}
