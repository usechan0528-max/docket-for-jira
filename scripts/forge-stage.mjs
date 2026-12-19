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
  for(const file of readdirSync("src",{recursive:true})){
    if(!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
    const emitted=file.slice(0,-3)+".js";
    const out=join(root,"src",emitted);
    mkdirSync(resolve(out,".."),{recursive:true});
    copyFileSync(join("dist",emitted),out);
  }
  cpSync("ui/dist",join(root,"ui/dist"),{recursive:true,filter:path=>{
    const item=lstatSync(path);
    return !item.isSymbolicLink() && (item.isDirectory() || /\.(?:js|mjs|css|html|svg|woff2?|png|jpg|webp|gif|ico)$/i.test(path));
  }});
  return root;
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  console.log(stage());
