import { isRecord } from "../guardian/policy.js";
import type { GuardianPolicyStore } from "../guardian/store.js";
import { failure, type Clock, type GuardianMode } from "../guardian/types.js";
import { emergencyActive, enclosingTargets, inScope, scopeKey } from "./controls.js";
import { incidentView, type IncidentCounts, type IncidentItem } from "./incidents.js";
import { buildUsageView, type UsageView } from "./usage.js";
import type {
  Area, CallerContext, ControlBudgetPort, ControlCommand, ControlPolicyPort, ControlStore, ControlTarget,
  DirectoryPort, ExecutionPort, HandlerResult, IncidentAccessPort, IncidentPort, Reconciliation, ScopeControl,
  UsagePort, WorkItem
} from "./types.js";

const UNAVAILABLE = "This item is not available.";
const STOP_COMMANDS: readonly ControlCommand[] = ["pause", "terminate", "emergency_stop"];

export interface ControlDeps {
  store: ControlStore;
  execution: ExecutionPort;
  directory: DirectoryPort;
  policy: ControlPolicyPort;
  budget: ControlBudgetPort;
  clock: Clock;
}

export interface ControlData {
  target: ControlTarget;
  version: number;
  state: "Active" | "Paused" | "Stopped" | "Terminated";
  stopEpoch: number;
  reconciliation: Reconciliation[];
  /** Work open at the stop that the resume did not restart; it needs explicit resubmission. */
  notReplayed: string[];
  resubmitted: string | null;
}

function adminOf(ctx: CallerContext, area: Area | null): boolean {
  if (!area || area.installationId !== ctx.installationId) return false;
  return area.kind === "project" ? ctx.projectAdminOf.includes(area.projectId) : area.ownerAccountId === ctx.accountId;
}

const id = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 255;

function parseTarget(ctx: CallerContext, raw: unknown): ControlTarget | null {
  if (!isRecord(raw)) return null;
  switch (raw.kind) {
    case "installation": return { kind: "installation" };
    case "task": return id(raw.taskId) ? { kind: "task", taskId: raw.taskId } : null;
    case "agent": return id(raw.agentId) ? { kind: "agent", agentId: raw.agentId } : null;
    case "team": return id(raw.teamId) ? { kind: "team", teamId: raw.teamId } : null;
    case "area": {
      // The installation is always the caller's; a client-supplied one is ignored.
      const area = raw.area;
      if (!isRecord(area)) return null;
      if (area.kind === "project" && id(area.projectId)) {
        return { kind: "area", area: { installationId: ctx.installationId, kind: "project", projectId: area.projectId } };
      }
      if (area.kind === "personal" && id(area.ownerAccountId)) {
        return { kind: "area", area: { installationId: ctx.installationId, kind: "personal", ownerAccountId: area.ownerAccountId } };
      }
      return null;
    }
    default: return null;
  }
}

/**
 * safety.control: pause, resume or terminate a task, agent, team or admin area, and the
 * Jira administrator's Emergency Stop. Authority is derived from the server context and
 * the run engine's records, never from the payload. Every stop attempts cancellation of
 * in-flight calls and reports billing and external effects for reconciliation. A resume
 * rechecks current policy, budget and approval, and never replays the previous queue.
 */
export async function handleSafetyControl(ctx: CallerContext, payload: unknown, deps: ControlDeps):
    Promise<HandlerResult<ControlData>> {
  const requestId = isRecord(payload) && typeof payload.requestId === "string" ? payload.requestId : "";
  if (!isRecord(payload) || !requestId.trim()) return failure("INVALID_INPUT", requestId, "Request is incomplete.");
  const { idempotencyKey, expectedVersion, input } = payload;
  const target = parseTarget(ctx, payload.targetRef);
  const command = isRecord(input) ? input.command : undefined;
  if (!id(idempotencyKey) || !target || typeof command !== "string"
    || (expectedVersion !== undefined && !(Number.isSafeInteger(expectedVersion) && (expectedVersion as number) >= 0))) {
    return failure("INVALID_INPUT", requestId, "Request is incomplete.");
  }
  const installationScope = target.kind === "installation";
  const allowed: readonly string[] = installationScope ? ["emergency_stop", "emergency_resume"] : ["pause", "resume", "terminate"];
  if (!allowed.includes(command)) return failure("INVALID_INPUT", requestId, "This command does not apply to the target.");
  const cmd = command as ControlCommand;

  const { execution, directory, store, clock } = deps;
  const open = execution.openWork(ctx.installationId).filter(w => w.area.installationId === ctx.installationId);
  let area: Area | null = null;
  let task: WorkItem | undefined;
  let authorised = false;
  switch (target.kind) {
    case "installation": authorised = ctx.jiraAdmin === true; break;
    case "area": area = target.area; authorised = adminOf(ctx, area); break;
    case "team": area = directory.teamArea(target.teamId); authorised = adminOf(ctx, area); break;
    case "agent": area = directory.agentArea(target.agentId); authorised = adminOf(ctx, area); break;
    case "task":
      task = open.find(w => w.taskId === target.taskId);
      area = task?.area ?? null;
      authorised = !!task && (task.ownerAccountId === ctx.accountId || adminOf(ctx, area));
      break;
  }
  if (!authorised) return failure("NOT_AVAILABLE", requestId, UNAVAILABLE);

  const replayKey = JSON.stringify([ctx.installationId, ctx.accountId, "safety.control", idempotencyKey]);
  const signature = JSON.stringify([target, expectedVersion ?? null, cmd]);
  const replay = await store.getReplay(replayKey);
  if (replay) {
    if (replay.signature !== signature) {
      return failure("INVALID_INPUT", requestId, "This request key was already used with different content.");
    }
    return { ok: true, data: replay.data as ControlData };
  }

  const state = await store.get(ctx.installationId);
  const key = scopeKey(target);
  const current = state.scopes[key];
  const version = current?.version ?? 0;
  if (expectedVersion !== undefined && expectedVersion !== version) return conflict(requestId);
  if (current?.state === "terminated") return failure("INVALID_INPUT", requestId, "This task has ended.");
  const now = clock.now();
  const affected = open.filter(w => inScope(target, w)).sort((a, b) => (a.taskId < b.taskId ? -1 : 1));

  let next: ScopeControl;
  let reconciliation: Reconciliation[] = [];
  let notReplayed: string[] = [];
  let resubmitted: string | null = null;
  if (STOP_COMMANDS.includes(cmd)) {
    reconciliation = cancelInFlight(affected, deps);
    const final = cmd === "terminate" && target.kind === "task";
    next = {
      target, version: version + 1, stoppedAt: now, changedAt: now, changedBy: ctx.accountId,
      state: final ? "terminated" : cmd === "terminate" ? "active" : "paused"
    };
  } else {
    // A narrower resume cannot bypass a stop of an enclosing scope.
    const enclosing = installationScope ? [] : enclosingFor(target, area, task).filter(t => scopeKey(t) !== key);
    if (enclosing.some(t => state.scopes[scopeKey(t)]?.state === "paused")) {
      return failure("STOPPED", requestId, "An enclosing scope is stopped.", false);
    }
    if (current?.state !== "paused") return failure("INVALID_INPUT", requestId, "This target is not paused.");
    if (task?.approval && task.approval.expiresAt <= now) {
      return failure("APPROVAL_REQUIRED", requestId, "The approval expired. Request a new approval before resuming.");
    }
    const policy = deps.policy.allows(task ?? null);
    if (!policy.ok) {
      return failure("APPROVAL_REQUIRED", requestId, "Current policy no longer allows this. Review it again before resuming.");
    }
    const budget = deps.budget.canResume(task ?? null);
    if (!budget.ok) return failure("BUDGET_HELD", requestId, "Budget is not available. Adjust the limit before resuming.");
    next = { ...current, target, version: version + 1, state: "active", changedAt: now, changedBy: ctx.accountId };
    if (task) resubmitted = task.taskId;
    else notReplayed = affected.map(w => w.taskId);
  }

  const updated = { ...state, revision: state.revision + 1, stopEpoch: state.stopEpoch + 1,
    scopes: { ...state.scopes, [key]: next } };
  if (!await store.put(updated, state.revision)) return conflict(requestId);
  if (resubmitted) execution.resubmit(resubmitted, now);

  const data: ControlData = {
    target, version: next.version, stopEpoch: updated.stopEpoch, reconciliation, notReplayed, resubmitted,
    state: next.state === "terminated" ? "Terminated" : next.state === "active" ? "Active"
      : installationScope ? "Stopped" : "Paused"
  };
  await store.putReplay(replayKey, { signature, data });
  return { ok: true, data };
}

function enclosingFor(target: ControlTarget, area: Area | null, task: WorkItem | undefined): ControlTarget[] {
  if (task) return enclosingTargets(task);
  const install: ControlTarget = { kind: "installation" };
  if (target.kind === "area" || !area) return [install];
  return [install, { kind: "area", area }];
}

function cancelInFlight(affected: readonly WorkItem[], deps: ControlDeps): Reconciliation[] {
  const calls = affected.filter(w => w.inFlight).map(w => ({ work: w, call: w.inFlight! }));
  if (calls.length === 0) return [];
  let results: Record<string, "cancelled" | "completed" | "unknown"> = {};
  try {
    results = deps.execution.cancel(calls.map(c => c.call.callId));
  } catch {
    results = {};
  }
  return calls.map(({ work, call }) => {
    let billing: Reconciliation["billing"];
    try {
      billing = deps.budget.billingStatus(call.callId);
    } catch {
      billing = "unknown";
    }
    return {
      callId: call.callId, taskId: work.taskId, cancellation: results[call.callId] ?? "unknown", billing,
      externalEffect: call.kind === "write" || call.kind === "notify" ? "check_jira" : "none"
    } satisfies Reconciliation;
  }).sort((a, b) => (a.callId < b.callId ? -1 : 1));
}

function conflict(requestId: string): HandlerResult<never> {
  return failure("VERSION_CONFLICT", requestId, "The control state changed. Reload and try again.", true);
}

export interface SafetyListData {
  view: "personal" | "admin";
  asOf: string;
  emergency: { active: boolean; since: string | null };
  incidents: IncidentItem[];
  counts: IncidentCounts;
  controls: { target: ControlTarget; state: ScopeControl["state"]; version: number; changedAt: string }[];
  policy: { level: "installation" | "project" | "personal"; area: Area | null; version: string; mode: GuardianMode;
    appliesTo: "all existing and new teams" }[];
}

/**
 * Safety Center overview. The personal view covers the caller's own area; the admin view
 * covers project areas the caller administers (all projects for a Jira administrator)
 * and never exposes personal-area details.
 */
export async function handleSafetyList(ctx: CallerContext, payload: unknown, deps: {
  store: ControlStore; incidents: IncidentPort; access: IncidentAccessPort; guardianPolicies?: GuardianPolicyStore;
  clock?: Clock;
}): Promise<HandlerResult<SafetyListData>> {
  const requestId = isRecord(payload) && typeof payload.requestId === "string" ? payload.requestId : "";
  if (!isRecord(payload) || !requestId.trim() || (payload.view !== "personal" && payload.view !== "admin")) {
    return failure("INVALID_INPUT", requestId, "Request is incomplete.");
  }
  const view = payload.view;
  if (view === "admin" && ctx.jiraAdmin !== true && ctx.projectAdminOf.length === 0) {
    return failure("NOT_AVAILABLE", requestId, UNAVAILABLE);
  }
  const visible = (area: Area) => area.installationId === ctx.installationId && (view === "personal"
    ? area.kind === "personal" && area.ownerAccountId === ctx.accountId
    : area.kind === "project" && (ctx.jiraAdmin === true || ctx.projectAdminOf.includes(area.projectId)));

  const state = await deps.store.get(ctx.installationId);
  const { items, counts } = incidentView(ctx, deps.incidents.list(ctx.installationId), visible, deps.access);
  const install = state.scopes[scopeKey({ kind: "installation" })];
  const controls = Object.values(state.scopes)
    .filter(s => s.target.kind === "installation" ? view === "admin" && ctx.jiraAdmin === true
      : s.target.kind === "area" ? visible(s.target.area) : false)
    .map(s => ({ target: structuredClone(s.target), state: s.state, version: s.version,
      changedAt: new Date(s.changedAt).toISOString() }));

  const policy: SafetyListData["policy"] = [];
  if (deps.guardianPolicies) {
    const appliesTo = "all existing and new teams" as const;
    if (view === "personal") {
      const area: Area = { installationId: ctx.installationId, kind: "personal", ownerAccountId: ctx.accountId };
      const effective = await deps.guardianPolicies.effective(area);
      policy.push({ level: "personal", area, version: effective.version, mode: effective.mode, appliesTo });
    } else {
      if (ctx.jiraAdmin === true) {
        const installation = await deps.guardianPolicies.getInstallation(ctx.installationId);
        policy.push({ level: "installation", area: null, version: "i" + installation.version,
          mode: installation.settings.mode, appliesTo });
      }
      for (const projectId of [...ctx.projectAdminOf].sort()) {
        const area: Area = { installationId: ctx.installationId, kind: "project", projectId };
        const effective = await deps.guardianPolicies.effective(area);
        policy.push({ level: "project", area, version: effective.version, mode: effective.mode, appliesTo });
      }
    }
  }
  const now = deps.clock?.now() ?? Date.now();
  return { ok: true, data: {
    view, asOf: new Date(now).toISOString(),
    emergency: { active: emergencyActive(state), since: install?.state === "paused" ? new Date(install.changedAt).toISOString() : null },
    incidents: items, counts, controls, policy
  } };
}

/**
 * usage.get. Personal view: the caller's own area and limits. Admin view: the projects the
 * caller administers, or the whole installation for a Jira administrator, with personal
 * areas aggregated and no task-level rows.
 */
export async function handleUsageGet(ctx: CallerContext, payload: unknown, deps: { usage: UsagePort; clock: Clock }):
    Promise<HandlerResult<UsageView>> {
  const requestId = isRecord(payload) && typeof payload.requestId === "string" ? payload.requestId : "";
  if (!isRecord(payload) || !requestId.trim() || (payload.view !== "personal" && payload.view !== "admin")) {
    return failure("INVALID_INPUT", requestId, "Request is incomplete.");
  }
  const view = payload.view;
  if (view === "admin" && ctx.jiraAdmin !== true && ctx.projectAdminOf.length === 0) {
    return failure("NOT_AVAILABLE", requestId, UNAVAILABLE);
  }
  const { usage } = deps;
  const all = usage.entries(ctx.installationId).filter(e => e.area.installationId === ctx.installationId);
  const own = "personal:" + ctx.accountId;
  const projects = new Set(ctx.projectAdminOf);
  const entries = view === "personal"
    ? all.filter(e => e.area.kind === "personal" && e.area.ownerAccountId === ctx.accountId)
    : ctx.jiraAdmin === true ? all
      : all.filter(e => e.area.kind === "project" && projects.has(e.area.projectId));
  const limits = usage.limits(ctx.installationId).filter(l => view === "personal" ? l.scope === own
    : ctx.jiraAdmin === true ? !l.scope.startsWith("personal:")
      : l.scope.startsWith("project:") && projects.has(l.scope.slice(8)));
  return { ok: true, data: buildUsageView({
    entries, limits, prices: usage.prices(ctx.installationId), currency: usage.currency, now: deps.clock.now(),
    byArea: view === "admin"
  }) };
}
