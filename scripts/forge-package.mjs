import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import {parse,stringify} from "yaml";
import { resolve } from "node:path";
import { stage as stageJira } from "./forge-stage.mjs";

export function stage(openAITrial=false,confluence=false,confirmedWrites=false) {
  const dir = stageJira();
  if (openAITrial || confluence || confirmedWrites) {
    const path = resolve(dir,"manifest.yml");
    const manifest = parse(readFileSync(path,"utf8"));
    if (confirmedWrites) {
      manifest.permissions.scopes["write:jira-work"] = {};
      manifest.modules["jira:entityProperty"]=[{key:"docket-dispatch-property",entityType:"issue",
        propertyKey:"docket.dispatch",values:[{path:"dispatchId",type:"string"}]}];
    }
    if (confluence) {
      copyFileSync(resolve("dist","forge","confluence-page.js"),resolve(dir,"src","forge","confluence-page.js"));
      manifest.app.compatibility = {jira:{required:true},confluence:{required:false}};
      manifest.permissions.scopes["read:page:confluence"] = {};
      const html = resolve(dir,"ui/dist/index.html");
      const entry = readFileSync(html,"utf8");
      if (!entry.includes("<html ")) throw Error("MISSING_UI_ENTRY");
      writeFileSync(html,entry.replace("<html ","<html data-confluence "));
    }
    if (openAITrial) {
      copyFileSync(resolve("dist","forge","trial-send.js"),resolve(dir,"src","forge","trial-send.js"));
      manifest.permissions.external = {fetch:{backend:[{address:"https://api.openai.com"}]}};
    }
    writeFileSync(path,stringify(manifest));
  }
  return dir;
}

if (import.meta.main) console.log(stage(process.argv.includes("--openai-trial"),process.argv.includes("--confluence"),process.argv.includes("--confirmed-writes")));
