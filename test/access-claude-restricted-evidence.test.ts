import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vitest";
import { projectHost } from "../src/forge/hosts/project";
import { MemoryResultStore, ProjectRuntime } from "../src/forge/project";
import { projectEvidence } from "../src/forge/project-evidence";
import { createProjectRuntime, type ProjectGrant } from "../src/forge/project-runtime";
import { interpretShared, verifySharedInput } from "../src/forge/shared-evidence";
import { RevisionStore } from "../src/forge/storage";
import type { InterpretationInput } from "../src/domain/requests";

/**
 * Restricted comments in shared project evidence (P14, P19 · docs/TEAM_AGENT.md).
 * Fake Jira and fake model only. Every marker, account and link below is synthetic.
 */
const request = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({
  default: { asUser: () => ({ requestJira: request }) },
  route: (parts: TemplateStringsArray, ...args: string[]) => String.raw(parts, ...args.map(encodeURIComponent))
}));

type Reader = "admin" | "member";
type Row = Record<string, unknown>;
type Fault = { status: number } | { body: unknown } | undefined;

const INSTALL = "installation";
const scope = { installationId: INSTALL, projectId: "12" };
const at = (minute: number) => "2026-12-18T06:" + String(minute).padStart(2, "0") + ":00.000Z";

function comment(id: string, author: string, minute: number, mention: string, marker: string, extra: Row = {}): Row {
  return {
    id, author: { accountId: author }, created: at(minute), updated: at(minute),
    body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [
      { type: "mention", attrs: { id: mention } },
      { type: "text", text: " please approve release " + marker + " " },
      { type: "text", text: "notes", marks: [{ type: "link", attrs: { href: "https://" + author + ".example.test/notes" } }] }
    ] }] },
    ...extra
  };
}

const PUBLIC = comment("901", "public-author", 1, "public-mentioned", "PUBLIC-MARK-4c1e");
const ROLE = comment("902", "role-author", 2, "role-mentioned", "ROLE-MARK-9b72",
  { visibility: { type: "role", value: "Administrators", identifier: "10002" } });
const GROUP = comment("903", "group-author", 3, "group-mentioned", "GROUP-MARK-d305",
  { visibility: { type: "group", value: "release-managers", identifier: "group-uuid-0003" } });
const LATER = comment("905", "later-author", 5, "later-mentioned", "LATER-MARK-77aa");

const hiddenTokens = (...names: string[]) => names.flatMap(name => {
  const id = { role: "902", group: "903", odd: "904", later: "905" }[name]!;
  return [name.toUpperCase() + "-MARK", name + "-author", name + "-mentioned", "comment:" + id];
});
/** Tokens of the given restricted comments found anywhere in a value: text, ids, authors, mentions, links. */
function leaks(value: unknown, names = ["role", "group"]) {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  return hiddenTokens(...names).filter(token => text.includes(token))
    .concat(/Administrators|release-managers|group-uuid-0003/.test(text) ? ["visibility value"] : []);
}

function world(rows: Row[] = [PUBLIC, ROLE, GROUP]) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE docket_state (record_key TEXT PRIMARY KEY, version INTEGER, body TEXT)");
  const revisions = new RevisionStore({
    read: async (sql, args) => db.prepare(sql).get(...args) as any,
    write: async (sql, args) => Number(db.prepare(sql).run(...args).changes)
  });
  const site = {
    reader: "admin" as Reader, updated: at(10), comments: [...rows], pageSize: 100,
    lost: new Set<Reader>(), fault: undefined as undefined | ((path: string, reader: Reader, nth: number) => Fault),
    issueReads: 0
  };
  /** Jira returns a restricted comment, with its visibility, only to readers inside the restriction. */
  const visible = () => site.comments.filter(row =>
    site.reader === "admin" || (row.visibility === undefined && (row.jsdPublic === undefined || row.jsdPublic === true)));
  const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
  request.mockReset().mockImplementation(async (path: string) => {
    const single = path.includes("/issue/") && !path.includes("/comment");
    if (single) site.issueReads++;
    const fault = site.fault?.(path, site.reader, site.issueReads);
    if (fault) return "status" in fault ? { ok: false, status: fault.status, json: async () => null } : json(fault.body);
    if (site.lost.has(site.reader)) return { ok: false, status: 404, json: async () => null };
    const issue = { id: "31", key: "PAY-31", fields: {
      project: { id: "12" }, labels: [], created: at(0), updated: site.updated, description: null,
      summary: "Release train", creator: { accountId: "owner" }, status: { name: "Open", statusCategory: { key: "new" } }
    } };
    if (path.includes("/search/jql")) return json({ issues: [issue], isLast: true });
    if (!single) {
      const startAt = Number(new URL(path, "https://jira.example.test").searchParams.get("startAt"));
      const all = visible();
      return json({ startAt, total: all.length, comments: all.slice(startAt, startAt + site.pageSize) });
    }
    return json(issue);
  });

  // The model sees exactly what interpretShared sends. It asks for every "please approve" it is shown.
  const prompts: object[] = [];
  const send = vi.fn(async (body: object) => {
    prompts.push(structuredClone(body));
    const input = (body as { input: string }).input;
    const { sources } = JSON.parse(input.slice(input.indexOf("{"))) as { sources: { i: number; text: string; mentions: number[] }[] };
    const candidates = sources.flatMap(source => {
      const match = /please approve release \S+/.exec(source.text);
      return match ? [[source.i, match[0], "approval", "single", source.mentions, "Release approval"]] : [];
    });
    return { status: "completed", usage: { input_tokens: 10, output_tokens: 10 }, output: [{ type: "message",
      content: [{ type: "output_text", text: JSON.stringify({ candidates, claims: [] }) }] }] };
  });
  const inputs: InterpretationInput[] = [];
  const interpreter = { role: "QA", modelVersion: "fake", interpret: async (input: InterpretationInput) => {
    inputs.push(structuredClone(input) as InterpretationInput);
    return interpretShared(input, send);
  } };
  const budgetState = { available: true };
  const budget = {
    reserve: vi.fn((_request: { estimateUnits: number }) => budgetState.available
      ? { ok: true as const, reservationId: "reservation" } : { ok: false as const, reason: "exhausted" }),
    settle: vi.fn(), release: vi.fn()
  };
  const signals = { publish: vi.fn() };
  const service = (reader: Reader) => {
    const grant: ProjectGrant = {
      installationId: INSTALL, projectId: "12", accountId: reader, enabled: true, canRead: true, canAnalyze: true,
      current: () => true
    };
    // The grant is re-checked before every Jira call, so each read runs as this reader.
    return createProjectRuntime({
      installationId: INSTALL, projectId: "12", accountId: reader, revisions, policy: { version: "v1" },
      clock: () => at(30), interpreter, budget, signals,
      access: async () => { site.reader = reader; return grant; }
    });
  };
  const read = (reader: Reader) => { site.reader = reader; site.issueReads = 0; return projectEvidence(scope).getIssue("31"); };
  const dump = () => (db.prepare("SELECT record_key, version, body FROM docket_state ORDER BY record_key").all() as Row[])
    .map(row => row.record_key + "@" + row.version + ":" + row.body);
  const analyze = async (reader: Reader = "admin") => {
    const runtime = service(reader);
    await runtime.reconcile();
    await runtime.runPending();
    return runtime;
  };
  return { site, send, prompts, inputs, budget, budgetState, signals, service, read, dump, analyze, interpreter, revisions };
}

const view = async (w: ReturnType<typeof world>, reader: Reader) => {
  const runtime = w.service(reader);
  return { results: await runtime.results(), activity: await runtime.activity() };
};

test("privileged and ordinary readers collect identical shareable facts on one page or many", async () => {
  const w = world();
  const member = await w.read("member");
  expect(member).toMatchObject({ kind: "facts", facts: { complete: true, sourceVersion: Date.parse(at(10)) } });
  if (member.kind !== "facts") throw Error("unreachable");
  expect(member.facts.sources.map(source => source.id)).toEqual(["comment:901"]);
  expect(member.facts.sources[0]).toMatchObject({
    authorId: "public-author", mentions: ["public-mentioned"], visibility: "public",
    references: ["https://public-author.example.test/notes"]
  });
  for (const pageSize of [100, 2, 1]) {
    w.site.pageSize = pageSize;
    const admin = await w.read("admin");
    expect(admin).toEqual(member);
    expect(leaks(admin)).toEqual([]);
  }
  // The restricted rows really were served to the privileged reader.
  w.site.reader = "admin";
  w.site.pageSize = 100;
  const page = await (await request("/rest/api/3/issue/31/comment?startAt=0")).json();
  expect(leaks(page)).toEqual(["ROLE-MARK", "role-author", "role-mentioned", "GROUP-MARK", "group-author",
    "group-mentioned", "visibility value"]);
});

test("an admin-run shared analysis matches a site that never had the restricted comments", async () => {
  // world() rebinds the one Jira mock, so each site is fully exercised before the next is built.
  const run = async (rows: Row[]) => {
    const w = world(rows);
    await w.analyze("admin");
    return { w, admin: await view(w, "admin"), member: await view(w, "member"), dump: w.dump() };
  };
  const plain = await run([PUBLIC]);
  const mixed = await run([PUBLIC, ROLE, GROUP]);

  // Prompt, model input, request count and budget estimate.
  expect(mixed.w.prompts).toEqual(plain.w.prompts);
  expect(mixed.w.prompts).toHaveLength(1);
  expect(mixed.w.inputs).toEqual(plain.w.inputs);
  expect(mixed.w.budget.reserve.mock.calls).toEqual(plain.w.budget.reserve.mock.calls);
  expect(leaks(mixed.w.prompts)).toEqual([]);
  expect(leaks(mixed.w.inputs)).toEqual([]);
  for (const marker of ["ROLE-MARK-9b72", "GROUP-MARK-d305", "role-author", "group-mentioned"])
    expect(verifySharedInput(mixed.w.prompts[0]!, marker)).toEqual({ sources: 1, referencedSources: 1 });
  // The probe is sensitive: the public marker is found at the same boundary.
  expect(() => verifySharedInput(mixed.w.prompts[0]!, "PUBLIC-MARK-4c1e")).toThrow();

  // Summaries, request counts, citations, activity and derived signals.
  expect(mixed.admin).toEqual(plain.admin);
  expect(mixed.member).toEqual(mixed.admin);
  expect(mixed.admin.results).toHaveLength(1);
  expect(mixed.admin.results[0]!.requests).toHaveLength(1);
  expect(mixed.admin.results[0]!.requests[0]).toMatchObject({
    sourceId: "comment:901", state: "waiting", responderIds: ["public-mentioned"]
  });
  expect(JSON.stringify(mixed.admin.results)).toContain("PUBLIC-MARK-4c1e");
  expect(mixed.admin.activity).toHaveLength(1);
  expect(leaks(mixed.admin)).toEqual([]);
  expect(mixed.w.signals.publish.mock.calls).toEqual(plain.w.signals.publish.mock.calls);

  // Persisted records are byte-identical: nothing at rest tells the two sites apart.
  expect(mixed.dump).toEqual(plain.dump);
  expect(leaks(mixed.dump)).toEqual([]);
});

test("adding, editing and deleting restricted comments moves only the issue timestamp", async () => {
  const w = world([PUBLIC]);
  const admin = await w.analyze("admin");
  const before = { dump: w.dump(), admin: await view(w, "admin"), member: await view(w, "member") };
  expect(before.member.results[0]!.requests).toHaveLength(1);
  const steps: Array<() => void> = [
    () => w.site.comments.push(ROLE),
    () => { w.site.comments[1] = comment("902", "role-author", 2, "role-mentioned", "ROLE-MARK-edited", { visibility: ROLE.visibility }); },
    () => w.site.comments.push(GROUP),
    () => w.site.comments.splice(1, 1),
    () => w.site.comments.splice(1, 1)
  ];
  let minute = 11;
  for (const step of steps) {
    step();
    w.site.updated = at(minute++);
    // The same worker re-checks the changed listing row, then a fresh worker of each kind does.
    await admin.reconcile();
    await admin.runPending();
    await w.analyze("member");
    await w.analyze("admin");
    expect(await admin.analyzeNow("31")).toEqual({ outcome: "unchanged" });
    expect(w.send).toHaveBeenCalledTimes(1);
    expect(w.budget.reserve).toHaveBeenCalledTimes(1);
    expect(w.signals.publish).toHaveBeenCalledTimes(1);
    // No new result version, activity row or stored timestamp: the persisted records did not move.
    expect(w.dump()).toEqual(before.dump);
    expect(await view(w, "member")).toEqual(before.member);
    expect(await view(w, "admin")).toEqual(before.admin);
  }
  expect(w.site.comments).toHaveLength(1);
});

test("a public comment that becomes restricted is hidden at once and gone after re-analysis", async () => {
  const w = world([PUBLIC, LATER]);
  const admin = await w.analyze("admin");
  expect((await view(w, "member")).results[0]!.requests.map(r => r.sourceId)).toEqual(["comment:901", "comment:905"]);
  expect(leaks(w.dump(), ["later"])).not.toEqual([]);

  w.site.comments[1] = { ...LATER, visibility: { type: "role", value: "Administrators" } };
  w.site.updated = at(11);
  // Before any re-analysis the stale result is withheld from everyone, including admins.
  for (const reader of ["member", "admin"] as const)
    expect(await view(w, reader)).toEqual({ results: [], activity: [] });

  await admin.reconcile();
  await admin.runPending();
  expect(w.send).toHaveBeenCalledTimes(2);
  expect(leaks(w.prompts[1], ["later"])).toEqual([]);
  expect(JSON.stringify(w.prompts[1])).toContain("PUBLIC-MARK-4c1e");
  for (const reader of ["member", "admin"] as const) {
    const seen = await view(w, reader);
    expect(seen.results[0]!.requests.map(r => r.sourceId)).toEqual(["comment:901"]);
    expect(leaks(seen, ["later"])).toEqual([]);
  }
  // No quote, author, mention or link of the comment is left in the committed records.
  const atRest = w.dump().join("\n");
  for (const token of ["LATER-MARK", "later-author", "later-mentioned"]) expect(atRest).not.toContain(token);
});

test("the reusable interpretation of a comment is dropped once it is no longer shareable", async () => {
  for (const scenario of ["restricted", "restricted with the budget held", "deleted", "every source restricted"] as const) {
    const w = world([PUBLIC, LATER]);
    const runtime = new ProjectRuntime({
      installationId: INSTALL, projectId: "12", jira: projectEvidence(scope), store: new MemoryResultStore(),
      interpreter: w.interpreter, budget: w.budget, policy: { version: "v1" }, clock: () => at(30)
    });
    runtime.enable();
    expect(await runtime.analyzeNow("31")).toEqual({ outcome: "committed" });
    expect(JSON.stringify(runtime.interpretations())).toContain("LATER-MARK-77aa");

    const restricted = { ...LATER, visibility: { type: "group", value: "release-managers" } };
    if (scenario === "deleted") w.site.comments.pop();
    else if (scenario === "every source restricted") w.site.comments = [{ ...PUBLIC, visibility: { type: "role" } }, restricted];
    else w.site.comments[1] = restricted;
    w.budgetState.available = scenario !== "restricted with the budget held";
    w.site.updated = at(11);
    const { outcome } = await runtime.analyzeNow("31");
    expect(outcome).toBe(scenario === "restricted with the budget held" ? "held" : "committed");

    // This record is persisted between invocations (project-interpretations-v1).
    const cached = JSON.stringify(runtime.interpretations());
    expect(leaks(cached, ["later"])).toEqual([]);
    expect(cached.includes("PUBLIC-MARK-4c1e")).toBe(scenario === "restricted" || scenario === "deleted");
    const current = (await runtime.results()).current;
    expect(leaks(current, ["later"])).toEqual([]);
    expect(current).toHaveLength(scenario === "restricted with the budget held" ? 0 : 1);
  }
});

test("the project host stops persisting the quote of a comment that became restricted", async () => {
  const w = world([PUBLIC, LATER]);
  const caller = (accountId: Reader) => ({ installationId: INSTALL, accountId, cloudId: "cloud", projectId: "12",
    moduleKey: "docket-project-settings" });
  const deps = {
    revisions: w.revisions, interpreter: w.interpreter, budget: w.budget, clock: () => at(30),
    jira: (who: { accountId: string }) => { w.site.reader = who.accountId as Reader; return projectEvidence(scope); },
    permissions: {
      project: async (account: string) => ({ browse: true, admin: account === "admin" }),
      issue: async () => ({ projectId: "12", issueKey: "PAY-31", browse: true })
    }
  };
  const call = async (reader: Reader, payload: unknown): Promise<any> => projectHost(deps, caller(reader), payload);
  const version = (await call("admin", { action: "settings.view" })).data.version;
  expect((await call("admin", { action: "settings.update", expectedVersion: version, enabled: true })).ok).toBe(true);
  expect((await call("admin", { action: "analysis.analyzeNow", issueId: "31" })).data.outcome).toBe("committed");
  const requests = async (reader: Reader) =>
    (await call(reader, { action: "completionCheck", issueId: "31" })).data;
  expect(JSON.stringify(await requests("member"))).toContain("LATER-MARK-77aa");
  // Two records hold the quote: the committed result and the reusable interpretation.
  expect(w.dump().filter(row => row.includes("LATER-MARK-77aa"))).toHaveLength(2);

  w.site.comments[1] = { ...LATER, visibility: { type: "role", value: "Administrators" } };
  w.site.updated = at(11);
  // Withheld from every reader before the re-analysis, restored without the comment after it.
  for (const reader of ["member", "admin"] as const) {
    const stale = await call(reader, { action: "completionCheck", issueId: "31" });
    expect(stale).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(stale.data).toBeUndefined();
  }
  expect((await call("member", { action: "analysis.analyzeNow", issueId: "31" })).data.outcome).toBe("committed");
  for (const reader of ["member", "admin"] as const) {
    const fresh = JSON.stringify(await requests(reader));
    expect(fresh).toContain("PUBLIC-MARK-4c1e");
    expect(leaks(fresh, ["later"])).toEqual([]);
  }
  const atRest = w.dump().join("\n");
  for (const token of ["LATER-MARK", "later-author", "later-mentioned"]) expect(atRest).not.toContain(token);
  expect(atRest).toContain("PUBLIC-MARK-4c1e");
});

test("a still-shareable interpretation is kept, so a timestamp-only change needs no model call", async () => {
  const w = world([PUBLIC, LATER]);
  const runtime = new ProjectRuntime({
    installationId: INSTALL, projectId: "12", jira: projectEvidence(scope), store: new MemoryResultStore(),
    interpreter: w.interpreter, budget: w.budget, policy: { version: "v1" }, clock: () => at(30)
  });
  runtime.enable();
  await runtime.analyzeNow("31");
  const cached = runtime.interpretations();
  w.site.comments.push(ROLE);
  w.site.updated = at(11);
  expect(await runtime.analyzeNow("31")).toEqual({ outcome: "unchanged" });
  // A new structured rule re-assesses from the kept interpretation.
  runtime.applyPolicy({ version: "v2", instructionsVersion: "v1" });
  expect(await runtime.analyzeNow("31")).toEqual({ outcome: "committed" });
  expect(runtime.interpretations()["31"]).toHaveLength(1);
  expect(Object.keys(cached)).toEqual(["31"]);
  expect(w.send).toHaveBeenCalledTimes(1);
});

test("a comment with unclear visibility is never returned as shared evidence", async () => {
  const odd = (extra: Row) => comment("904", "odd-author", 4, "odd-mentioned", "ODD-MARK-51c0", extra);
  const names = ["role", "group", "odd"];
  const control = world([PUBLIC]);
  const expected = await control.read("admin");

  // Present but unusable visibility: the collection is incomplete and releases nothing at all.
  for (const visibility of [null, "role", "", 0, false]) {
    const w = world([PUBLIC, ROLE, odd({ visibility })]);
    const facts = await w.read("admin");
    expect(facts).toMatchObject({ kind: "facts", facts: { complete: false, sources: [], failedStage: "comments" } });
    expect(leaks(facts, names)).toEqual([]);
    expect(JSON.stringify(facts)).not.toContain("PUBLIC-MARK");
    await expect(w.service("admin").analyzeNow("31")).rejects.toThrow("NOT_AVAILABLE");
    expect(w.send).not.toHaveBeenCalled();
    expect(w.budget.reserve).not.toHaveBeenCalled();
    expect(w.dump()).toEqual([]);
  }

  // Any visibility object, and any service-desk flag other than an explicit public one, is excluded.
  for (const extra of [{ visibility: {} }, { visibility: [] }, { visibility: { type: "unknown" } },
    { jsdPublic: false }, { jsdPublic: null }, { jsdPublic: "true" }, { jsdPublic: 0 },
    { jsdPublic: true, visibility: { type: "role" } }] as Row[]) {
    const w = world([PUBLIC, ROLE, odd(extra)]);
    expect(await w.read("admin")).toEqual(expected);
    await w.analyze("admin");
    expect(w.send).toHaveBeenCalledTimes(1);
    expect(leaks([w.prompts, w.inputs, await view(w, "admin"), w.dump()], names)).toEqual([]);
    expect((await view(w, "member")).results[0]!.requests).toHaveLength(1);
  }

  // An explicitly public service-desk comment is shareable.
  const open = world([PUBLIC, odd({ jsdPublic: true })]);
  const facts = await open.read("member");
  expect(facts.kind === "facts" && facts.facts.sources.map(source => source.id)).toEqual(["comment:901", "comment:904"]);
});

test("a partial comment listing releases no source and cannot replace or reveal a result", async () => {
  // One row per page, so the public comment sits between two restricted ones for the privileged reader.
  const rows = [ROLE, PUBLIC, GROUP];
  const page = (startAt: number, total: number, comments: Row[]) => ({ body: { startAt, total, comments } });
  const second = (fault: Fault) => (path: string, reader: Reader) =>
    reader === "admin" && path.includes("/comment") && path.includes("startAt=1") ? fault : undefined;
  const faults: Record<string, Fault> = {
    "rate limited": { status: 429 },
    "server error": { status: 500 },
    "total grows": page(1, 4, [PUBLIC]),
    "total shrinks": page(1, 2, [PUBLIC]),
    "empty page before the end": page(1, 3, []),
    "repeated comment": page(1, 3, [ROLE]),
    "wrong offset": page(0, 3, [PUBLIC]),
    "overlong page": page(1, 3, [PUBLIC, GROUP, GROUP]),
    "malformed page": { body: { startAt: 1, comments: [PUBLIC] } },
    "malformed restricted row": page(1, 3, [{ ...GROUP, id: "not-a-number" }])
  };
  for (const [name, fault] of Object.entries(faults)) {
    const w = world(rows);
    w.site.pageSize = 1;
    await w.analyze("admin");
    const before = { dump: w.dump(), member: await view(w, "member"), calls: w.send.mock.calls.length };
    expect(before.member.results[0]!.requests, name).toHaveLength(1);

    w.site.fault = second(fault);
    const facts = await w.read("admin");
    expect(facts, name).toMatchObject({ kind: "facts", facts: { complete: false, sources: [], failedStage: "comments" } });
    expect(leaks(facts), name).toEqual([]);
    // The affected reader sees nothing; analysis cannot run on the partial read.
    expect(await view(w, "admin"), name).toEqual({ results: [], activity: [] });
    w.site.updated = at(11);
    await expect(w.service("admin").analyzeNow("31")).rejects.toThrow("NOT_AVAILABLE");
    await expect(w.analyze("admin")).rejects.toThrow("NOT_AVAILABLE");
    expect(w.send, name).toHaveBeenCalledTimes(before.calls);
    expect(w.dump(), name).toEqual(before.dump);
    // A reader whose own listing is whole is unaffected, and the first reader recovers unchanged.
    expect(await view(w, "member"), name).toEqual(before.member);
    w.site.fault = undefined;
    expect(await view(w, "admin"), name).toEqual(before.member);
    expect(w.send, name).toHaveBeenCalledTimes(before.calls);
  }
});

test("indeterminate permissions fail closed without deleting the shared result", async () => {
  const comments = (status: number) => (path: string, reader: Reader) =>
    reader === "admin" && path.includes("/comment") ? { status } : undefined;
  const revalidation = (status: number) => (path: string, reader: Reader, nth: number) =>
    // Each collection reads the issue twice: every second read is the closing re-check.
    reader === "admin" && !path.includes("/comment") && path.includes("/issue/") && nth % 2 === 0 ? { status } : undefined;
  const first = (status: number) => (path: string, reader: Reader) =>
    reader === "admin" && !path.includes("/comment") && path.includes("/issue/") ? { status } : undefined;

  const w = world();
  await w.analyze("member");
  const before = { dump: w.dump(), member: await view(w, "member"), calls: w.send.mock.calls.length };
  expect(await view(w, "admin")).toEqual(before.member);

  const cases: Array<[string, NonNullable<typeof w.site.fault>, unknown]> = [
    ...[401, 403, 404].flatMap(status => [
      ["issue " + status, first(status), { kind: "unavailable" }],
      ["comments " + status, comments(status), { kind: "unavailable" }],
      ["revalidation " + status, revalidation(status), { kind: "unavailable" }]
    ] as Array<[string, NonNullable<typeof w.site.fault>, unknown]>),
    ["issue 500", first(500), "throws"],
    ["issue 429", first(429), "throws"],
    ["comments 503", comments(503), { kind: "facts", facts: { complete: false, sources: [], failedStage: "comments" } }],
    ["revalidation 503", revalidation(503), { kind: "facts", facts: { complete: false, sources: [], failedStage: "revalidation" } }]
  ];
  for (const [name, fault, expected] of cases) {
    w.site.fault = fault;
    if (expected === "throws") await expect(w.read("admin"), name).rejects.toThrow("SOURCE_INCOMPLETE");
    else {
      const facts = await w.read("admin");
      expect(facts, name).toMatchObject(expected as object);
      expect(JSON.stringify(facts), name).not.toContain("-MARK-");
    }
    w.site.issueReads = 0;
    expect(await view(w, "admin"), name).toEqual({ results: [], activity: [] });
    const outcome = await w.service("admin").analyzeNow("31").then(done => done.outcome, cause => cause.message);
    expect(outcome, name).toBe(expected === "throws" ? "failed" : "NOT_AVAILABLE");
    // One reader's failed read never removes or rewrites what other readers share.
    expect(w.dump(), name).toEqual(before.dump);
    expect(await view(w, "member"), name).toEqual(before.member);
    expect(w.send, name).toHaveBeenCalledTimes(before.calls);
  }
  w.site.fault = undefined;
  expect(await view(w, "admin")).toEqual(before.member);
});

test("after access loss a fresh read is indistinguishable from a project with no results", async () => {
  const empty = world();
  const nothing = await view(empty, "member");
  expect(nothing).toEqual({ results: [], activity: [] });

  const w = world();
  await w.analyze("admin");
  const before = { dump: w.dump(), admin: await view(w, "admin"), calls: w.send.mock.calls.length };
  expect(await view(w, "member")).toEqual(before.admin);

  w.site.lost.add("member");
  expect(await view(w, "member")).toEqual(nothing);
  await expect(w.service("member").analyzeNow("31")).rejects.toThrow("NOT_AVAILABLE");
  // An unreadable listing is a failed check, never an empty completed one.
  expect(await w.service("member").reconcile()).toBe("failed");
  await w.analyze("member");
  expect(w.send).toHaveBeenCalledTimes(before.calls);
  expect(w.dump()).toEqual(before.dump);
  expect(await view(w, "admin")).toEqual(before.admin);

  w.site.lost.delete("member");
  expect(await view(w, "member")).toEqual(before.admin);
  expect(w.send).toHaveBeenCalledTimes(before.calls);
});
