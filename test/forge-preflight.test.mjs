import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parse} from "yaml";
import {inspectBuild} from "../scripts/forge-preflight.mjs";
const manifest=()=>parse(readFileSync("manifest.yml","utf8"));
test("read-only preflight requires login and a real app ID before querying any site",()=>{
  const app=manifest();
  app.app.id="ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000";
  assert.deepEqual(inspectBuild(app,false),["NOT_LOGGED_IN","APP_ID_REQUIRED"]);
  app.app.id="ari:cloud:ecosystem::app/11111111-1111-4111-8111-111111111111";
  assert.deepEqual(inspectBuild(app,true),[]);
  app.permissions.scopes["write:jira-work"]={};
  app.modules["jira:issuePanel"][0].resolver.function="resolve-project";
  assert.deepEqual(inspectBuild(app,true),["READ_ONLY_SCOPE_REQUIRED","INVALID_ENTRY_POINTS"]);
});
