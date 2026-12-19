import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parse} from "yaml";
import {inspectActivation} from "../scripts/activation-preflight.mjs";

test("offline preparation never approves a live rollout or an unexpected scope",()=>{
  const manifest=parse(readFileSync("manifest.yml","utf8"));
  const result=inspectActivation(manifest);
  assert.equal(result.liveReady,false);
  assert.deepEqual(result.failures,[]);
  assert.equal(result.writesDisabled,true);
  assert.equal(result.guardianDisabled,true);
  manifest.permissions.scopes["write:jira-work"]={};
  assert.ok(inspectActivation(manifest).failures.includes("READ_ONLY_SCOPE_REQUIRED"));
});
