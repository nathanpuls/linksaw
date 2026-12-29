// Title lookups are anonymous, public-HTTPS only. Never send signed or
// account-action URLs, private hostnames, ports, credentials, or fragments.
export function previewAddress(value) {
  if(typeof value!=="string" || value.length>2000)return null;
  try {
    const u=new URL(value), host=u.hostname.toLowerCase().replace(/\.$/,"");
    if(u.protocol!=="https:" || u.username || u.password || u.port || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(host))return null;
    if(/(?:^|\.)(?:localhost|local|internal|test|invalid|example|linksaw\.com|docs\.google\.com|drive\.google\.com|mail\.google\.com|chatgpt\.com|icloud\.com)$/.test(host))return null;
    if(/(?:^|\.)(?:auth|login|signin|admin|mail|webmail|portal|intranet|secure)\./.test(host))return null;
    const path=decodeURIComponent(u.pathname);
    if(/[\x00-\x1f\\]/.test(path) || /(?:^|\/)(?:login|log-in|signin|sign-in|logout|signout|oauth|auth|account|admin|checkout|cart|password|reset|invite|verify|confirm|unsubscribe|delete|token|private|api|session)(?:\/|$)/i.test(path))return null;
    if([...u.searchParams.keys()].some(k=>/(?:token|secret|password|signature|signed|^sig$|auth|session|code|key|invite|reset|email)/i.test(k)))return null;
    // A query-based page often has no meaningful title without its query.
    // Allow ordinary tracking parameters to be discarded, not unknown data.
    const query=[...u.searchParams.keys()].filter(k=>!/^utm_|^(?:fbclid|gclid|ref|ref_|source|tag|si|th|psc|linkCode|camp|creative|creativeASIN|spm)$/i.test(k));
    if(query.length && (u.pathname==="/" || u.pathname==="/search") && !(query.length===1 && query[0]==="p" && /^\d{1,12}$/.test(u.searchParams.get("p")??"")))return null;
    // Public numeric WordPress article ID, otherwise title only the path.
    const post=u.searchParams.get("p");
    u.search="";u.hash="";
    if(post && /^\d{1,12}$/.test(post))u.searchParams.set("p",post);
    u.hostname=host;
    return u.href;
  }catch{return null;}
}
