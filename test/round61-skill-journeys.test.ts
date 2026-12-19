import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { RevisionStore } from "../src/forge/storage";
import { liveOperation } from "../src/forge/studio-live";
import { TrackCPersistentHost, type TrackCHostPorts } from "../src/forge/track-c-host";

// Synthetic accounts, projects and tasks only. No Jira or model is called.
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-19T09:00:00Z");

function world(options: { browse?: (account: string, project: string) => boolean; ports?: (account: string) => TrackCHostPorts } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as { version: number; body: string } | undefined,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  let now = NOW;
  const user = (accountId: string) => {
    const scope = { scopeType: "personal" as const, ownerAccountId: accountId, installationId: "inst" };
    const actor = { accountId, installationId: "inst" };
    const host = () => new TrackCPersistentHost(revisions, { nowMs: () => now, ports: options.ports?.(accountId) });
    const call = (name: string, fields: Record<string, unknown> = {}): Promise<any> =>
      liveOperation(host(), scope, actor, name, fields, async project => options.browse?.(accountId, project) ?? true);
    return { call, scope, host };
  };
  return { user, advance: (ms: number) => { now += ms; }, raw: () => JSON.stringify(db.prepare("SELECT body FROM docket_state").all()) };
}

const draft = (name: string, output = "{{project}} · {{period}} · {{priority}} · {{format}}") => ({
  name, kind: "Workflow", origin: "manual", steps: [
    { id: "s1", type: "Retrieve", label: "Collect permitted Jira evidence" },
    { id: "s2", type: "Analyze", label: "Review " + name },
    { id: "s3", type: "Output", label: output }
  ]
});

async function published(call: (name: string, fields?: Record<string, unknown>) => Promise<any>, name = "Weekly Release Check") {
  const created = await call("skills.create", draft(name));
  return call("skills.publish", { skillId: created.skillId, expectedVersion: created.version });
}

test("a skill is edited as a new draft version, republished, and deleted with its mounts and shares", async () => {
  const { user } = world();
  const mina = user("mina");
  const v1 = await published(mina.call);
  expect(v1).toMatchObject({ version: 1, status: "Active", publishedVersion: 1 });

  await expect(mina.call("skills.update", { skillId: v1.skillId, expectedVersion: 9, draft: draft("Renamed") })).rejects.toThrow();
  const v2 = await mina.call("skills.update", { skillId: v1.skillId, expectedVersion: 1, draft: draft("Weekly Release Check v2", "{{project}} · {{format}}") });
  expect(v2).toMatchObject({ version: 2, status: "Draft", publishedVersion: 1, name: "Weekly Release Check v2" });
  expect(v2.inputs.map((i: { name: string }) => i.name)).toEqual(["project", "format"]);
  // The published version keeps running while the next version is an unpublished draft.
  expect(await mina.call("skills.preview", { skillId: v1.skillId, inputs: { project: "PAY", period: "W51", priority: "P1", format: "Table" } }))
    .toMatchObject({ status: "completed" });
  const live2 = await mina.call("skills.publish", { skillId: v1.skillId, expectedVersion: 2 });
  expect(live2).toMatchObject({ version: 2, status: "Active", publishedVersion: 2 });

  await mina.host().saveDefinition(mina.scope, { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
  await mina.call("skills.mount", { skillRef: v1.skillId, agentIds: ["agent-1"] });
  await mina.call("skills.share", { skillId: v1.skillId, visibility: "specific_users", accountIds: ["jin"], permissions: ["use"] });
  expect((await user("jin").call("skills.shared")).items).toHaveLength(1);

  await expect(mina.call("skills.delete", { skillId: v1.skillId, expectedVersion: 1 })).rejects.toThrow();
  await mina.call("skills.delete", { skillId: v1.skillId, expectedVersion: 2 });
  expect(await mina.call("skills.list")).toEqual([]);
  expect((await mina.call("skills.agents")).agents[0].mounted).toEqual([]);
  expect((await user("jin").call("skills.shared")).items).toEqual([]);
});

test("one skill is equipped on several agents and the 20-skill limit counts base and deployment additions", async () => {
  const { user } = world();
  const mina = user("mina");
  const host = mina.host();
  await host.saveDefinition(mina.scope, { kind: "agent", name: "Release PM", roleOrTemplateId: "PM" });
  await host.saveDefinition(mina.scope, { kind: "agent", name: "QA Lead", roleOrTemplateId: "QA Engineer" });
  const skill = await published(mina.call);
  const before = (await mina.call("skills.agents")).agents;
  expect(before.map((a: { agentId: string }) => a.agentId)).toEqual(["agent-1", "agent-2"]);
  expect(before[0].limit).toBe(20);

  const after = (await mina.call("skills.mount", { skillRef: skill.skillId, agentIds: ["agent-1", "agent-2"] })).agents;
  expect(after.every((a: { mounted: string[] }) => a.mounted.includes(skill.skillId))).toBe(true);
  // Unchecking an agent removes the skill from that agent only.
  const one = (await mina.call("skills.mount", { skillRef: skill.skillId, agentIds: ["agent-2"] })).agents;
  expect(one.map((a: { mounted: string[] }) => a.mounted.includes(skill.skillId))).toEqual([false, true]);

  await expect(mina.call("skills.mount", { skillRef: skill.skillId, agentIds: ["agent-404"] })).rejects.toThrow();
  const unpublished = await mina.call("skills.create", draft("Draft only"));
  await expect(mina.call("skills.mount", { skillRef: unpublished.skillId, agentIds: ["agent-1"] })).rejects.toThrow();

  // Fill agent-1 to the limit: base skills from its role count, and so does every mounted skill.
  const base = before[0].effectiveCount as number;
  const ids: string[] = [];
  for (let i = 0; i < 20 - base; i++) ids.push((await published(mina.call, "Extra " + i)).skillId);
  for (const id of ids) await mina.call("skills.mount", { skillRef: id, agentIds: ["agent-1"] });
  expect((await mina.call("skills.agents")).agents[0].effectiveCount).toBe(20);
  const snapshot = JSON.stringify((await mina.call("skills.agents")).agents);
  await expect(mina.call("skills.mount", { skillRef: skill.skillId, agentIds: ["agent-1", "agent-2"] })).rejects.toThrow();
  // A refused request changes nothing, including agents that still had room.
  expect(JSON.stringify((await mina.call("skills.agents")).agents)).toBe(snapshot);
});

test("deployment additions count toward the limit of the deployed agent", async () => {
  const { user } = world();
  const mina = user("mina");
  const store = mina.host().skills;
  const extras = Array.from({ length: 19 }, (_, i) => "deploy-extra-" + i);
  const skill = await published(mina.call);
  const second = await published(mina.call, "Second");
  const agents = [{ agentId: "a", name: "A", baseSkills: [], deploymentExtras: extras }];
  expect((await store.setSkillMounts(mina.scope, skill.skillId, ["a"], agents))[0]).toMatchObject({ effectiveCount: 20 });
  await expect(store.setSkillMounts(mina.scope, second.skillId, ["a"], agents)).rejects.toThrow("SKILL_MOUNT_LIMIT_EXCEEDED");
});

test("sharing with selected members offers a version subscription or an independent clone and grants nothing else", async () => {
  const { user, raw } = world();
  const mina = user("mina");
  const jin = user("jin");
  const kai = user("kai");
  const draftOnly = await mina.call("skills.create", draft("Unpublished"));
  await expect(mina.call("skills.share", { skillId: draftOnly.skillId, visibility: "specific_users", accountIds: ["jin"], permissions: ["use"] }))
    .rejects.toThrow();
  const skill = await published(mina.call);
  // Two owners may both share a skill with the same local ID.
  await jin.call("skills.create", draft("Jin draft"));
  const jinsOwn = await published(jin.call, "Jin skill");
  expect(jinsOwn.skillId).toBe(skill.skillId);
  await jin.call("skills.share", { skillId: jinsOwn.skillId, visibility: "specific_users", accountIds: ["kai"], permissions: ["use"] });
  await mina.call("skills.share", { skillId: skill.skillId, visibility: "specific_users", accountIds: ["jin"], permissions: ["use", "clone"] });

  expect((await kai.call("skills.shared")).items.map((i: { name: string }) => i.name)).toEqual(["Jin skill"]);
  const offered = (await jin.call("skills.shared")).items;
  expect(offered).toHaveLength(1);
  expect(offered[0]).toMatchObject({ name: "Weekly Release Check", latestVersion: 1, permissions: ["use", "clone"], via: "member" });
  expect(JSON.stringify(offered)).not.toContain("mina");

  const sub = await jin.call("skills.subscribe", { shareId: offered[0].shareId, version: 1 });
  const clone = await jin.call("skills.clone", { shareId: offered[0].shareId, name: "My copy" });
  expect(clone).toMatchObject({ status: "Draft", version: 1, publishedVersion: null, executionGrantsApplied: false });
  expect(clone.requiredPermissions ?? []).toEqual([]);
  // Installing never copies a share grant, an execution grant or an agent mount.
  expect((await jin.call("skills.agents")).agents).toEqual([]);
  expect(raw()).not.toContain('"executionGrantsApplied":true');

  // The owner publishes v2. The subscriber stays on v1 until they review and move the pin.
  await mina.call("skills.update", { skillId: skill.skillId, expectedVersion: 1, draft: draft("Weekly Release Check", "{{project}} v2") });
  expect((await jin.call("skills.subscriptions")).items[0]).toMatchObject({ pinnedVersion: 1, latestVersion: 1, state: "current" });
  await expect(jin.call("skills.repin", { subscriptionId: sub.subscriptionId, version: 2 })).rejects.toThrow();
  await mina.call("skills.publish", { skillId: skill.skillId, expectedVersion: 2 });
  expect((await jin.call("skills.subscriptions")).items[0]).toMatchObject({ pinnedVersion: 1, latestVersion: 2, state: "update_available" });
  expect((await jin.call("skills.repin", { subscriptionId: sub.subscriptionId, version: 2 }))).toMatchObject({ pinnedVersion: 2 });
  expect((await jin.call("skills.subscriptions")).items[0]).toMatchObject({ state: "current" });

  // Revocation stops the subscription at once. The clone is independent and remains.
  await mina.call("skills.share", { skillId: skill.skillId, visibility: "private", permissions: [] });
  expect((await jin.call("skills.shared")).items).toEqual([]);
  expect((await jin.call("skills.subscriptions")).items[0]).toMatchObject({ state: "revoked" });
  await expect(jin.call("skills.repin", { subscriptionId: sub.subscriptionId, version: 1 })).rejects.toThrow();
  expect((await jin.call("skills.list")).map((s: { name: string }) => s.name)).toContain("My copy");
  await jin.call("skills.unsubscribe", { subscriptionId: sub.subscriptionId });
  expect((await jin.call("skills.subscriptions")).items).toEqual([]);
});

test("a use-only share cannot be cloned and an unshared member sees nothing", async () => {
  const { user } = world();
  const mina = user("mina");
  const skill = await published(mina.call);
  await mina.call("skills.share", { skillId: skill.skillId, visibility: "specific_users", accountIds: ["jin"], permissions: ["use"] });
  const [offer] = (await user("jin").call("skills.shared")).items;
  await expect(user("jin").call("skills.clone", { shareId: offer.shareId, name: "Copy" })).rejects.toThrow();
  expect((await user("kai").call("skills.shared")).items).toEqual([]);
  await expect(user("kai").call("skills.subscribe", { shareId: offer.shareId, version: 1 })).rejects.toThrow();
  await expect(user("kai").call("skills.clone", { shareId: offer.shareId, name: "Copy" })).rejects.toThrow();
});

test("project sharing follows current project access for the owner and every recipient", async () => {
  let jinCanBrowse = true;
  const { user } = world({ browse: (account, project) => project === "10" && (account === "mina" || (account === "jin" && jinCanBrowse)) });
  const mina = user("mina");
  const jin = user("jin");
  const skill = await published(mina.call);
  await expect(mina.call("skills.share", { skillId: skill.skillId, visibility: "project", projectIds: ["99"], permissions: ["use"] }))
    .rejects.toThrow();
  await mina.call("skills.share", { skillId: skill.skillId, visibility: "project", projectIds: ["10"], permissions: ["use", "clone"] });

  expect((await jin.call("skills.shared")).items).toEqual([]);
  const [offer] = (await jin.call("skills.shared", { projectId: "10" })).items;
  expect(offer).toMatchObject({ via: "project", projectId: "10" });
  await expect(user("kai").call("skills.shared", { projectId: "10" })).rejects.toThrow();
  const sub = await jin.call("skills.subscribe", { shareId: offer.shareId, version: 1, projectId: "10" });
  await jin.host().saveDefinition(jin.scope, { kind: "agent", name: "Jin PM", roleOrTemplateId: "PM" });
  await jin.call("skills.mount", { skillRef: sub.subscriptionId, agentIds: ["agent-1"] });
  expect((await jin.call("skills.subscriptions")).items[0]).toMatchObject({ state: "current" });

  jinCanBrowse = false;
  expect((await jin.call("skills.subscriptions")).items[0]).toMatchObject({ state: "revoked", name: null });
  await expect(jin.call("skills.clone", { shareId: offer.shareId, name: "Late copy", projectId: "10" })).rejects.toThrow();
  const run = await jin.host().skills.runSkillGuarded(jin.scope, { rootTaskId: "r1", subscriptionId: sub.subscriptionId,
    hasProjectAccess: async () => jinCanBrowse });
  expect(run).toMatchObject({ status: "blocked", blockedCode: "SUBSCRIPTION_REVOKED", executedStepIds: [] });
});

function tasks(items: { id: string; title: string; status?: string; doneAt?: number }[]): TrackCHostPorts {
  return {
    taskSnapshot: async actor => ({
      fingerprint: "f1",
      tasks: items.map(t => ({ id: t.id, title: t.title, ownerId: actor.accountId, installationId: "inst", status: (t.status ?? "done") as never })),
      samples: items.map(t => ({ taskId: t.id, ownerAccountId: actor.accountId, createdAtMs: NOW - 40 * DAY,
        completedAtMs: (t.status ?? "done") === "done" ? t.doneAt ?? NOW - DAY : null, planned: true,
        initialDueMs: null, currentDueMs: null, aiAssisted: false, loggedIntervals: [] }))
    })
  };
}

test("a completed task becomes a parameterized draft that needs owner review", async () => {
  const { user } = world({ ports: () => tasks([
    { id: "t1", title: "PAY-142 weekly release report 2026-12-12 P1" },
    { id: "t2", title: "Open planning item", status: "todo" }
  ]) });
  const mina = user("mina");
  expect((await mina.call("skills.completed")).items).toEqual([{ taskId: "t1", title: "PAY-142 weekly release report 2026-12-12 P1" }]);
  await expect(mina.call("skills.extract", { taskId: "t2" })).rejects.toThrow();
  await expect(mina.call("skills.extract", { taskId: "missing" })).rejects.toThrow();
  const extracted = await mina.call("skills.extract", { taskId: "t1" });
  expect(extracted).toMatchObject({ status: "Draft", requiresOwnerReview: true, publishedVersion: null });
  const text = JSON.stringify(extracted);
  expect(text).not.toContain("PAY-142");
  expect(text).not.toContain("2026-12-12");
  expect(extracted.inputs.map((i: { name: string }) => i.name).sort()).toEqual(["format", "period", "priority", "project"]);
  // Without a task feed nothing is listed or extracted.
  await expect(world().user("mina").call("skills.completed")).rejects.toThrow();
});

test("a procedure repeated three times in 30 days is suggested once and saved only on approval", async () => {
  const repeated = [
    { id: "a", title: "Weekly release check 2026-12-01", doneAt: NOW - 18 * DAY },
    { id: "b", title: "Weekly release check 2026-12-08", doneAt: NOW - 11 * DAY },
    { id: "c", title: "weekly  release check 2026-12-15", doneAt: NOW - 4 * DAY },
    { id: "d", title: "Budget review 2026-10-01", doneAt: NOW - 70 * DAY },
    { id: "e", title: "Budget review 2026-11-30", doneAt: NOW - 19 * DAY },
    { id: "f", title: "Budget review 2026-12-10", doneAt: NOW - 9 * DAY }
  ];
  const { user, advance } = world({ ports: () => tasks(repeated) });
  const mina = user("mina");
  const { items } = await mina.call("skills.suggestions");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ occurrences: 3, windowDays: 30 });
  expect(items[0].title).toContain("{{period}}");
  // A suggestion alone saves nothing.
  expect(await mina.call("skills.list")).toEqual([]);

  await mina.call("skills.suggestion", { key: items[0].key, decision: "dismiss" });
  expect((await mina.call("skills.suggestions")).items).toEqual([]);
  expect(await mina.call("skills.list")).toEqual([]);
  advance(31 * DAY);
  // After the cooldown the old completions are outside the window, so nothing is suggested again.
  expect((await mina.call("skills.suggestions")).items).toEqual([]);

  const next = world({ ports: () => tasks(repeated) }).user("mina");
  const [suggestion] = (await next.call("skills.suggestions")).items;
  await expect(next.call("skills.suggestion", { key: "unknown", decision: "accept" })).rejects.toThrow();
  const saved = await next.call("skills.suggestion", { key: suggestion.key, decision: "accept" });
  expect(saved).toMatchObject({ status: "Draft", requiresOwnerReview: true, publishedVersion: null });
  expect((await next.call("skills.suggestions")).items).toEqual([]);
  expect(await next.call("skills.list")).toHaveLength(1);
});

test("skill journeys stay inside the personal workspace", async () => {
  const { user } = world();
  const mina = user("mina");
  const shared = { scopeType: "shared" as const, projectId: "10", installationId: "inst" };
  for (const name of ["skills.agents", "skills.shared", "skills.subscriptions", "skills.suggestions", "skills.completed"])
    await expect(liveOperation(mina.host(), shared, { accountId: "mina", installationId: "inst", canManageProject: true },
      name, {}, async () => true)).rejects.toThrow();
});

test("a bare skill ID that two owners share is not resolved to either of them", async () => {
  const { user } = world();
  const mina = user("mina"), kim = user("kim"), jin = user("jin");
  const a = await published(mina.call, "Mina check");
  const b = await published(kim.call, "Kim check");
  expect(a.skillId).toBe(b.skillId);
  for (const owner of [mina, kim])
    await owner.call("skills.share", { skillId: a.skillId, visibility: "specific_users", accountIds: ["jin"], permissions: ["use"] });
  const offers = (await jin.call("skills.shared", {})).items;
  expect(offers).toHaveLength(2);
  // The opaque share ID is exact. The bare ID is ambiguous and refused.
  await expect(jin.host().skills.subscribeSkill(jin.scope, a.skillId, { pinnedVersion: 1 })).rejects.toThrow();
  expect(await jin.host().skills.subscribeSkill(jin.scope, offers[0].shareId, { pinnedVersion: 1 })).toMatchObject({ shareId: offers[0].shareId });
});
