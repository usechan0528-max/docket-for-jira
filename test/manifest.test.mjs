import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parse} from "yaml";

test("all four Docket entry points use the same Custom UI and server-bound read-only resolvers", () => {
  const manifest = parse(readFileSync("manifest.yml","utf8"));
  for (const [kind, suffix] of Object.entries({globalPage:"global", projectPage:"project", projectSettingsPage:"settings", issuePanel:"issue"})) {
    const entries = manifest.modules["jira:" + kind];
    assert.equal(entries.length,1);
    assert.equal(entries[0].key,"docket-"+suffix);
    assert.equal(entries[0].resource,"shell");
    assert.equal(entries[0].resolver.function,"resolve-"+suffix);
  }
  assert.deepEqual(manifest.modules.function.filter(f => f.key.startsWith('resolve-')),["global","project","settings","issue"].map(name=>({key:"resolve-"+name,handler:"index."+name})));
  assert.deepEqual(manifest.permissions.scopes,{"read:jira-work":{allowImpersonation:true},"storage:app":{}});
  assert.equal(manifest.resources.find(r=>r.key==="shell").path,"ui/dist");
  assert.equal(manifest.modules.sql[0].engine,"mysql");
  assert.ok(manifest.modules.function.some(f=>f.handler==="database.migrate"));
  assert.deepEqual(manifest.modules.consumer.map(c=>c.queue).sort(),["docket-projects","docket-reviews","docket-runs","docket-workflows"]);
  assert.ok(manifest.modules.function.some(f=>f.handler==="consumer.consume"));
  assert.ok(manifest.modules.function.some(f=>f.handler==="workflow.consume"));
  assert.ok(manifest.modules.scheduledTrigger.some(t=>t.function==="deliver-messages" && t.interval==="fiveMinute"));
  assert.ok(manifest.modules.function.some(f=>f.key==="deliver-messages" && f.handler==="delivery.tick"));
  const html = readFileSync("ui/dist/index.html","utf8");
  assert.match(html,/src="\.\/assets\/[^"]+\.js"/);
});

test("project events and reconciliation use separate trusted handlers",()=>{
  const {modules}=parse(readFileSync("manifest.yml","utf8"));
  assert.ok(modules.function.some(f=>f.handler==="analysis.consume" && f.timeoutSeconds===120));
  // QA and PM run in one delivery: two model timeouts plus writes, kept within the 180 s stage lease.
  assert.ok(modules.function.some(f=>f.handler==="review.consume" && f.timeoutSeconds===180));
  const intake=modules.trigger.find(t=>t.function==="project-event");
  assert.ok(intake.events.includes("avi:jira:updated:issue"));
  assert.ok(modules.scheduledTrigger.some(t=>t.function==="project-sync"));
  assert.ok(modules.function.some(f=>f.handler==="analysis.reconcile"));
});

test("Only the backend may reach Anthropic and Forge billing is disabled",()=>{
  const {modules,permissions}=parse(readFileSync("manifest.yml","utf8"));
  assert.equal(modules.llm,undefined);
  assert.deepEqual(permissions.external,{fetch:{backend:[{address:"https://api.anthropic.com"}]}});
});

test("issue sidebar uses the same issue-bound handler when the toolbar panel is hidden", () => {
  const {modules} = parse(readFileSync("manifest.yml","utf8"));
  const [panel] = modules["jira:issuePanel"];
  const [sidebar] = modules["jira:issueContext"] ?? [];
  assert.ok(sidebar);
  assert.notEqual(sidebar.key, panel.key);
  assert.equal(sidebar.resource, panel.resource);
  assert.deepEqual(sidebar.resolver, panel.resolver);
  assert.equal(sidebar.label, panel.title);
});

test("OpenAI deployments do not grant a secondary LLM provider",()=>{
  const {modules}=parse(readFileSync("manifest.yml","utf8"));
  assert.equal(modules.llm,undefined);
});

test("installation and upgrade initialize the SQL schema without waiting for the hourly repair",()=>{
  const {modules}=parse(readFileSync("manifest.yml","utf8"));
  const migration=modules.trigger.find(t=>t.function==="migrate-storage");
  assert.deepEqual(migration?.events,["avi:forge:installed:app","avi:forge:upgraded:app"]);
  assert.ok(modules.scheduledTrigger.some(t=>t.function==="migrate-storage"));
});
