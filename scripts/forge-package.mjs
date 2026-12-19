import { readFileSync, writeFileSync, cpSync, mkdirSync, mkdtempSync } from "node:fs";
import {parse,stringify} from "yaml";
import { resolve } from "node:path";

// Forge webpack resolves explicit NodeNext .js imports only after TypeScript emits them.
export function stage(openAITrial=false,confluence=false) {
  mkdirSync(".forge", {recursive: true});
  const dir = mkdtempSync(resolve(".forge/build-"));
  for (const file of ["manifest.yml", "package.json", "package-lock.json", "ui/dist"]) {
    cpSync(file, resolve(dir, file), {recursive:true});
  }
  cpSync("dist", resolve(dir, "src"), {recursive:true});
  if (openAITrial || confluence) {
    const path = resolve(dir,"manifest.yml");
    const manifest = parse(readFileSync(path,"utf8"));
    if (confluence) {
      manifest.app.compatibility = {jira:{required:true},confluence:{required:false}};
      manifest.permissions.scopes["read:page:confluence"] = {};
      const html = resolve(dir,"ui/dist/index.html");
      const entry = readFileSync(html,"utf8");
      if (!entry.includes("<html ")) throw Error("MISSING_UI_ENTRY");
      writeFileSync(html,entry.replace("<html ","<html data-confluence "));
    }
    if (openAITrial) manifest.permissions.external = {fetch:{backend:[{address:"https://api.openai.com"}]}};
    writeFileSync(path,stringify(manifest));
  }
  return dir;
}

if (import.meta.main) console.log(stage(process.argv.includes("--openai-trial"),process.argv.includes("--confluence")));
