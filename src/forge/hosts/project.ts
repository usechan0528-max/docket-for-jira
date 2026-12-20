import {createHash} from "node:crypto";
import {activation} from "../activation";
import {snapshots} from "../snapshot-grant";
import {projectInterpreter} from "../project-model";
import {providers} from "../judging";
import {isDeepStrictEqual} from "node:util";
import {issueFingerprint, sanitisedText, shareableSources} from "../../domain/requests/sources";
import {StudioWorkspaceDataStore} from "../studio-workspace-data";
import { z } from "zod";
import type { RequestSourcePort } from "../../domain/workspace/index.js";
import type { AssessedRequest, BudgetPort, Interpreter, RequestPolicy } from "../../domain/requests/types.js";
import { ProjectRuntime } from "../project/runtime.js";
import type { ProjectRuntimeOptions, RuntimeRecord, RuntimeSettings } from "../project/runtime.js";
import { ProjectReviewService } from "../project/surfaces.js";
import type {
  DirectoryPort, PolicyVersionRecord, ReviewAccessPort, ReviewState, ReviewerActivityRow, Decision, Report
} from "../project/surfaces.js";
import type { IssuePhase, ProjectJiraPort, RefreshSignals, ResultStore } from "../project/types.js";
import { ProjectResultStore } from "../project-results.js";
import type { RevisionStore, Scope } from "../storage.js";
import { command, fail, guarded, ids, ok, type Caller, type HostCode, type HostResult, type PermissionPort } from "./common.js";

/**
 * Project page, project settings page and issue panel host (P02, P05, P08, P10, P12, P14).
 *
 * Every invocation rebuilds the shared runtime and review service from durable records, so a
 * later invocation (or the event handler) sees the same settings, decisions, reports and policy
 * history. Identity and project come only from the Forge context; admin and browse rights are
 * asked from the PermissionPort on every invocation. There is no Jira write path here.
 */

// ── Durable records ──────────────────────────────────────────────────────────

export interface ProjectSettingsRecord {
  enabled: boolean;
  paused: boolean;
  mode: "automatic" | "manual";
  excludedLabels: string[];
  dailyLimit: number | null;
  reviewers: string[];
  settingsVersion: number;
  /** Stop generation: bumped by enable, disable, pause, resume and policy publish. */
  generation: number;
  versions: PolicyVersionRecord[];
}

export interface ProjectReviewRecord {
  decisions: Decision[];
  reviewerRows: ReviewerActivityRow[];
  reports: Report[];
  counter: number;
}

export interface PersonalProjectRecord {
  hidden: string[];
  previews: Record<string, { key: string; baseVersion: number }>;
  pendingRestore: { key: string; from: number } | null;
}

/** Ids only. "removed" entries are re-verified (and removed if unreadable) once a grant exists. */
/** `token` tells two parks of the same issue apart; records written before it existed have none. */
export interface ParkedEvent { issueId: string; kind: "changed" | "removed"; token?: string }

export interface TrackingRecord {
  runtime: RuntimeRecord | null;
  parked: ParkedEvent[];
}

export type InterpretationCache = ReturnType<ProjectRuntime["interpretations"]>;

export const PROJECT_RESOURCES = {
  settings: "project-settings-v1",
  review: "project-review-v1",
  tracking: "project-tracking-v1",
  cache: "project-interpretations-v1",
  index: "project-automation-index-v1",
  personal: (projectId: string) => "project-personal-v1:" + projectId
} as const;

export const DEFAULT_POLICY: RequestPolicy = Object.freeze({ version: "policy-1" });

interface Envelope<T> { rev: number; data: T | null }
export interface Loaded<T> { rev: number; value: T; stored: boolean }

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Versioned project records over RevisionStore. Saves are compare-and-set against the
 * revision that was loaded; a merge function, when given, folds concurrent changes in.
 */
export class ProjectRecords {
  readonly project: Extract<Scope, { area: "project" }>;

  constructor(readonly revisions: RevisionStore, readonly installationId: string, readonly projectId: string) {
    this.project = { installationId, area: "project", projectId };
  }

  personalScope(accountId: string): Scope {
    return { installationId: this.installationId, area: "personal", ownerId: accountId };
  }

  async load<T>(scope: Scope, resource: string, initial: () => T): Promise<Loaded<T>> {
    const row = await this.revisions.read<Envelope<T>>(scope, resource);
    const data = row?.value.data ?? null;
    return { rev: row?.value.rev ?? 0, value: data ?? initial(), stored: data !== null };
  }

  /** Returns false when nothing changed (no write). Throws VERSION_CONFLICT without merge. */
  async save<T>(scope: Scope, resource: string, loaded: Loaded<T>, next: T, merge?: (latest: T | null) => T): Promise<boolean> {
    if (loaded.stored && same(loaded.value, next)) return false;
    if (!loaded.stored && same(loaded.value, next)) return false;
    await this.revisions.transition<Envelope<T>, void>(scope, resource, { rev: 0, data: null }, state => {
      if (state.rev === loaded.rev) return { state: { rev: state.rev + 1, data: next }, result: undefined };
      if (!merge) throw Error("VERSION_CONFLICT");
      return { state: { rev: state.rev + 1, data: merge(state.data) }, result: undefined };
    });
    return true;
  }

  async settings(clock: () => string, policy: RequestPolicy = DEFAULT_POLICY) {
    const row=await this.load<ProjectSettingsRecord>(this.project, PROJECT_RESOURCES.settings, () => defaultSettings(clock, policy));
    if(!row.stored && process.env.DOCKET_JUDGE_START && providers((await import("@forge/api")).getAppContext().environmentType).length){
      row.value.enabled=true;
      row.value.mode="manual";
    }
    if(activation(this.installationId,this.projectId)?.judging===false) row.value={...row.value,dailyLimit:null};
    return row;
  }

  tracking() {
    return this.load<TrackingRecord>(this.project, PROJECT_RESOURCES.tracking, () => ({ runtime: null, parked: [] }));
  }

  cache() {
    return this.load<InterpretationCache>(this.project, PROJECT_RESOURCES.cache, () => ({}));
  }

  saveTracking(loaded: Loaded<TrackingRecord>, next: TrackingRecord, consumed: readonly ParkedEvent[] = []) {
    return this.save(this.project, PROJECT_RESOURCES.tracking, loaded, next,
      // Carry untouched parks on an uncontested save, but never resurrect them after concurrent replay.
      latest => mergeTracking(loaded.value, {...next,parked:next.parked.filter(p=>!loaded.value.parked.includes(p))}, latest, consumed));
  }

  saveCache(loaded: Loaded<InterpretationCache>, next: InterpretationCache, tracked: readonly string[]) {
    return this.save(this.project, PROJECT_RESOURCES.cache, loaded, next, latest => {
      const merged: InterpretationCache = {};
      for (const id of tracked) {
        // A concurrent purge must not be undone by a stale cache snapshot.
        const entry = same(loaded.value[id], latest?.[id]) ? next[id] : latest?.[id];
        if (entry) merged[id] = entry;
      }
      return merged;
    }).catch(cause => {
      // The cache is an optimisation (P19); a full record never blocks analysis results.
      if (cause instanceof Error && cause.message === "CAPACITY_HELD") return false;
      throw cause;
    });
  }

  /** Installation-wide list of enabled projects for the scheduled reconcile. */
  async setIndexed(enabled: boolean): Promise<void> {
    const scope: Scope = { installationId: this.installationId, area: "execution" };
    const loaded = await this.load<string[]>(scope, PROJECT_RESOURCES.index, () => []);
    const apply = (list: string[] | null) => {
      const set = new Set(list ?? []);
      if (enabled) set.add(this.projectId); else set.delete(this.projectId);
      return [...set].sort();
    };
    await this.save(scope, PROJECT_RESOURCES.index, loaded, apply(loaded.value), apply);
  }

  static async indexed(revisions: RevisionStore, installationId: string): Promise<string[]> {
    const row = await revisions.read<Envelope<string[]>>({ installationId, area: "execution" }, PROJECT_RESOURCES.index);
    return row?.value.data ?? [];
  }
}

export function defaultSettings(clock: () => string, policy: RequestPolicy = DEFAULT_POLICY): ProjectSettingsRecord {
  return {
    enabled: false, paused: false, mode: "automatic", excludedLabels: [], dailyLimit: null, reviewers: [],
    settingsVersion: 1, generation: 0,
    versions: [{ number: 1, policy, draft: { text: "", rules: { ...(policy.rules ?? {}) } }, publishedBy: null, at: clock() }]
  };
}

export function runtimeSettings(record: ProjectSettingsRecord): RuntimeSettings {
  return {
    enabled: record.enabled, paused: record.paused, mode: record.mode, excludedLabels: record.excludedLabels,
    policy: record.versions.at(-1)!.policy, dailyLimit: record.dailyLimit
  };
}

/**
 * Folds one person's changes into their record saved meanwhile by another tab: what this action hid,
 * unhid or previewed is applied on top of the latest record, and everything else is kept as saved.
 */
export function mergePersonal(base: PersonalProjectRecord, mine: PersonalProjectRecord,
  latest: PersonalProjectRecord | null): PersonalProjectRecord {
  if (!latest) return mine;
  const added = mine.hidden.filter(id => !base.hidden.includes(id));
  const removed = new Set(base.hidden.filter(id => !mine.hidden.includes(id)));
  const hidden = [...new Set([...latest.hidden.filter(id => !removed.has(id)), ...added])];
  const previews = { ...latest.previews };
  for (const key of new Set([...Object.keys(base.previews), ...Object.keys(mine.previews)])) {
    if (same(base.previews[key], mine.previews[key])) continue;
    if (mine.previews[key]) previews[key] = mine.previews[key]!; else delete previews[key];
  }
  const pendingRestore = same(base.pendingRestore, mine.pendingRestore) ? latest.pendingRestore : mine.pendingRestore;
  return { hidden, previews, pendingRestore };
}

/** Folds this invocation's tracking changes into a record another invocation changed meanwhile. */
export function mergeTracking(base: TrackingRecord, mine: TrackingRecord, latest: TrackingRecord | null,
  consumed: readonly ParkedEvent[] = []): TrackingRecord {
  if (!latest) return mine;
  const parkKey = (p: ParkedEvent) => p.issueId + ":" + p.kind;
  // Only the exact parks this invocation replayed are removed. One parked for the same issue after it
  // read the record has another token and stays queued.
  const identity = (p: ParkedEvent) => parkKey(p) + ":" + (p.token ?? "");
  const used = new Set(consumed.map(identity));
  const parked = new Map<string, ParkedEvent>();
  // Later entries win per issue and kind: what this invocation parks replaces an older park of the same issue.
  for (const p of [...latest.parked.filter(p => !used.has(identity(p))), ...mine.parked]) parked.set(parkKey(p), p);
  return { runtime: mergeRuntime(base.runtime, mine.runtime, latest.runtime), parked: [...parked.values()] };
}

function mergeRuntime(base: RuntimeRecord | null, mine: RuntimeRecord | null, latest: RuntimeRecord | null): RuntimeRecord | null {
  if (!latest || !mine) return mine ?? latest;
  const byId = (r: RuntimeRecord | null) => new Map((r?.issues ?? []).map(i => [i.issueId, i]));
  const b = byId(base), m = byId(mine), l = byId(latest);
  const requeue = latest.applied?.mode === "manual" ? "stale" : "pending";
  const issues: RuntimeRecord["issues"] = [];
  for (const id of new Set([...l.keys(), ...m.keys(), ...b.keys()])) {
    const bi = b.get(id), mi = m.get(id), li = l.get(id);
    if (same(bi, mi)) { if (li) issues.push(li); continue; }
    if (same(bi, li)) { if (mi) issues.push(mi); continue; }
    // Both invocations changed it. A removal wins; otherwise keep the latest and re-check it.
    if (!mi || !li) continue;
    const both = li.phase === "current" && mi.phase === "current";
    issues.push(both || li.phase === "excluded" ? li : { ...li, phase: requeue as IssuePhase, verifySources: li.verifySources || mi.verifySources });
  }
  const seen = [...new Set([...latest.seenEvents, ...mine.seenEvents])];
  const days = new Set([...Object.keys(latest.dailyCalls), ...Object.keys(mine.dailyCalls)]);
  const dailyCalls: Record<string, number> = {};
  for (const day of days) {
    dailyCalls[day] = (latest.dailyCalls[day] ?? 0) + Math.max(0, (mine.dailyCalls[day] ?? 0) - (base?.dailyCalls[day] ?? 0));
  }
  return {
    issues, seenEvents: seen.slice(Math.max(0, seen.length - 2000)),
    discovery: same(base?.discovery, mine.discovery) ? latest.discovery : mine.discovery,
    lastCheckedAt: [latest.lastCheckedAt, mine.lastCheckedAt].filter((v): v is string => v !== null).sort().at(-1) ?? null,
    sequence: Math.min(latest.sequence, mine.sequence),
    dailyCalls,
    applied: same(base?.applied, mine.applied) ? latest.applied : mine.applied
  };
}

/**
 * Result store for one invocation. A commit is refused unless the project is still enabled,
 * not paused, on the same stop generation and policy as when the invocation started — this
 * carries the runtime's in-memory stop fence across invocations. Removal is allowed only
 * for the background (offline grant) path: one viewer's access failure must never delete a
 * shared result.
 */
export function fencedStore(records: ProjectRecords, start: ProjectSettingsRecord, clock: () => string,
  options: { allowRemove: boolean }): ResultStore {
  const inner = new ProjectResultStore(records.revisions, records.project);
  const policyVersion = start.versions.at(-1)!.policy.version;
  const labelsOf = (s: ProjectSettingsRecord) => JSON.stringify([...s.excludedLabels].sort());
  const labels = labelsOf(start);
  return {
    get: id => inner.get(id),
    withhold: (id, version, source) => inner.withhold(id, version, source),
    async commit(input) {
      const now = (await records.settings(clock)).value;
      // A label exclusion made while this invocation ran also stops its commits; the issue is re-checked next run.
      if (!now.enabled || now.paused || now.generation !== start.generation ||
          now.versions.at(-1)!.policy.version !== policyVersion || labelsOf(now) !== labels) return { ok: false, reason: "version_conflict" };
      return inner.commit(input);
    },
    async remove(id) {
      if (!options.allowRemove) throw Error("NOT_AVAILABLE");
      await inner.remove(id);
    },
    list: () => inner.list(),
    activity: () => inner.activity()
  };
}

// ── Host ─────────────────────────────────────────────────────────────────────

export function projectModels(records: ProjectRecords, start: ProjectSettingsRecord, accountId: string,
  jira: ProjectJiraPort, clock: () => string, background: boolean,consent?:Awaited<ReturnType<typeof snapshots>>): ProjectRuntimeOptions["modelFor"] {
  return (facts, policy, previous) => {
    if (facts.installationId !== records.installationId || facts.projectId !== records.projectId) return null;
    return projectInterpreter(records.revisions, accountId, facts, policy, async () => {
      const live = (await records.settings(clock)).value;
      if (!live.enabled || live.paused || live.settingsVersion !== start.settingsVersion ||
          live.generation !== start.generation || (background && live.mode !== "automatic") ||
          !isDeepStrictEqual(runtimeSettings(live).policy, policy)) return false;
      const fresh = await jira.getIssue(facts.issueId);
      return fresh.kind === "facts" && !fresh.labels.some(l => live.excludedLabels.includes(l)) &&
        (!activation(records.installationId,records.projectId)?.judging || fresh.labels.includes("docket-review")) &&
        isDeepStrictEqual(fresh.facts, facts);
    }, background, previous,consent?.(facts,accountId));
  };
}

export interface ProjectHostDeps {
  useProjectModel?: boolean;
  previewIssueId?: string;
  revisions: RevisionStore;
  permissions: PermissionPort;
  /** Caller-scoped (asUser) read-only Jira port for the project. */
  jira: (caller: Caller, projectId: string) => ProjectJiraPort;
  interpreter: Interpreter;
  budget: BudgetPort;
  clock: () => string;
  directory?: DirectoryPort;
  signals?: RefreshSignals;
  defaultPolicy?: RequestPolicy;
}

const issueId = z.string().regex(/^[1-9]\d{0,17}$/);
const requestId = z.string().trim().min(1).max(256);
const reason = z.string().trim().min(1).max(1000);
const label = z.string().trim().min(1).max(255);
const accountId = z.string().trim().min(1).max(128);
const draft = z.object({
  text: z.string().max(4000),
  rules: z.object({ requireLinkFor: z.array(z.string().max(40)).max(20).optional() }).strict()
}).strict();
const mode = z.enum(["automatic", "manual", "Automatic", "Manual"]).transform(m => m.toLowerCase() as "automatic" | "manual");

const payload = z.discriminatedUnion("action", [
  z.strictObject({action:z.literal("overview")}),
  z.strictObject({action:z.literal("needsReview"), timeZone: z.string().min(1).max(64).optional()}),
  z.object({ action: z.literal("settings.view") }),
  z.object({
    action: z.literal("settings.update"), expectedVersion: ids.version,
    enabled: z.boolean().optional(), mode: mode.optional(), paused: z.boolean().optional(),
    excludedLabels: z.array(label).max(50).optional(), dailyLimit: z.number().int().min(0).max(100_000).nullable().optional(),
    reviewers: z.array(accountId).max(50).optional()
  }).strict(),
  z.object({ action: z.literal("analysis.status"), issueId: issueId.optional() }),
  z.strictObject({ action: z.literal("analysis.replay"), issueId }),
  z.strictObject({ action: z.literal("analysis.inventory"), cursor: z.string().regex(/^\d{1,6}$/).optional() }),
  z.object({ action: z.literal("analysis.analyzeNow"), issueId }),
  z.object({ action: z.literal("waitingOn"), tab: z.enum(["others", "me", "team"]), timeZone: z.string().min(1).max(64).optional() }),
  z.strictObject({ action: z.literal("waitingOn.detail"), requestId, timeZone: z.string().min(1).max(64).optional() }),
  z.strictObject({ action: z.literal("activity.detail"), rowId: z.string().trim().min(1).max(300) }),
  z.object({ action: z.literal("completionCheck"), issueId: issueId.optional() }),
  z.object({
    action: z.literal("activity"),
    filters: z.object({
      issueId: issueId.optional(), change: z.string().max(40).optional(), actor: z.enum(["agent", "reviewer"]).optional()
    }).strict().optional(),
    cursor: z.string().regex(/^\d{1,6}$/).nullable().optional()
  }),
  z.object({ action: z.literal("policy.preview"), draft }),
  z.object({ action: z.literal("policy.publish"), draft, baseVersion: ids.version, previewToken: z.string().min(1).max(200) }),
  z.object({ action: z.literal("policy.restore"), version: ids.version }),
  z.object({ action: z.literal("policy.history") }),
  z.strictObject({ action: z.literal("followUp.preview"), requestId }),
  z.strictObject({ action: z.literal("followUp.copy"), requestId, expectedVersion: ids.version }),
  z.object({ action: z.literal("report"), requestId, reason }),
  z.object({
    action: z.literal("correct"), requestId, decision: z.enum(["exclude", "restore", "set_waiting"]), reason,
    expectedVersion: ids.version
  }),
  z.object({ action: z.literal("hide"), requestId }),
  z.object({ action: z.literal("unhide"), requestId })
]);
export type ProjectHostPayload = z.input<typeof payload>;

const codes: Record<string, HostCode> = {
  FORBIDDEN: "NOT_AVAILABLE", NOT_AVAILABLE: "NOT_AVAILABLE", VERSION_CONFLICT: "VERSION_CONFLICT",
  INVALID_INPUT: "INVALID_INPUT", UNSAFE_INSTRUCTION: "INVALID_INPUT", PREVIEW_REQUIRED: "CONFIRMATION_REQUIRED",
  STOPPED: "STOPPED", BUDGET_HELD: "BUDGET_HELD", SOURCE_CHANGED: "STALE_DRAFT"
};
const failed = (code: string) => fail(codes[code] ?? "NOT_AVAILABLE");

/** Actions whose only durable effect is on project records may be retried after a lost CAS race. */
const MAX_ATTEMPTS = 3;

export async function projectHost(deps: ProjectHostDeps, caller: Caller | null, input: unknown): Promise<HostResult<unknown>> {
  return guarded(async () => {
    const parsed = command(payload, input);
    if (!parsed) return fail("INVALID_INPUT");
    if (!caller?.projectId) return fail();
    const projectId = caller.projectId;
    const project = await deps.permissions.project(caller.accountId, projectId);
    if (!project?.browse) return fail();
    for (let attempt = 1; ; attempt++) {
      try {
        return await invoke(deps, caller, projectId, project.admin, parsed);
      } catch (cause) {
        if (attempt < MAX_ATTEMPTS && cause instanceof Error && cause.message === "RETRY") continue;
        if (cause instanceof Error && cause.message === "RETRY") return fail("VERSION_CONFLICT");
        throw cause;
      }
    }
  });
}

// Server-internal only. Project IDs come from the viewer-scoped Jira work list, never Bridge input.
type WorkspaceRead = {
  action: "workspace.requests";
  ids: Set<string>;
  remaining: number;
  complete: boolean;
  items: AssessedRequest[];
  verifiedOrigins: Set<string>;
};

export function projectWorkSource(deps: ProjectHostDeps, caller: Caller): RequestSourcePort {
  return { async requestsFor(ctx, issues) {
    if (ctx.installationId !== caller.installationId || ctx.accountId !== caller.accountId)
      return { items: [], complete: false };
    const groups = new Map<string, Set<string>>();
    for (const {projectId, issueId} of issues) {
      const ids = groups.get(projectId) ?? new Set<string>();
      ids.add(issueId);
      groups.set(projectId, ids);
    }
    // Each full evidence read can paginate comments. Bound work across the whole invocation.
    const read: WorkspaceRead = { action: "workspace.requests", ids: new Set(), remaining: 8,
      complete: groups.size <= 5, items: [], verifiedOrigins: new Set() };
    for (const [projectId, ids] of [...groups].slice(0, 5)) {
      read.ids = ids;
      try {
        const permission = await deps.permissions.project(caller.accountId, projectId);
        if (!permission?.browse) { read.complete = false; continue; }
        const result = await invoke(deps, caller, projectId, false, read);
        if (!result.ok) read.complete = false;
      } catch { read.complete = false; }
    }
    const verifiedOrigins = read.items.filter(r => read.verifiedOrigins.has(r.id)).map(r => r.id);
    return { items: read.items, complete: read.complete, ...(verifiedOrigins.length ? { verifiedOrigins } : {}) };
  }};
}

type Parsed = z.output<typeof payload>;

// Use the caller's paged Jira search, not the installation-wide discovery record.
// An interrupted or cyclic scan must never be presented as a complete denominator.
async function eligibleIssues(jira: ProjectJiraPort, projectId: string, excludedLabels: readonly string[]) {
  const ids = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const { issues, next } = await jira.listIssues(projectId, cursor);
    for (const issue of issues) {
      if (issue.projectId !== projectId) throw Error("SOURCE_INCOMPLETE");
      if (!issue.labels.some(label => excludedLabels.includes(label))) ids.add(issue.issueId);
    }
    if (next === null) return ids;
    if (seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  throw Error("SOURCE_INCOMPLETE");
}

async function invoke(deps: ProjectHostDeps, caller: Caller, projectId: string, admin: boolean, input: Parsed | WorkspaceRead): Promise<HostResult<unknown>> {
  const viewer = caller.accountId;
  const records = new ProjectRecords(deps.revisions, caller.installationId, projectId);
  if(input.action==="settings.update" && activation(caller.installationId,projectId)?.judging===false)
    input={...input,dailyLimit:null};
  const personalScope = records.personalScope(viewer);
  const personalResource = PROJECT_RESOURCES.personal(projectId);
  const [settings, review, personal, tracking, cache] = await Promise.all([
    records.settings(deps.clock, deps.defaultPolicy),
    records.load<ProjectReviewRecord>(records.project, PROJECT_RESOURCES.review,
      () => ({ decisions: [], reviewerRows: [], reports: [], counter: 0 })),
    records.load<PersonalProjectRecord>(personalScope, personalResource, () => ({ hidden: [], previews: {}, pendingRestore: null })),
    records.tracking(),
    records.cache()
  ]);

  // Per-invocation memo of fresh permission answers; nothing is cached across invocations.
  const readable = new Map<string, Promise<boolean>>();
  const liveStatusNames = new Map<string, string>();
  const userJira = deps.jira(caller, projectId);
  const settingsAtRead=runtimeSettings(settings.value);
  const store=fencedStore(records,settings.value,deps.clock,{allowRemove:false});
  // Check the exact assessment snapshot projected into My Tasks, even during a refresh.
  const readResults = store.list;
  const coverageChecks = new Map<string, "verified" | "hidden" | "incomplete">();
  if (input.action === "overview") {
    // All widgets and access checks must use the same stored revisions.
    const rows = await readResults();
    store.list = async () => rows;
  }
  let snapshot: Awaited<ReturnType<typeof readResults>> | undefined;
  if (input.action === "workspace.requests") {
    if (!settings.value.enabled || settings.value.paused) return ok(null);
    snapshot = (await readResults()).filter(({assessment:a}) =>
      input.ids.has(a.issueId) && a.installationId === caller.installationId && a.projectId === projectId &&
      a.requests.some(r => r.requesterId === viewer || r.responderIds.includes(viewer)));
    if (!snapshot.length) return ok(null);
    const rows = snapshot;
    store.list = async () => rows;
  }
  const load=async()=>new Map((await store.list()).map(r=>[r.assessment.issueId,r.assessment]));
  let stored:ReturnType<typeof load>|undefined;
  async function canProject(account:string,id:string) {
    if (input.action === "workspace.requests") {
      if (!input.ids.has(id)) return false;
      if (input.remaining <= 0) { input.complete = false; return false; }
      input.remaining--;
    }
    const permission=await deps.permissions.issue(account,id);
    if(!permission?.browse || permission.projectId!==projectId) return false;
    if(input.action==="analysis.analyzeNow" || input.action==="analysis.replay") return true;
    const a=(await (stored ??=load())).get(id);
    if(!a) return input.action==="analysis.status" || input.action==="completionCheck";
    const latest=await userJira.getIssue(id);
    if(latest.kind!=="facts" || latest.labels.some(l=>settingsAtRead.excludedLabels.includes(l))) return false;
    const f=latest.facts;
    if (input.action === "overview") {
      if (!f.complete || f.issueId !== id || f.projectId !== projectId || f.installationId !== caller.installationId ||
          a.installationId !== f.installationId || a.projectId !== projectId) {
        coverageChecks.set(id, "incomplete");
        return false;
      }
      const publicIds = new Set(shareableSources(f).map(source => source.id));
      const visible = a.requests.every(request => publicIds.has(request.sourceId) &&
        request.evidence.every(ref => publicIds.has(ref.sourceId)));
      coverageChecks.set(id, visible ? "verified" : "hidden");
      if (!visible) return false;
    }
    const matches = f.complete && f.issueId===id && f.issueKey===a.issueKey && f.projectId===projectId &&
      f.installationId===caller.installationId && f.status.category===a.jiraStatus.category &&
      a.policyVersion===settingsAtRead.policy.version &&
      issueFingerprint(f,a.policyVersion,a.interpreter)===a.fingerprint;
    // A Jira label rename can happen without an issue event. Keep the caller's label local to this read.
    if (matches) liveStatusNames.set(id, f.status.name);
    if (matches && input.action === "workspace.requests") {
      // A matching revision alone does not authorize displaying a stored quote.
      const sources = new Map(shareableSources(f).map(source => [source.id, source]));
      for (const request of a.requests) {
        const source = sources.get(request.sourceId);
        const origin = request.evidence.find(e => e.relation === "request");
        if (source && origin && !source.appAuthored && origin.sourceId === source.id &&
          origin.authorId === source.authorId && origin.revision === source.revision &&
          origin.quote.trim() && sanitisedText(source).includes(origin.quote)) input.verifiedOrigins.add(request.id);
      }
    }
    return matches;
  }
  const access: ReviewAccessPort = {
    statusName: id => liveStatusNames.get(id),
    canReadIssue(account, id) {
      if (account !== viewer) return Promise.resolve(false);
      let answer = readable.get(id);
      if (!answer) {
        answer = canProject(account,id).catch(()=>{
          if (input.action === "overview") coverageChecks.set(id, "incomplete");
          return false;
        });
        readable.set(id, answer);
      }
      return answer;
    },
    isProjectAdmin: async account => account === viewer && admin
  };

  const runtime = ProjectRuntime.restore({
    installationId: caller.installationId, projectId, clock: deps.clock, interpreter: deps.interpreter, budget: deps.budget,
    store,
    modelFor: deps.useProjectModel && input.action === "analysis.analyzeNow"
      ? projectModels(records, settings.value, viewer, userJira, deps.clock, false,
          await snapshots(deps.revisions,caller.installationId,projectId,settings.value.generation)) : undefined,
    ...(deps.signals ? { signals: deps.signals } : {}),
    jira: {
      listIssues: () => Promise.reject(Error("NOT_AVAILABLE")),
      getIssue: id => userJira.getIssue(id)
    }
  }, runtimeSettings(settings.value), tracking.value.runtime, cache.value);
  const baseline = { tracking: runtime.exportRecord(), cache: runtime.interpretations() };

  const s = settings.value;
  const state: ReviewState = {
    ...review.value,
    versions: s.versions, reviewers: s.reviewers, settingsVersion: s.settingsVersion, dailyLimit: s.dailyLimit,
    hidden: { [viewer]: personal.value.hidden },
    previews: Object.fromEntries(Object.entries(personal.value.previews).map(([t, p]) => [t, { ...p, actor: viewer }])),
    pendingRestore: personal.value.pendingRestore
  };
  // Return before all persistence paths. No analysis, model calls, project edits or cache writes.
  if (input.action === "workspace.requests") {
    const projection = new ProjectReviewService({ runtime, access, clock: deps.clock, state });
    const items = await projection.personalRequests(viewer);
    if (!items.length) return ok(null);
    const [latest, latestTracking, latestReview, latestPersonal, latestResults] = await Promise.all([
      records.settings(deps.clock, deps.defaultPolicy), records.tracking(),
      records.load(records.project, PROJECT_RESOURCES.review, () => null),
      records.load(personalScope, personalResource, () => null), readResults()
    ]);
    const current = new Map(latestResults.map(row => [row.assessment.issueId,row]));
    if (!snapshot?.every(row => same(row,current.get(row.assessment.issueId)))) return fail("VERSION_CONFLICT");
    if (latest.rev !== settings.rev || latestTracking.rev !== tracking.rev ||
      latestReview.rev !== review.rev || latestPersonal.rev !== personal.rev) return fail("VERSION_CONFLICT");
    input.items.push(...items);
    return ok(null);
  }
  async function coverage(account: string) {
    if (account !== viewer || input.action !== "overview") return;
    const eligible = await eligibleIssues(userJira, projectId, settingsAtRead.excludedLabels).catch(() => null);
    if (!eligible) return;
    const { current, stale } = await runtime.results();
    const currentIds = new Set(current.map(a => a.issueId));
    const analyzed = [...currentIds, ...stale].filter(id => eligible.has(id));
    let analyzedCount = 0, staleCount = 0;
    for (let offset = 0; offset < analyzed.length; offset += 5) {
      await Promise.all(analyzed.slice(offset, offset + 5).map(async id => {
        const fresh = await access.canReadIssue(viewer, id);
        if (!coverageChecks.has(id)) eligible.delete(id);
        else if (fresh && currentIds.has(id)) analyzedCount++;
        else if (coverageChecks.get(id) === "verified") staleCount++;
      }));
    }
    if (analyzed.some(id => coverageChecks.get(id) === "incomplete")) return;
    return { totalAccessible: eligible.size, analyzedCount, staleCount };
  }

  const service = new ProjectReviewService({
    runtime, access, coverage, clock: deps.clock, state, ...(deps.directory ? { directory: deps.directory } : {})
  });

  let result = await act(deps, caller, input, runtime, service, access, tracking.value.parked);
  if (!result.ok) return result;
  // The stop generation scopes operator grants; only an admin of this project sees it.
  if (input.action === "settings.view" && admin) result = ok({ ...result.data as object, generation: s.generation });

  // Persist: settings (CAS on the loaded revision), shared review state, personal state, tracking, cache.
  const out = service.exportState();
  const rs = runtime.settings();
  const policyChanged = out.versions.at(-1)!.policy.version !== s.versions.at(-1)!.policy.version;
  const nextSettings: ProjectSettingsRecord = {
    enabled: rs.enabled, paused: rs.paused, mode: rs.mode, excludedLabels: rs.excludedLabels, dailyLimit: out.dailyLimit,
    reviewers: out.reviewers, settingsVersion: out.settingsVersion, versions: out.versions,
    generation: s.generation + (rs.enabled !== s.enabled || rs.paused !== s.paused || policyChanged ? 1 : 0)
  };
  try {
    await records.save(records.project, PROJECT_RESOURCES.settings, settings, nextSettings);
    await records.save(records.project, PROJECT_RESOURCES.review, review,
      { decisions: out.decisions, reviewerRows: out.reviewerRows, reports: out.reports, counter: out.counter });
  } catch (cause) {
    if (cause instanceof Error && cause.message === "VERSION_CONFLICT") {
      // Settings carry their own expectedVersion; anything else is re-run on fresh state.
      if (input.action === "settings.update" || input.action === "policy.publish") return fail("VERSION_CONFLICT");
      throw Error("RETRY");
    }
    throw cause;
  }
  if (nextSettings.enabled !== s.enabled) await records.setIndexed(nextSettings.enabled);
  const previews = Object.fromEntries(Object.entries(out.previews)
    .filter(([, p]) => p.actor === viewer).map(([t, p]) => [t, { key: p.key, baseVersion: p.baseVersion }]));
  const nextPersonal: PersonalProjectRecord = { hidden: out.hidden[viewer] ?? [], previews, pendingRestore: out.pendingRestore };
  await records.save(personalScope, personalResource, personal, nextPersonal,
    latest => mergePersonal(personal.value, nextPersonal, latest));
  // Tracking and cache are written only when this action changed them (a preview writes nothing).
  const after = runtime.exportRecord();
  // A user action never parks or consumes events: keep the parked list as stored now, not as loaded.
  if (!same(after, baseline.tracking)) await records.saveTracking(tracking, { runtime: after, parked: [] });
  const interpretations = runtime.interpretations();
  if (!same(interpretations, baseline.cache)) await records.saveCache(cache, interpretations, after.issues.map(i => i.issueId));
  return result;
}

const INVENTORY_PAGE = 25;

function inventoryAccess(ids:string[]) {
  return createHash("sha256").update(JSON.stringify(ids.sort())).digest("hex");
}

async function act(deps: ProjectHostDeps, caller: Caller, input: Parsed, runtime: ProjectRuntime,
  service: ProjectReviewService, access: ReviewAccessPort, parked: readonly ParkedEvent[]): Promise<HostResult<unknown>> {
  const viewer = caller.accountId;
  const admin = await access.isProjectAdmin(viewer);
  // Show totals only when every contributing issue can be revalidated in this invocation.
  async function canSeeTotals() {
    if (!admin) return false;
    const issues = runtime.exportRecord().issues;
    for (let offset = 0; offset < issues.length; offset += 5) {
      const grants = await Promise.all(issues.slice(offset, offset + 5).map(i => access.canReadIssue(viewer, i.issueId)));
      if (!grants.every(Boolean)) return false;
    }
    return true;
  }
  switch (input.action) {
    case "overview": {
      const data=new StudioWorkspaceDataStore(deps.revisions);
      const prefs=await data.getPreferences({scopeType:"personal",installationId:caller.installationId,ownerAccountId:viewer});
      return ok(await data.buildLiveProjectOverview({scopeType:"shared",installationId:caller.installationId,
        projectId:caller.projectId!},viewer,prefs,service));
    }
    case "needsReview":
      return ok(await service.needsReview(viewer, input.timeZone ? { timeZone: input.timeZone } : {}));
    case "settings.view": {
      const view = await service.settingsView(viewer);
      const { state, reasons } = view.status;
      if(!await canSeeTotals()) return ok({ ...view, status: { state, reasons } });
      // Reuse this invocation's verified issue set. A separate inventory scan
      // would repeat the same Jira calls on every visible tab.
      const ids=runtime.exportRecord().issues.map(issue=>issue.issueId);
      return ok({...view,inventoryAccess:inventoryAccess(ids)});
    }
    case "settings.update": {
      const { action: _action, ...changes } = input;
      const result = await service.updateSettings(viewer, changes);
      return result.ok ? ok({ version: result.version }) : failed(result.code);
    }
    case "analysis.status": {
      const status = runtime.status();
      const base = { state: status.state, reasons: status.reasons, discovering: status.discovering };
      if (input.issueId) {
        if (!(await access.canReadIssue(viewer, input.issueId))) return fail();
        return ok({ ...base, issue: runtime.phase(input.issueId) });
      }
      // Project-wide counts are admin-only; other viewers see the operating state.
      return ok(await canSeeTotals() ? { ...base, counts: status.counts, targetTotal: status.targetTotal,
        complete: status.complete, lastCheckedAt: status.lastCheckedAt } : base);
    }
    case "analysis.replay": {
      if(!admin || !await access.canReadIssue(viewer,input.issueId))return fail();
      const outcome=await runtime.replay(input.issueId,service.policyHistory().map(v=>v.policy));
      if(outcome!=="unchanged" && outcome!=="committed")return fail();
      return ok({outcome,phase:runtime.phase(input.issueId)});
    }
    case "analysis.inventory": {
      // Apply the same browse check before deriving rows, totals, parked counts and cursors.
      if (!admin) return fail();
      if (!runtime.settings().enabled) return fail("DISABLED");
      const tracked = runtime.exportRecord();
      const all = [...tracked.issues].sort((a, b) => Number(a.issueId) - Number(b.issueId));
      const offset = Number(input.cursor ?? 0);
      const ids = [...new Set([...all.map(i => i.issueId), ...parked.map(p => p.issueId)])];
      const keys = new Map<string,string>();
      for (let i = 0; i < ids.length; i += 5) {
        await Promise.all(ids.slice(i, i + 5).map(async id => {
          const permission = await deps.permissions.issue(viewer, id).catch(() => null);
          if (permission?.browse && permission.projectId === caller.projectId) keys.set(id, permission.issueKey);
        }));
      }
      const visible = all.filter(issue => keys.has(issue.issueId));
      const page = visible.slice(offset, offset + INVENTORY_PAGE);
      const items = page.map(issue=>({
        issueId: issue.issueId, issueKey: keys.get(issue.issueId)!, phase: issue.phase,
        statusCategory: issue.statusCategory, ...(issue.holdReason ? {holdReason:issue.holdReason} : {})
      }));
      const status = runtime.status();
      return ok({ items, accessVersion:inventoryAccess(visible.map(i=>i.issueId)), total: visible.length,
        next: offset + INVENTORY_PAGE < visible.length ? String(offset + INVENTORY_PAGE) : null,
        discovering: status.discovering, lastCheckedAt: status.lastCheckedAt,
        parked: parked.filter(p => keys.has(p.issueId)).length });
    }
    case "analysis.analyzeNow": {
      if (!(await access.canReadIssue(viewer, input.issueId))) return fail();
      if (!runtime.settings().enabled) return fail("DISABLED");
      const { outcome } = await runtime.analyzeNow(input.issueId);
      if (outcome === "stopped") return fail("STOPPED");
      if (outcome === "held") return fail("BUDGET_HELD");
      if (outcome === "removed") return fail();
      return ok({ outcome, phase: runtime.phase(input.issueId) });
    }
    case "waitingOn":
      return ok(await service.waitingOn(viewer, input.tab, input.timeZone ? { timeZone: input.timeZone } : {}));
    case "waitingOn.detail": {
      const detail = await service.requestDetail(viewer, input.requestId, input.timeZone ? { timeZone: input.timeZone } : {});
      if (!detail.ok) return failed(detail.code);
      const { ok: _ok, ...data } = detail;
      return ok(data);
    }
    case "activity.detail": {
      const detail = await service.activityDetail(viewer, input.rowId);
      return detail.ok ? ok({ row: detail.row, current: detail.current }) : failed(detail.code);
    }
    case "completionCheck": {
      const id = caller.issueId ?? input.issueId;
      if (!id) return fail("INVALID_INPUT");
      const result = await service.completionCheck(viewer, id);
      if (result.ok) return ok({ ...result, phase: runtime.phase(id) });
      // A readable issue whose result is not current (paused, queued, held or failed) shows only
      // its phase: no requests, counts or citations from the superseded result.
      const phase = runtime.phase(id);
      const permission = phase !== "current" ? await deps.permissions.issue(viewer,id) : null;
      if (permission?.browse && permission.projectId === caller.projectId) {
        // A new installation has no tracked phase. Show only fresh, caller-visible Jira state.
        const holdReason=runtime.holdReason(id);
        return ok({ ok: true, tally: null, sections: null, phase, ...(holdReason ? {holdReason} : {}),
          ...(permission.statusName ? {jiraStatus:{name:permission.statusName}} : {}) });
      }
      return failed(result.code);
    }
    case "activity":
      return ok(await service.activity(viewer, { ...(input.filters ?? {}), cursor: input.cursor ?? null }));
    case "policy.preview": {
      const result = await service.previewPolicy(viewer, input.draft, deps.previewIssueId);
      return result.ok ? ok(result) : failed(result.code);
    }
    case "policy.publish": {
      const result = await service.publishPolicy(viewer, input);
      return result.ok ? ok({ version: result.version }) : failed(result.code);
    }
    case "policy.restore": {
      const result = await service.restorePolicy(viewer, input.version);
      return result.ok ? ok(result) : failed(result.code);
    }
    case "policy.history":
      return admin ? ok(service.policyHistory()) : fail();
    case "followUp.preview":
    case "followUp.copy": {
      const draft = await service.followUpText(viewer, input.requestId,
        input.action === "followUp.copy" ? input.expectedVersion : undefined);
      return draft.ok ? ok({ text: draft.text, resultVersion: draft.resultVersion }) : failed(draft.code);
    }
    case "report": {
      const result = await service.report(viewer, input);
      return result.ok ? ok(result) : failed(result.code);
    }
    case "correct": {
      const result = await service.correct(viewer, {
        requestId: input.requestId, action: input.decision, reason: input.reason, expectedVersion: input.expectedVersion
      });
      return result.ok ? ok(result) : failed(result.code);
    }
    case "hide":
    case "unhide": {
      // Only requests the viewer can currently read may be hidden.
      const issue = input.requestId.split("/")[0] ?? "";
      if (!(await access.canReadIssue(viewer, issue))) return fail();
      await (input.action === "hide" ? service.hide(viewer, input.requestId) : service.unhide(viewer, input.requestId));
      return ok({ hidden: input.action === "hide" });
    }
  }
}
