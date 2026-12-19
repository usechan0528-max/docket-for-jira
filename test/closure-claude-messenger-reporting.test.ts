import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { ChatStore, type RoomGrant } from "../src/forge/chat";
import { RevisionStore } from "../src/forge/storage";
import { MessengerWorkflow } from "../src/forge/messenger-workflow";
import { StudioReportingStore } from "../src/forge/studio-reporting";
import { defaultReportingSettings, type ReportingSettings } from "../src/domain/reports";

// Synthetic room and accounts only. No model, Jira or message leaves the test.
const actor = { installationId: "site", accountId: "me" };
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

async function setup(text: string, opts: { dm?: boolean; leader?: string; readers?: (id: string) => boolean; settings?: Partial<ReportingSettings> } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)");
  const store = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const readers = opts.readers ?? (() => true);
  const grant: RoomGrant = {
    scope: { installationId: "site", area: "personal", ownerId: "me" },
    scopeKey: "session", title: "Review", canPin: false, canSend: true,
    allowedCommands: ["/report"], references: [], current: () => true, canRead: (id: string) => readers(id),
    room: { id: "room", installationId: "site", teamId: "deployment", kind: opts.dm ? "dm" : "team", leaderId: opts.leader,
      groups: {}, members: [{ id: "me", kind: "human", name: "User" }, { id: "pm", name: "pm", kind: "agent" as const }] }
  } as RoomGrant;
  const provider = async () => grant;
  if (opts.settings) {
    const reporting = new StudioReportingStore(store, () => 10);
    await reporting.save({ scopeType: "personal", ownerAccountId: "me", installationId: "site" }, 0,
      { ...defaultReportingSettings(), ...opts.settings });
  }
  const chat = new ChatStore(store, provider);
  await chat.apply(actor, { roomId: "room", scopeKey: "session", requestId: "one",
    action: { type: "send", message: { text, refs: [{ kind: "issue", id: "i" }] } } });
  const messageId = (await chat.getRoom(actor, "room"))!.messages[0]!.id;
  const workflow = new MessengerWorkflow(store, provider, () => 10, {
    publish: async () => undefined, current: () => true, budgetAvailable: () => true,
    reports: { allowDraft: true, offsetMinutes: 0 }, authority: async () => null
  });
  const input = { roomId: "room", scopeKey: "session", messageId };
  const targets = async () => {
    const taskId = hash(["site", "me", "deployment", "room", messageId]);
    const record = await store.read<any>(grant.scope, "collaboration:" + hash(["deployment", taskId]));
    return { status: record?.value.workflow.status, targets: (record?.value.intents ?? []).map((i: any) => i.plan.target) };
  };
  return { workflow, input, targets, grant };
}

const route = (Critical: string) => ({ severity: { ...defaultReportingSettings().severity,
  Critical: { destination: Critical as never, timing: "immediate" as const } } });

test("saved settings route a report to the team channel when every person in it may read the evidence", async () => {
  const { workflow, input, targets } = await setup("/report Critical Release blocked", { settings: route("team_channel") });
  await workflow.apply(actor, input);
  expect(await targets()).toEqual({ status: "draft", targets: ["room"] });
});

test("a direct-message room has no team channel, so the report falls back to the owner", async () => {
  const { workflow, input, targets } = await setup("/report Critical Release blocked", { dm: true, settings: route("team_channel") });
  await workflow.apply(actor, input);
  expect(await targets()).toEqual({ status: "draft", targets: ["me"] });
});

test("a missing leader with an activity-only fallback reaches nobody, never a default recipient", async () => {
  const { workflow, input, targets } = await setup("/report Critical Release blocked",
    { settings: { ...route("leader"), leaderFallback: "activity_only" } });
  await workflow.apply(actor, input);
  expect(await targets()).toEqual({ status: "unroutable", targets: [] });
});

test("the saved activity-only route records the report and drafts nothing", async () => {
  const { workflow, input, targets } = await setup("/report Critical Release blocked", { settings: route("activity_only") });
  await workflow.apply(actor, input);
  expect(await targets()).toEqual({ status: "logged", targets: [] });
});
