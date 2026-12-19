import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parse} from "yaml";
import {inspectActivation} from "../scripts/activation-preflight.mjs";

const baseline=()=>parse(readFileSync("manifest.yml","utf8"));
test("reject a duplicate delivery route and an unexpected web trigger",()=>{
  const manifest=baseline();
  manifest.modules.scheduledTrigger.push({key:"other",function:"deliver-messages",interval:"hour"});
  manifest.modules.webtrigger=[{key:"unexpected",function:"resolve-global"}];
  const {failures}=inspectActivation(manifest);
  assert.ok(failures.includes("DELIVERY_TRIGGER_AMBIGUOUS"));
  assert.ok(failures.includes("UNEXPECTED_WEB_TRIGGER"));
});
test("the shell must resolve to the local reviewed UI build exactly once",()=>{
  const manifest=baseline();
  manifest.resources[0].path="ui/other";
  assert.ok(inspectActivation(manifest).failures.includes("INVALID_SHELL_BUILD"));
});
test("removing an action from the policy catalogue cannot hide a missing boundary",()=>{
  const result=inspectActivation(baseline());
  assert.deepEqual(result.blockedActions.sort(),["change_assignee","change_due","change_label","change_permission",
    "change_priority","convert_private_task","create_issue","delete_issue","post_comment","transition"]);
  assert.equal(result.liveReady,false);
});
