import {cpSync,copyFileSync,mkdirSync,mkdtempSync,existsSync,lstatSync,readdirSync} from "node:fs";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";

// Forge webpack resolves explicit relative .js imports literally. Stage tsc output
// without rewriting feature imports or mixing emitted JavaScript into src/.
export function stage(){
  if(!existsSync("ui/dist/index.html")) throw Error("BUILD_REQUIRED");
  mkdirSync(".forge",{recursive:true});
  const root=mkdtempSync(resolve(".forge/build-"));
  for(const file of ["manifest.yml","package.json","package-lock.json"])
    copyFileSync(file,join(root,file));
  // Forge checks API calls even in unreachable branches. Stage a Jira-only reader by default.
  const reader=join("forge","confluence-page.js");
  const disabled=join("forge","confluence-page.disabled.js");
  for(const file of readdirSync("src",{recursive:true})){
    if(!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
    const emitted=file.slice(0,-3)+".js";
    if(emitted===disabled || emitted===join("forge","trial-send.disabled.js")) continue;
    const source=emitted===join("forge","trial-send.js") ? join("forge","trial-send.disabled.js") :
      emitted===reader ? disabled : emitted;
    const out=join(root,"src",emitted);
    mkdirSync(resolve(out,".."),{recursive:true});
    copyFileSync(join("dist",source),out);
  }
  cpSync("ui/dist",join(root,"ui/dist"),{recursive:true,filter:path=>{
    const item=lstatSync(path);
    return !item.isSymbolicLink() && (item.isDirectory() || /\.(?:js|mjs|css|html|svg|woff2?|png|jpg|webp|gif|ico)$/i.test(path));
  }});
  return root;
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  console.log(stage());
