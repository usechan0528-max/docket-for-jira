import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { SafetyGate } from "../../domain/actions/index.js";
import type { GuardianPolicyStore } from "../../domain/guardian/store.js";
import { createSafetyGate, type ActionTargetResolver } from "../../domain/integration/actions.js";
import {
  admit, emergencyActive, handleSafetyControl, handleSafetyList, handleUsageGet, initialControlState,
  type Admission, type Area, type CallerContext, type ControlBudgetPort, type ControlData, type ControlPolicyPort,
  type ControlState, type ControlStore, type ControlTarget, type DirectoryPort, type ExecutionPort, type HandlerResult,
  type IncidentAccessPort, type IncidentItem, type IncidentPort, type SafetyListData, type UsagePort, type UsageView,
  type WorkItem
} from "../../domain/safety-center/index.js";
import type { RevisionStore, Scope } from "../storage.js";
import type { RunService } from "../worker.js";
import {
  command, fail, guarded, ids, ok, FIRST_INTEGRATION_GATES, type Caller, type HostCode, type HostResult,
  type PermissionPort, type ReleaseGates
} from "./common.js";

/* ------------------------------------------------------------------ persistence */

const executionScope = (installationId: string): Scope => ({ installationId, area: "execution" });
const CONTROLS = "safety-controls";
const replayResource = (key: string) => "safety-replay:" + createHash("sha256").update(key).digest("hex");

class Rejected extends Error {}

/**
 * Safety Center control state over the Track A RevisionStore (one installation row, CAS on
 * the domain revision). Replays are stored one row per idempotency key so they never grow
 * the control row.
 */
export function revisionControlStore(store: RevisionStore): ControlStore {
  return {
    async get(installationId) {
      const row = await store.read<ControlState>(executionScope(installationId), CONTROLS);
      return row ? structuredClone(row.value) : initialControlState(installationId);
    },
    async put(state, expectedRevision) {
      try {
        return await store.transition<ControlState, boolean>(executionScope(state.installationId), CONTROLS,
          initialControlState(state.installationId), current => {
            if (current.revision !== expectedRevision) throw new Rejected();
            return { state: structuredClone(state), result: true };
          });
      } catch (cause) {
        if (cause instanceof Rejected || (cause instanceof Error && cause.message === "VERSION_CONFLICT")) return false;
        throw cause;
      }
    },
    async getReplay(key) {
      const installationId = installationOfReplay(key);
      if (!installationId) return undefined;
      const row = await store.read<{ signature: string; data: unknown } | null>(executionScope(installationId),
        replayResource(key));
      return row?.value ?? undefined;
    },
    async putReplay(key, value) {
      const installationId = installationOfReplay(key);
      if (!installationId) throw Error("INVALID_INPUT");
      await store.transition<{ signature: string; data: unknown } | null, void>(executionScope(installationId),
        replayResource(key), null, current => ({ state: current ?? structuredClone(value), result: undefined }));
    }
  };
}

/** Domain replay keys are JSON arrays that start with the installation id. */
function installationOfReplay(key: string): string | null {
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].trim() ? parsed[0] : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ gates for other hosts */

/** Scope of the work behind a Jira action (agent, team, task), when the action came from agent work. */
export type WorkScope = Pick<WorkItem, "area" | "teamId" | "agentId" | "taskId">;

/**
 * SafetyGate for the Jira actions host. Emergency Stop and a stopped project area always
 * block (createSafetyGate). When the action belongs to agent work, a stopped or terminated
 * agent, team or task, or the owner's stopped personal area, also blocks. Fails closed.
 */
export function safetyGateFrom(store: RevisionStore, resolver: ActionTargetResolver,
                               workOf?: (input: Parameters<SafetyGate["admit"]>[0]) => Promise<WorkScope | null>): SafetyGate {
  const controls = revisionControlStore(store);
  const base = createSafetyGate({ controls, resolver });
  return {
    async admit(input) {
      const first = await base.admit(input);
      if (!first.ok || !workOf) return first;
      const work = await workOf(input);
      if (!work) return first;
      const verdict = await scopeAdmission(store).admit(input.installationId, work, Date.parse(input.at));
      return verdict.ok ? first : { ok: false, code: "STOPPED" };
    }
  };
}

/** Admission check by installation, area, team, agent and task scope (P16 checkpoints). */
export function scopeAdmission(store: RevisionStore) {
  const controls = revisionControlStore(store);
  return {
    async admit(installationId: string, work: WorkScope, enqueuedAt: number): Promise<Admission> {
      if (work.area.installationId !== installationId || !Number.isFinite(enqueuedAt)) return { ok: false, reason: "STOPPED" };
      return admit(await controls.get(installationId), { ...work, enqueuedAt });
    }
  };
}

/* ------------------------------------------------------------------ ports */

/** Fresh installation-level role. Never cached across calls. */
export interface AdminPort {
  jiraAdmin(accountId: string): Promise<boolean>;
}

/** The run ledger's Emergency Stop epochs (Track A RunService). */
export interface EmergencyPort {
  status(installationId: string): Promise<{ stopped: boolean; stopEpoch: number }>;
  stop(installationId: string, expectedEpoch: number): Promise<{ stopped: boolean; stopEpoch: number }>;
  resume(installationId: string, expectedEpoch: number): Promise<{ stopped: boolean; stopEpoch: number }>;
}

/** Adapter over RunService. RunService applies its own ManagementAuthority on every call. */
export function emergencyPortFrom(runFor: (installationId: string) => Pick<RunService, "safetyStatus" | "emergencyStop" | "resume">):
    EmergencyPort {
  return {
    status: installationId => runFor(installationId).safetyStatus(),
    stop: (installationId, epoch) => runFor(installationId).emergencyStop(epoch),
    resume: (installationId, epoch) => runFor(installationId).resume(epoch)
  };
}

export interface SafetyHostDeps {
  store: RevisionStore;
  permissions: PermissionPort;
  admins: AdminPort;
  emergency: EmergencyPort;
  execution: ExecutionPort;
  directory: DirectoryPort;
  policy: ControlPolicyPort;
  budget: ControlBudgetPort;
  incidents: IncidentPort;
  incidentAccess: IncidentAccessPort;
  usage: UsagePort;
  guardianPolicies?: GuardianPolicyStore;
  gates?: ReleaseGates;
  clock: { now(): number };
}

/* ------------------------------------------------------------------ payload */

const view = z.enum(["personal", "admin"]);
const projectIds = z.array(z.string().regex(/^[1-9]\d{0,254}$/)).max(50).optional();
const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("installation") }),
  z.object({ kind: z.literal("project"), projectId: z.string().regex(/^[1-9]\d{0,254}$/) }),
  // A personal area is always the caller's own; no owner is accepted from the client.
  z.object({ kind: z.literal("personal") }),
  z.object({ kind: z.literal("team"), teamId: ids.id }),
  z.object({ kind: z.literal("agent"), agentId: ids.id }),
  z.object({ kind: z.literal("task"), taskId: ids.id })
]);
const payloadSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("overview"), view, projectIds }),
  z.object({ action: z.literal("incident"), view, incidentId: ids.id, projectIds }),
  z.object({ action: z.literal("usage"), view, projectIds }),
  z.object({
    action: z.literal("control"), idempotencyKey: ids.key, expectedVersion: ids.version.optional(), target,
    command: z.enum(["pause", "resume", "terminate", "emergency_stop", "emergency_resume"])
  })
]);
type SafetyPayload = z.infer<typeof payloadSchema>;

/* ------------------------------------------------------------------ views */

export type Known<T> = T | "unknown";

/** Usage with unknown values marked explicitly rather than reported as zero. */
export interface UsageDisplay extends UsageView {
  known: Record<"day" | "week" | "month", {
    estimated: Known<number>;
    billed: Known<number>;
    /** True when some calls in the period are unmeasured or unconfirmed. */
    partial: boolean;
  }> & {
    unitPrice: Known<UsageView["prices"]>;
    forecast: Known<number>;
  };
}

export interface GuardianEffect {
  effectiveMode: "off" | null;
  reason: "first_integration_pending" | null;
}

export type SafetyOverview = SafetyListData & { guardian: GuardianEffect };
export type SafetyHostData = SafetyOverview | IncidentItem | UsageDisplay | ControlData;

function presentUsage(v: UsageView): UsageDisplay {
  const period = (p: UsageView["periods"]["day"]) => {
    return {
      estimated: p.cost.unmeasuredCalls > 0 && p.cost.estimated === 0 ? "unknown" as const : p.cost.estimated,
      billed: p.cost.unconfirmedCalls > 0 && p.cost.confirmed === 0 ? "unknown" as const : p.cost.confirmed,
      partial: p.cost.unmeasuredCalls > 0 || p.cost.unconfirmedCalls > 0
    };
  };
  return {
    ...v,
    known: {
      day: period(v.periods.day), week: period(v.periods.week), month: period(v.periods.month),
      unitPrice: v.prices.length === 0 ? "unknown" : v.prices,
      forecast: v.forecast.monthEnd === null ? "unknown" : v.forecast.monthEnd
    }
  };
}

/* ------------------------------------------------------------------ host */

const CODES: Record<string, HostCode> = {
  INVALID_INPUT: "INVALID_INPUT", NOT_AVAILABLE: "NOT_AVAILABLE", VERSION_CONFLICT: "VERSION_CONFLICT",
  APPROVAL_REQUIRED: "APPROVAL_REQUIRED", BUDGET_HELD: "BUDGET_HELD", STOPPED: "STOPPED",
  SOURCE_INCOMPLETE: "NOT_AVAILABLE", WRITE_UNKNOWN: "RESULT_UNKNOWN"
};

function fromDomain<T>(result: HandlerResult<T>): HostResult<T> {
  if (result.ok) return ok(result.data);
  if (result.code === "INVALID_INPUT" && result.safeMessage.includes("already used")) return fail("IDEMPOTENCY_CONFLICT");
  return fail(CODES[result.code] ?? "NOT_AVAILABLE");
}

/** Projects the caller administers right now, from a bounded candidate set. */
async function adminProjects(deps: SafetyHostDeps, caller: Caller, candidates: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const projectId of [...new Set(candidates)].sort()) {
    const grant = await deps.permissions.project(caller.accountId, projectId);
    if (grant?.admin === true && grant.browse === true) out.push(projectId);
  }
  return out;
}

async function contextFor(deps: SafetyHostDeps, caller: Caller, candidates: readonly string[],
                          withJiraAdmin: boolean): Promise<CallerContext> {
  return {
    installationId: caller.installationId,
    accountId: caller.accountId,
    jiraAdmin: withJiraAdmin ? (await deps.admins.jiraAdmin(caller.accountId)) === true : false,
    projectAdminOf: await adminProjects(deps, caller, candidates)
  };
}

function candidatesOf(caller: Caller, extra: readonly string[] | undefined): string[] {
  return [...(caller.projectId ? [caller.projectId] : []), ...(extra ?? [])];
}

/** The area a control target lives in, resolved on the server. */
function areaOfTarget(deps: SafetyHostDeps, caller: Caller, t: z.infer<typeof target>): Area | null {
  switch (t.kind) {
    case "installation": return null;
    case "project": return { installationId: caller.installationId, kind: "project", projectId: t.projectId };
    case "personal": return { installationId: caller.installationId, kind: "personal", ownerAccountId: caller.accountId };
    case "team": return safe(() => deps.directory.teamArea(t.teamId));
    case "agent": return safe(() => deps.directory.agentArea(t.agentId));
    case "task": return safe(() => deps.execution.openWork(caller.installationId).find(w => w.taskId === t.taskId)?.area ?? null);
  }
}

function safe<T>(read: () => T | null): T | null {
  try { return read(); } catch { return null; }
}

function domainTarget(caller: Caller, t: z.infer<typeof target>): ControlTarget {
  switch (t.kind) {
    case "installation": return { kind: "installation" };
    case "project": return { kind: "area", area: { installationId: caller.installationId, kind: "project", projectId: t.projectId } };
    case "personal": return { kind: "area", area: { installationId: caller.installationId, kind: "personal", ownerAccountId: caller.accountId } };
    case "team": return { kind: "team", teamId: t.teamId };
    case "agent": return { kind: "agent", agentId: t.agentId };
    case "task": return { kind: "task", taskId: t.taskId };
  }
}

const guardianEffect = (gates: ReleaseGates | undefined): GuardianEffect =>
  (gates ?? FIRST_INTEGRATION_GATES).guardian ? { effectiveMode: null, reason: null }
    : { effectiveMode: "off", reason: "first_integration_pending" };

/**
 * Safety Center resolver host: personal controls, the Jira administrator's Emergency Stop,
 * incidents with their cause path, Guardian policy for existing and new teams, and usage.
 * Roles are read fresh on every call; nothing from the payload grants authority.
 */
export function safetyHost(deps: SafetyHostDeps, caller: Caller, payload: unknown): Promise<HostResult<SafetyHostData>> {
  return guarded<SafetyHostData>(async () => {
    const input = command(payloadSchema, payload);
    if (!input) return fail("INVALID_INPUT");
    switch (input.action) {
      case "overview": return overview(deps, caller, input);
      case "incident": return incident(deps, caller, input);
      case "usage": return usage(deps, caller, input);
      case "control": return control(deps, caller, input);
    }
  });
}

type Of<A extends SafetyPayload["action"]> = Extract<SafetyPayload, { action: A }>;

async function listDeps(deps: SafetyHostDeps) {
  return {
    store: revisionControlStore(deps.store), incidents: deps.incidents, access: deps.incidentAccess, clock: deps.clock,
    ...(deps.guardianPolicies ? { guardianPolicies: deps.guardianPolicies } : {})
  };
}

async function overview(deps: SafetyHostDeps, caller: Caller, input: Of<"overview">): Promise<HostResult<SafetyOverview>> {
  const ctx = await contextFor(deps, caller, input.view === "admin" ? candidatesOf(caller, input.projectIds) : [],
    input.view === "admin");
  const result = fromDomain(await handleSafetyList(ctx, { requestId: randomUUID(), view: input.view }, await listDeps(deps)));
  return result.ok ? ok({ ...result.data, guardian: guardianEffect(deps.gates) }) : result;
}

async function incident(deps: SafetyHostDeps, caller: Caller, input: Of<"incident">): Promise<HostResult<IncidentItem>> {
  const ctx = await contextFor(deps, caller, input.view === "admin" ? candidatesOf(caller, input.projectIds) : [],
    input.view === "admin");
  const result = fromDomain(await handleSafetyList(ctx, { requestId: randomUUID(), view: input.view }, await listDeps(deps)));
  if (!result.ok) return result;
  const found = result.data.incidents.find(i => i.incidentId === input.incidentId);
  return found ? ok(found) : fail("NOT_AVAILABLE");
}

async function usage(deps: SafetyHostDeps, caller: Caller, input: Of<"usage">): Promise<HostResult<UsageDisplay>> {
  const ctx = await contextFor(deps, caller, input.view === "admin" ? candidatesOf(caller, input.projectIds) : [],
    input.view === "admin");
  const result = fromDomain(await handleUsageGet(ctx, { requestId: randomUUID(), view: input.view },
    { usage: deps.usage, clock: deps.clock }));
  return result.ok ? ok(presentUsage(result.data)) : result;
}

async function control(deps: SafetyHostDeps, caller: Caller, input: Of<"control">): Promise<HostResult<ControlData>> {
  const installation = input.target.kind === "installation";
  const area = areaOfTarget(deps, caller, input.target);
  if (!installation && !area) return fail("NOT_AVAILABLE");
  const ctx = await contextFor(deps, caller, area?.kind === "project" ? [area.projectId] : [], installation);
  const controls = revisionControlStore(deps.store);
  const result = fromDomain(await handleSafetyControl(ctx, {
    requestId: randomUUID(), idempotencyKey: input.idempotencyKey, targetRef: domainTarget(caller, input.target),
    ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    input: { command: input.command }
  }, { store: controls, execution: deps.execution, directory: deps.directory, policy: deps.policy, budget: deps.budget,
    clock: deps.clock }));
  if (!result.ok || !installation) return result;
  // The control state is the record of truth. The run ledger follows it, so a replayed
  // request can never undo a newer stop or resume by someone else.
  try {
    await syncRunLedger(deps, caller.installationId, emergencyActive(await controls.get(caller.installationId)));
  } catch {
    return fail("RESULT_UNKNOWN");
  }
  return result;
}

async function syncRunLedger(deps: SafetyHostDeps, installationId: string, stopped: boolean) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const status = await deps.emergency.status(installationId);
    if (status.stopped === stopped) return;
    try {
      // Resume moves the epoch forward; work fenced by the old epoch is never replayed.
      await (stopped ? deps.emergency.stop(installationId, status.stopEpoch) : deps.emergency.resume(installationId, status.stopEpoch));
      return;
    } catch (cause) {
      if (!(cause instanceof Error && cause.message === "VERSION_CONFLICT") || attempt === 1) throw cause;
    }
  }
}

/** Current control state for internal callers (Guardian, run admission). */
export function readControls(store: RevisionStore, installationId: string): Promise<ControlState> {
  return revisionControlStore(store).get(installationId);
}
