import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import {parse,stringify} from "yaml";
import { resolve } from "node:path";
import { stage as stageJira } from "./forge-stage.mjs";

export function stage(openAITrial=false,confluence=false,confirmedWrites=false,judgeOrigin="") {
  if(typeof confirmedWrites!=="boolean")throw Error("INVALID_CONFIRMED_WRITES");
  if(judgeOrigin && ((confirmedWrites && judgeOrigin==="bootstrap") || openAITrial || confluence || (judgeOrigin!=="bootstrap" &&
    !/^https:\/\/[a-z0-9-]+\.hello\.atlassian-dev\.net$/.test(judgeOrigin))))throw Error("INVALID_JUDGE_ORIGIN");
  const dir = stageJira();
  if (openAITrial || confluence || confirmedWrites || judgeOrigin) {
    const path = resolve(dir,"manifest.yml");
    const manifest = parse(readFileSync(path,"utf8"));
    if (confirmedWrites) {
      const environment=judgeOrigin?"PRODUCTION":"DEVELOPMENT";
      writeFileSync(resolve(dir,"src","forge","write-build.js"),`exports.writeEnvironment = "${environment}";\n`);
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
    if (openAITrial || judgeOrigin) {
      copyFileSync(resolve("dist","forge","trial-send.js"),resolve(dir,"src","forge","trial-send.js"));
    }
    if (judgeOrigin) {
      manifest.modules.webtrigger=[{key:"judge-reserve",function:"judge-budget",urlFormat:"v1",response:{type:"dynamic"}}];
      manifest.modules.function.push({key:"judge-budget",handler:"judge.budget"});
      manifest.permissions.external.fetch.backend.push({address:"https://api.openai.com"});
      if(judgeOrigin!=="bootstrap")manifest.permissions.external.fetch.backend.push({address:judgeOrigin});
    } else if(openAITrial) {
      manifest.permissions.external = {fetch:{backend:[{address:"https://api.openai.com"}]}};
    }
    writeFileSync(path,stringify(manifest));
  }
  return dir;
}

if (import.meta.main) console.log(stage(process.argv.includes("--openai-trial"),process.argv.includes("--confluence"),
  process.argv.includes("--confirmed-writes"),process.argv.includes("--judging") ? process.env.DOCKET_JUDGE_ORIGIN || "bootstrap" : ""));
