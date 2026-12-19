import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { stage } from "../scripts/forge-package.mjs";
import { stage as stageJira } from "../scripts/forge-stage.mjs";

test("judging packages only allow the two providers and the pinned Forge hub origin",async()=>{
  const origin="https://budget.hello.atlassian-dev.net";
  const dir=stage(false,false,false,origin);
  const manifest=parse(readFileSync(join(dir,"manifest.yml"),"utf8"));
  assert.deepEqual(manifest.permissions.external.fetch.backend.map(x=>x.address),
    ["https://api.anthropic.com","https://api.openai.com",origin]);
  assert.equal(manifest.permissions.scopes["write:jira-work"],undefined);
  assert.throws(()=>stage(false,false,true,"bootstrap"),/INVALID_JUDGE_ORIGIN/);
  const combined=stage(false,false,true,origin);
  const live=parse(readFileSync(join(combined,"manifest.yml"),"utf8"));
  assert.deepEqual(live.permissions.scopes["write:jira-work"],{});
  assert.deepEqual(live.modules.webtrigger,manifest.modules.webtrigger);
  assert.deepEqual(live.permissions.external,manifest.permissions.external);
  assert.equal(live.modules["jira:entityProperty"][0].propertyKey,"docket.dispatch");
  const mode=async root=>(await import(pathToFileURL(join(root,"src/forge/write-build.js")).href)).writeEnvironment;
  assert.equal(await mode(dir),"disabled");
  assert.equal(await mode(combined),"PRODUCTION");
  assert.equal(await mode(stage(false,false,true)),"DEVELOPMENT");
  assert.throws(()=>stage(false,false,origin),/INVALID/);
  assert.equal(manifest.modules.webtrigger[0].function,"judge-budget");
  assert.ok(existsSync(join(dir,"src/judge.js")));
  const {validate}=await import("@forge/manifest");
  const previous=process.cwd();
  try {
    for(const root of [dir,combined]){
      process.chdir(root);
      assert.equal((await validate()).success,true);
    }
  } finally {process.chdir(previous);}
  assert.throws(()=>stage(false,false,false,"https://other.example.com"));
  assert.throws(()=>stage(true,false,false,origin));
});

test("Forge receives compiled handlers with resolvable NodeNext imports and the built UI", () => {
  const dir = stage();
  const manifest = parse(readFileSync(dir + "/manifest.yml", "utf8"));
  for (const fn of manifest.modules.function) {
    assert.ok(existsSync(dir + "/src/" + fn.handler.split(".")[0] + ".js"), fn.handler);
  }
  assert.ok(existsSync(dir + "/src/forge/studio-live.js"));
  assert.ok(existsSync(dir + "/ui/dist/index.html"));
  assert.ok(!existsSync(dir + "/src/index.ts"));
});

test("OpenAI egress requires explicit trial packaging",()=>{
  const permissions = trial => parse(readFileSync(stage(trial)+"/manifest.yml","utf8")).permissions;
  assert.deepEqual(permissions(false).external,{fetch:{backend:[{address:"https://api.anthropic.com"}]}});
  assert.equal(permissions(true).scopes["read:jira-work"].allowImpersonation,true);
  assert.deepEqual(permissions(true).external,{fetch:{backend:[{address:"https://api.openai.com"}]}});
});

test("only explicitly linked packages declare optional Confluence and interactive page reads",()=>{
  for(const enabled of [false,true]){
    const root=stage(false,enabled);
    const config=parse(readFileSync(root+"/manifest.yml","utf8"));
    assert.deepEqual(config.app.compatibility,enabled?{jira:{required:true},confluence:{required:false}}:undefined);
    assert.deepEqual(config.permissions.scopes["read:page:confluence"],enabled?{}:undefined);
    assert.equal(readFileSync(root+"/ui/dist/index.html","utf8").includes("data-confluence"),enabled);
  }
});

test("Jira-only bundles exclude the Confluence API call and fail closed on stored page references", async()=>{
  for(const [root,enabled] of [[stageJira(),false],[stage(),false],[stage(true),false],[stage(true,true),true]]){
    const dir=join(root,"src","forge");
    const readers=readdirSync(dir,{recursive:true}).filter(file=>
      file.endsWith(".js") && readFileSync(join(dir,file),"utf8").includes("requestConfluence"));
    assert.deepEqual(readers,enabled?["confluence-page.js"]:[]);
    if(!enabled){
      const reader=await import(pathToFileURL(join(dir,"confluence-page.js")).href);
      assert.equal(await reader.readConfluencePage({},"123"),null);
    }
  }
});

test("only the confirmed write package declares an interactive Jira scope and dispatch index",()=>{
  const manifest=parse(readFileSync(stage(false,false,true)+"/manifest.yml","utf8"));
  assert.deepEqual(manifest.permissions.scopes["write:jira-work"],{});
  assert.equal(manifest.modules["jira:entityProperty"][0].propertyKey,"docket.dispatch");
  assert.equal(manifest.modules["jira:entityProperty"][0].values[0].path,"dispatchId");
});
