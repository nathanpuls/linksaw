import {buildSync} from "esbuild";
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";

const root = resolve(import.meta.dirname, "..");
export function homepage() {
  const template = readFileSync(resolve(root, "web/index.html"), "utf8");
  const bundle = buildSync({
    absWorkingDir: root, entryPoints: ["notebook/main.mjs"], bundle:true,
    target:"es2022", minify:true, write:false, metafile:true,
  });
  const packages = new Set(Object.keys(bundle.metafile.inputs)
    .map(file => file.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean));
  const licenses = Array.from(packages, pkg =>
    pkg + "\n" + readFileSync(resolve(root,"node_modules",pkg,"LICENSE"),"utf8"));
  return template.replace('<script type="module" src="../notebook/main.mjs"></script>',
    () => "<script>\n/*\n"+licenses.join("\n")+"*/\n"+bundle.outputFiles[0].text+"</script>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mkdirSync(resolve(root,"production-web"), {recursive:true});
  writeFileSync(resolve(root,"production-web/index.html"), homepage());
}
