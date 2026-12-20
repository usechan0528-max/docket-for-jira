import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { BudgetPort, Interpreter, RequestPolicy } from "../../domain/requests/types.js";
import { ProjectRuntime } from "../project/runtime.js";
import type { ProjectJiraPort, RefreshSignals, RuntimeEvent } from "../project/types.js";
import type { RevisionStore } from "../storage.js";
import { fencedStore, projectModels, ProjectRecords, runtimeSettings, type ParkedEvent } from "./project.js";
import {snapshots} from "../snapshot-grant";
import { changedIncidents, type GuardianEventPort } from "../guardian-events.js";
import { ProjectResultStore } from "../project-results.js";

/**
 * Jira product events and the scheduled reconcile for shared project analysis (P02, P14,
 * P16, P17, P19 · MVP M03, T06).
 *
 * Events carry no trust: only the issue and project ids are taken, and the runtime re-reads
 * the content through the background grant. Every intake (event, parked replay, schedule)
 * goes through one path: restore → intake → settle → reconcile → runPending → save.
 * Without an offline grant the event is parked as ids only: no Jira read, no model call and
 * no result. Disabled projects do nothing and write nothing. There is no Jira write path.
 */

/** Offline, project-scoped read access for background work. Null when none is provisioned. */
export interface BackgroundGrant {
  accountId?: string;
  jira: ProjectJiraPort;
  modelFor?: import("../project/runtime").ProjectRuntimeOptions["modelFor"];
  model?: { interpreter: Interpreter; budget: BudgetPort };
}

export interface ProjectEventDeps {
  /** Server-derived from the Forge invocation context, never from the event payload. */
  installationId: string;
  revisions: RevisionStore;
  backgroundGrant(projectId: string): Promise<BackgroundGrant | null>;
  /** Execution-gated interpreter and the shared P17 budget. */
  interpreter: Interpreter;
  budget: BudgetPort;
  clock: () => string;
  signals?: RefreshSignals;
  defaultPolicy?: RequestPolicy;
  /** maxMs bounds the analysis work of one invocation so its progress is saved before the platform limit. */
  limits?: { maxPages?: number; maxAnalyses?: number; maxMs?: number };
  /** Wall clock for the work deadline. */
  now?: () => number;
  /** Attempts made by one invocation, the bound left for its retry pass and the issues still queued. Counts only. */
  observe?: (run: { projectId: string; attempts: number; retryLimit: number; pending: number; listingAdvanced?: boolean }) => void;
  /**
   * P18: each newly committed analysis version is reported once, after it is saved. The port
   * applies the release gate and code triage; it never blocks or fails this path.
   */
  guardian?: GuardianEventPort;
  guardianFor?(projectId:string,grant:BackgroundGrant):GuardianEventPort|undefined;
}

export type ProjectEventOutcome =
  | { projectId: string; outcome: "processed" | "duplicate" | "parked" | "ignored" }
  | { projectId: null; outcome: "invalid" };

const RETRY_PASS = 10;
/** The queue consumer is limited to 120 seconds; one analysis can take about 20. */
const WORK_MS = 75_000;
const jiraId = z.string().regex(/^[1-9]\d{0,17}$/);
const stamp = z.union([z.string().max(64), z.number()]).optional();
const EVENT_TYPES = [
  "avi:jira:created:issue", "avi:jira:updated:issue", "avi:jira:deleted:issue",
  "avi:jira:commented:issue", "avi:jira:deleted:comment"
] as const;
const productEvent = z.object({
  eventType: z.enum(EVENT_TYPES),
  issue: z.object({
    id: jiraId,
    fields: z.object({ project: z.object({ id: jiraId }).optional(), updated: stamp }).passthrough().optional()
  }).passthrough(),
  comment: z.object({ id: jiraId, updated: stamp }).passthrough().optional(),
  changelog: z.object({ id: z.union([jiraId, z.number()]).optional() }).passthrough().optional(),
  timestamp: stamp
}).passthrough();
// Only the internal queue accepts this envelope. Jira intake always computes its own digest.
const envelope=z.strictObject({eventType:z.enum(EVENT_TYPES),issue:z.strictObject({id:jiraId,
  fields:z.strictObject({project:z.strictObject({id:jiraId})}).optional()}),timestamp:z.string().regex(/^jira:[a-f0-9]{32}$/)});
export function readQueuedEvent(input:unknown){
  const parsed=envelope.safeParse(input);
  return parsed.success?parsed.data:null;
}
const scheduled = z.object({ type: z.literal("reconcile"), projectId: jiraId.optional() }).strict();

const kindOf = (type: (typeof EVENT_TYPES)[number]): RuntimeEvent["type"] =>
  type === "avi:jira:deleted:issue" ? "issue_deleted"
    : type === "avi:jira:commented:issue" || type === "avi:jira:deleted:comment" ? "comment_changed" : "issue_updated";

/** Stable id for redelivered copies of the same product event (ids and timestamps only). */
function eventId(event: z.output<typeof productEvent>): string {
  const parts = [event.eventType, event.issue.id, event.comment?.id ?? "", String(event.comment?.updated ?? ""),
    String(event.issue.fields?.updated ?? ""), String(event.changelog?.id ?? ""), String(event.timestamp ?? "")];
  return "jira:" + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export function queuedProjectEvent(input:unknown) {
  const parsed=productEvent.safeParse(input);
  if(!parsed.success || parsed.data.type==="reconcile") return null;
  const event=parsed.data;
  const project=event.issue.fields?.project;
  return {eventType:event.eventType,issue:{id:event.issue.id,...(project?{fields:{project:{id:project.id}}}:{})},
    timestamp:eventId(event)};
}

/** Forge trigger entry for product events and the scheduled reconcile. */
export async function projectEventHandler(deps: ProjectEventDeps, input: unknown): Promise<ProjectEventOutcome[]> {
  const reconcile = scheduled.safeParse(input);
  if (reconcile.success) {
    const projects = reconcile.data.projectId
      ? [reconcile.data.projectId]
      : await ProjectRecords.indexed(deps.revisions, deps.installationId);
    const outcomes: ProjectEventOutcome[] = [];
    for (const projectId of projects) {
      // One failing project must not stop the others; it is retried on the next schedule.
      try { outcomes.push((await runProject(deps, projectId, null, true)).outcome); } catch { outcomes.push({ projectId, outcome: "ignored" }); }
    }
    return outcomes;
  }
  const parsed = productEvent.safeParse(input);
  if (!parsed.success) return [{ projectId: null, outcome: "invalid" }];
  const event = parsed.data;
  const intake: RuntimeEvent = { eventId: readQueuedEvent(input)?.timestamp ?? eventId(event), type: kindOf(event.eventType), issueId: event.issue.id };
  const projectId = event.issue.fields?.project?.id;
  const outcomes: ProjectEventOutcome[] = [];
  let moved = false;
  if (projectId) {
    const run = await runProject(deps, projectId, intake, false);
    outcomes.push(run.outcome);
    // An issue the named project has never tracked may have just moved in from another project.
    // The payload is only a hint: the origin re-reads the issue before removing anything.
    moved = event.eventType === "avi:jira:updated:issue" && !run.known;
    if (!moved) return outcomes;
  }
  // Deletions may arrive without fields: route to enabled projects that track the issue.
  for (const candidate of await ProjectRecords.indexed(deps.revisions, deps.installationId)) {
    if (candidate === projectId) continue;
    const tracking = await new ProjectRecords(deps.revisions, deps.installationId, candidate).tracking();
    if (tracking.value.runtime?.issues.some(issue => issue.issueId === intake.issueId)) {
      const routed: RuntimeEvent = moved ? { ...intake, type: "issue_moved" } : intake;
      outcomes.push((await runProject(deps, candidate, routed, false)).outcome);
    }
  }
  return outcomes;
}

/** One explicit review cannot grant provider access to other parked or pending issues. */
export async function runApprovedIssue(deps:ProjectEventDeps,projectId:string,issueId:string,grant:BackgroundGrant){
  await runProject(deps,projectId,null,false,{issueId,grant});
}

async function runProject(deps: ProjectEventDeps, projectId: string, intake: RuntimeEvent | null,
  reconcile: boolean, approved?:{issueId:string;grant:BackgroundGrant}): Promise<{ outcome: ProjectEventOutcome; known: boolean }> {
  const now = deps.now ?? Date.now;
  const deadline = now() + (deps.limits?.maxMs ?? WORK_MS);
  const records = new ProjectRecords(deps.revisions, deps.installationId, projectId);
  const settings = await records.settings(deps.clock, deps.defaultPolicy);
  if (!settings.value.enabled) return { outcome: { projectId, outcome: "ignored" }, known: false };
  const tracking = await records.tracking();
  const known = intake !== null && (tracking.value.runtime?.issues.some(issue => issue.issueId === intake.issueId) ?? false);

  const grant = approved?.grant ?? await deps.backgroundGrant(projectId);
  if (!grant) {
    if (!intake) return { outcome: { projectId, outcome: "parked" }, known };
    const parked: ParkedEvent = { issueId: intake.issueId,
      kind: intake.type === "issue_deleted" || intake.type === "issue_moved" ? "removed" : "changed", token: randomUUID() };
    // Only the new id is ours to add. The merge keeps what is parked now; a list read before a concurrent
    // replay consumed it would bring those events back and replay them twice.
    await records.saveTracking(tracking, { ...tracking.value, parked: [parked] });
    return { outcome: { projectId, outcome: "parked" }, known };
  }

  const guardian = deps.guardian ?? deps.guardianFor?.(projectId,grant);
  const results = guardian
    ? new ProjectResultStore(deps.revisions, { installationId: deps.installationId, area: "project", projectId }) : null;
  // Guardian reporting is best effort: a failed read of the previous versions skips the report, not the analysis.
  const before = results
    ? await results.list().then(rows => new Map(rows.map(r => [r.assessment.issueId, r.resultVersion] as const)), () => null)
    : null;
  // A prior delivery may have committed its result just before running out of time.
  // The persistent Guardian ledger deduplicates decisions and attempts by incident version.
  if (reconcile && guardian && deps.guardianFor && results && before && settings.value.mode==="automatic" && !settings.value.paused) {
    try {
      for(const incident of changedIncidents(deps.installationId,projectId,new Map(),await results.list())){
        if(deadline-now()<40000) break;
        if(incident.ruleOutcome==="ambiguous" && incident.origin==="jira")
          await guardian.submit(incident,()=>deadline-now());
      }
    } catch { console.warn("Docket guardian recovery unavailable"); }
  }
  const cache = await records.cache();
  const runtime = ProjectRuntime.restore({
    installationId: deps.installationId, projectId, jira: grant.jira, interpreter: grant.model?.interpreter ?? deps.interpreter, budget: grant.model?.budget ?? deps.budget,
    modelFor: grant.modelFor ?? (!grant.model && grant.accountId ? projectModels(records, settings.value, grant.accountId, grant.jira, deps.clock, true,
      await snapshots(deps.revisions,deps.installationId,projectId,settings.value.generation)) : undefined),
    clock: deps.clock, store: fencedStore(records, settings.value, deps.clock, { allowRemove: true }),
    ...(deps.signals ? { signals: deps.signals } : {})
  }, runtimeSettings(settings.value), tracking.value.runtime, cache.value);

  // Parked ids are replayed through the same intake; replay ids never collide with Jira ids.
  const consumed = tracking.value.parked.filter(p=>!approved || p.issueId===approved.issueId);
  const replayAt = deps.clock();
  consumed.forEach((p, i) => runtime.handleEvent({
    eventId: `parked:${replayAt}:${i}:${p.issueId}`, issueId: p.issueId,
    type: p.kind === "removed" ? "issue_deleted" : "issue_updated"
  }));
  let outcome: "processed" | "duplicate" = "processed";
  if (intake && runtime.handleEvent(intake) === "duplicate") outcome = "duplicate";
  if (outcome === "duplicate" && consumed.length === 0) return { outcome: { projectId, outcome }, known };

  await runtime.settle();
  const until = () => now() >= deadline;
  const listing = reconcile ? await runtime.reconcile({ maxPages: deps.limits?.maxPages ?? 20, until }) : null;
  // Keep live event processing bounded even when Guardian is disabled.
  const max = deps.limits?.maxAnalyses ?? (intake && deps.guardianFor ? 1 : 50);
  if(approved) await runtime.analyzeNow(approved.issueId);
  const attempts = approved ? 1 : await runtime.runPendingBatch({ max, until });
  // A commit that lost a storage race to a concurrent invocation is re-queued; retry it once here.
  // Not after a stop fence: pause, disable or a new policy since the start means no more work here.
  let retryLimit = 0;
  if (!approved && attempts < max && !until() && runtime.pendingIssueIds().length > 0) {
    const live = (await records.settings(deps.clock, deps.defaultPolicy)).value;
    if (live.enabled && !live.paused && live.generation === settings.value.generation) {
      retryLimit = Math.min(RETRY_PASS, max - attempts);
      await runtime.runPending({ max: retryLimit, until });
    }
  }

  const next = runtime.exportRecord();
  const remaining=approved ? tracking.value.parked.filter(p=>p.issueId!==approved.issueId) : [];
  await records.saveTracking(tracking, { runtime: next, parked: remaining }, consumed);
  await records.saveCache(cache, runtime.interpretations(), next.issues.map(i => i.issueId));
  const previous = tracking.value.runtime?.discovery;
  const advanced = listing === "partial" && !settings.value.paused && (
    next.discovery.checkingRemovals
      ? !previous?.checkingRemovals || next.discovery.passSeen.length > previous.passSeen.length
      : next.discovery.cursor !== null && next.discovery.cursor !== previous?.cursor
  );
  deps.observe?.({ projectId, attempts, retryLimit, pending: runtime.pendingIssueIds().length,
    ...(advanced ? { listingAdvanced: true } : {}) });
  if (guardian && results && before && !until()) {
    try {
      for (const incident of changedIncidents(deps.installationId, projectId, before, await results.list())) {
        if (until()) break;
        await guardian.submit(incident, () => deadline - now());
      }
    } catch { /* Analysis is already committed; Guardian reporting is best effort and never retried here. */ }
  }
  return { outcome: { projectId, outcome }, known };
}
