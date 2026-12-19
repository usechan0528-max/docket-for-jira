import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { parse } from "yaml";
import { stage } from "../scripts/forge-package.mjs";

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
