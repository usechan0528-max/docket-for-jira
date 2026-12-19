import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  Guardian, areaKey, triage, handleGuardianConfigure, resolvePolicy, type Area, type CallerContext, type ConfigureData,
  type EffectiveGuardianPolicy, type GuardianAccessPort, type GuardianBudgetPort, type GuardianDecision,
  type GuardianHealth, type GuardianMode, type GuardianOverride, type GuardianPolicyStore, type GuardianRecord,
  type GuardianResult, type GuardianReviewer, type GuardianStore, type GuardianSummary, type HandlerResult,
  type IncidentEvent, type InstallationGuardianPolicy, type SafetyEnginePort
} from "../../domain/guardian/index.js";
import { admit, enclosingTargets, scopeKey, initialControlState, stopCheck, type ControlState } from "../../domain/safety-center/index.js";
import type { RevisionStore, Scope } from "../storage.js";
import {
  command, fail, guarded, ids, ok, type Caller, type HostCode, type HostResult, type PermissionPort, type ReleaseGates
} from "./common.js";
import { readControls, type AdminPort } from "./safety.js";

/* ------------------------------------------------------------------ persistence */

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const executionScope = (installationId: string): Scope => ({ installationId, area: "execution" });
function areaScope(area: Area): Scope {
  return area.kind === "project"
    ? { installationId: area.installationId, area: "project", projectId: area.projectId }
    : { installationId: area.installationId, area: "personal", ownerId: area.ownerAccountId };
}
const MAX_RECORDS = 500;

class Rejected extends Error {}

async function cas<T>(store: RevisionStore, scope: Scope, resource: string, initial: T,
                      check: (current: T) => boolean, next: T): Promise<boolean> {
  try {
    return await store.transition<T, boolean>(scope, resource, initial, current => {
      if (!check(current)) throw new Rejected();
      return { state: structuredClone(next), result: true };
    });
  } catch (cause) {
    if (cause instanceof Rejected || (cause instanceof Error && cause.message === "VERSION_CONFLICT")) return false;
    throw cause;
  }
}

/**
 * Guardian memory over the RevisionStore, isolated per area. Each decision and each attempt
 * counter is its own row, so the per-version review limit survives restarts and other hosts.
 */
export function revisionGuardianStore(store: RevisionStore, installationId: string): GuardianStore {
  const healthy: GuardianHealth = { consecutiveFailures: 0, isolated: false, isolatedAt: null };
  return {
    async acquireSlot(callId,limit) {
      const scope=executionScope(installationId);
      const key="guardian-running:v1";
      const id=digest(callId);
      const token=randomUUID();
      type Slot={id:string;token:string;limit:number};
      if(!Number.isSafeInteger(limit) || limit<1) return null;
      try {
        await store.transition<Slot[],void>(scope,key,[],slots=>{
          if(slots.length>=limit || slots.some(s=>s.id===id || slots.length>=s.limit)) throw new Rejected();
          return {state:[...slots,{id,token,limit}],result:undefined};
        });
      } catch { return null; }
      // A lost worker leaves a held slot for operator reconciliation. Never assume a timed-out call ended.
      return ()=>store.transition<Slot[],void>(scope,key,[],slots=>({
        state:slots.filter(s=>s.token!==token),result:undefined
      }));
    },
    async getDecision(area, key) {
      return (await store.read<GuardianDecision>(areaScope(area), "guardian-decision:" + digest(key)))?.value;
    },
    async putDecision(area, key, decision) {
      await store.transition<GuardianDecision | null, void>(areaScope(area), "guardian-decision:" + digest(key), null,
        current => ({ state: current ?? structuredClone(decision), result: undefined }));
    },
    async attempts(area, incidentId, version, trigger) {
      return (await store.read<number>(areaScope(area), "guardian-attempt:" + digest([incidentId, version, trigger])))?.value ?? 0;
    },
    async addAttempt(area, incidentId, version, trigger) {
      await store.transition<number, void>(areaScope(area), "guardian-attempt:" + digest([incidentId, version, trigger]), 0,
        current => {
          if(current!==0) throw new Rejected();
          return {state:1,result:undefined};
        });
    },
    async appendRecord(record) {
      await store.transition<GuardianRecord[], void>(areaScope(record.area), "guardian-records", [],
        current => ({ state: [...current, structuredClone(record)].slice(-MAX_RECORDS), result: undefined }));
    },
    async listRecords(area) {
      return (await store.read<GuardianRecord[]>(areaScope(area), "guardian-records"))?.value ?? [];
    },
    async updateHealth(reduce) {
      return store.transition<GuardianHealth, GuardianHealth>(executionScope(installationId), "guardian-health", healthy,
        current => {
          const state=reduce(current);
          return {state,result:state};
        });
    },
    async health() {
      return (await store.read<GuardianHealth>(executionScope(installationId), "guardian-health"))?.value ?? { ...healthy };
    },
    async setHealth(health) {
      await store.transition<GuardianHealth, void>(executionScope(installationId), "guardian-health", healthy,
        () => ({ state: { ...health }, result: undefined }));
    }
  };
}

/** Guardian policy over the RevisionStore. One installation default applies to all existing and new teams. */
export function revisionGuardianPolicyStore(store: RevisionStore, defaults: InstallationGuardianPolicy): GuardianPolicyStore {
  const replayScope = (key: string): Scope | null => {
    try {
      const parsed: unknown = JSON.parse(key);
      return Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].trim() ? executionScope(parsed[0]) : null;
    } catch {
      return null;
    }
  };
  const self: GuardianPolicyStore = {
    async getInstallation(installationId) {
      return (await store.read<InstallationGuardianPolicy | null>(executionScope(installationId), "guardian-policy"))?.value
        ?? structuredClone(defaults);
    },
    putInstallation(installationId, policy, expectedVersion) {
      return cas<InstallationGuardianPolicy | null>(store, executionScope(installationId), "guardian-policy", null,
        current => (current?.version ?? defaults.version) === expectedVersion, policy);
    },
    async getOverride(area) {
      return (await store.read<GuardianOverride | null>(areaScope(area), "guardian-override"))?.value ?? null;
    },
    putOverride(area, override, expectedVersion) {
      return cas<GuardianOverride | null>(store, areaScope(area), "guardian-override", null,
        current => (current?.version ?? 0) === expectedVersion, override);
    },
    async getReplay(key) {
      const scope = replayScope(key);
      if (!scope) return undefined;
      return (await store.read<{ signature: string; data: unknown } | null>(scope, "guardian-replay:" + digest(key)))?.value
        ?? undefined;
    },
    async putReplay(key, value) {
      const scope = replayScope(key);
      if (!scope) throw Error("INVALID_INPUT");
      await store.transition<{ signature: string; data: unknown } | null, void>(scope, "guardian-replay:" + digest(key), null,
        current => ({ state: current ?? structuredClone(value), result: undefined }));
    },
    async effective(area) {
      return resolvePolicy(await self.getInstallation(area.installationId), await self.getOverride(area), area);
    }
  };
  return self;
}

/* ------------------------------------------------------------------ deps */

export interface GuardianHostDeps {
  revalidate?():Promise<boolean>;
  store: RevisionStore;
  gates: ReleaseGates;
  permissions: PermissionPort;
  admins: AdminPort;
  /** Installation default used until a Jira administrator saves one. */
  defaults: InstallationGuardianPolicy;
  reviewer: GuardianReviewer;
  /** P17 port; reservations are charged to the incident's root task (shared limits and budget). */
  budget: GuardianBudgetPort;
  /** P16 port. Stops recorded in the Safety Center are always applied on top of it. */
  safety: SafetyEnginePort;
  access: GuardianAccessPort;
  clock: { now(): number };
}

interface Runtime {
  guardian: Guardian;
  controls: ControlState;
}
const runtimes = new WeakMap<GuardianHostDeps, Map<string, Runtime>>();

/** One Guardian per deps and installation, so in-flight dedupe and the concurrency cap are shared. */
function runtimeFor(deps: GuardianHostDeps, installationId: string): Runtime {
  let byInstallation = runtimes.get(deps);
  if (!byInstallation) runtimes.set(deps, byInstallation = new Map());
  let runtime = byInstallation.get(installationId);
  if (!runtime) {
    const holder: Runtime = { controls: initialControlState(installationId) } as Runtime;
    const safety: SafetyEnginePort = {
      isStopped: area => stopCheck(holder.controls)(area) || deps.safety.isStopped(area) !== false,
      submit: recommendation => deps.safety.submit(recommendation)
    };
    holder.guardian = new Guardian({
      reviewer: deps.reviewer, budget: deps.budget, safety, access: deps.access, clock: deps.clock,
      store: revisionGuardianStore(deps.store, installationId)
    });
    byInstallation.set(installationId, runtime = holder);
  }
  return runtime;
}

export const policiesFor = (deps: Pick<GuardianHostDeps, "store" | "defaults">) =>
  revisionGuardianPolicyStore(deps.store, deps.defaults);

/** The mode that actually applies. While the first-integration gate is closed it is always Off. */
export interface GuardianEffect {
  configuredMode: GuardianMode;
  effectiveMode: GuardianMode;
  reason: "first_integration_pending" | null;
}

function effectOf(gates: ReleaseGates, configured: GuardianMode): GuardianEffect {
  return gates.guardian === true
    ? { configuredMode: configured, effectiveMode: configured, reason: null }
    : { configuredMode: configured, effectiveMode: "off", reason: "first_integration_pending" };
}

/* ------------------------------------------------------------------ internal entry */

export interface GuardianSubmitResult extends GuardianEffect {
  result: GuardianResult;
}

/**
 * Server-only entry from the Safety Engine. Never exposed to the Bridge. Clear violations and
 * normal automatic processing are routed away by code before any model call; only ambiguous
 * incidents may reach the Guardian model, once per incident version.
 */
export async function guardianSubmit(deps: GuardianHostDeps, incident: IncidentEvent, remainingMs?: () => number): Promise<GuardianSubmitResult> {
  const policy = await policiesFor(deps).effective(incident.area);
  const effect = effectOf(deps.gates, policy.mode);
  if (deps.gates.guardian !== true) {
    return { ...effect, result: { ruleOutcome: incident.ruleOutcome, outcome: { kind: "skipped", reason: "guardian_off" } } };
  }
  const hasTime = () => !remainingMs || remainingMs() > policy.limits.timeoutMs;
  if (!hasTime()) return { ...effect, result: { ruleOutcome: incident.ruleOutcome,
    outcome: { kind: "human_review", reason: "timeout" } } };
  const runtime = runtimeFor(deps, incident.area.installationId);
  const initial = await readControls(deps.store, incident.area.installationId);
  runtime.controls = initial;
  const enqueuedAt=deps.clock.now();
  const work=[incident.taskId,incident.rootTaskId].map(taskId=>({
    area:incident.area,taskId,teamId:incident.teamId,agentId:incident.agentId,enqueuedAt
  }));
  // A stop followed by a resume invalidates old work, even when the final state is active.
  // Ignore controls belonging to unrelated tasks or areas.
  const targets=new Set(work.flatMap(enclosingTargets).map(scopeKey));
  const version=(state:ControlState)=>digest(Object.entries(state.scopes)
    .filter(([,c])=>(!c.area || areaKey(c.area)===areaKey(incident.area)) && targets.has(scopeKey(c.target)))
    .map(([key,c])=>[key,c.version,c.state,c.stoppedAt]).sort());
  const controlVersion=version(initial);
  if (triage(incident,policy).route==="review" && work.some(w=>!admit(initial,w).ok)){
    return {...effect,result:{ruleOutcome:incident.ruleOutcome,outcome:{kind:"human_review",reason:"emergency_stop"}}};
  }
  return { ...effect, result: await runtime.guardian.reviewIncident(incident, policy, {
    controlVersion,
    async check(){
      try {
        if (!hasTime() || (deps.revalidate && !await deps.revalidate())) return "access_unavailable";
        const latest=await policiesFor(deps).effective(incident.area);
        if(deps.gates.guardian!==true || latest.version!==policy.version || latest.mode!==policy.mode)
          return "policy_mismatch";
        const controls=await readControls(deps.store, incident.area.installationId);
        if(controls.installationId!==incident.area.installationId ||
          version(controls)!==controlVersion || work.some(w=>!admit(controls,w).ok)) return "emergency_stop";
        return null;
      } catch { return "access_unavailable"; }
    }
  }) };
}

/* ------------------------------------------------------------------ resolver host */

const payloadSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status"), scope: z.enum(["personal", "project"]) }),
  z.object({
    action: z.literal("configure"), idempotencyKey: ids.key, level: z.enum(["installation", "project", "personal"]),
    expectedVersion: ids.version.optional(), settings: z.record(z.string(), z.unknown()).optional(),
    adjustable: z.record(z.string(), z.unknown()).optional()
  }),
  z.object({ action: z.literal("resetIsolation") })
]);

export interface GuardianStatus extends GuardianEffect {
  area: Area;
  policyVersion: string;
  /** Present for the area's owner or project administrator only. */
  summary: GuardianSummary | null;
}
export type GuardianConfigureResult = ConfigureData & GuardianEffect;
export type GuardianHostData = GuardianStatus | GuardianConfigureResult | { reset: true };

const CODES: Record<string, HostCode> = {
  INVALID_INPUT: "INVALID_INPUT", NOT_AVAILABLE: "NOT_AVAILABLE", VERSION_CONFLICT: "VERSION_CONFLICT",
  APPROVAL_REQUIRED: "APPROVAL_REQUIRED", BUDGET_HELD: "BUDGET_HELD", STOPPED: "STOPPED"
};
function fromDomain<T>(result: HandlerResult<T>): HostResult<T> {
  if (result.ok) return ok(result.data);
  if (result.code === "INVALID_INPUT" && result.safeMessage.includes("already used")) return fail("IDEMPOTENCY_CONFLICT");
  return fail(CODES[result.code] ?? "NOT_AVAILABLE");
}

async function projectRole(deps: GuardianHostDeps, caller: Caller) {
  if (!caller.projectId) return null;
  const grant = await deps.permissions.project(caller.accountId, caller.projectId);
  return grant?.browse === true ? { projectId: caller.projectId, admin: grant.admin === true } : null;
}

/** Guardian settings and status. The project comes only from the Forge context. */
export function guardianHost(deps: GuardianHostDeps, caller: Caller, payload: unknown): Promise<HostResult<GuardianHostData>> {
  return guarded<GuardianHostData>(async () => {
    const input = command(payloadSchema, payload);
    if (!input) return fail("INVALID_INPUT");
    const policies = policiesFor(deps);

    if (input.action === "status") {
      let area: Area;
      let owner = false;
      if (input.scope === "personal") {
        area = { installationId: caller.installationId, kind: "personal", ownerAccountId: caller.accountId };
        owner = true;
      } else {
        const role = await projectRole(deps, caller);
        if (!role) return fail("NOT_AVAILABLE");
        area = { installationId: caller.installationId, kind: "project", projectId: role.projectId };
        owner = role.admin;
      }
      const policy: EffectiveGuardianPolicy = await policies.effective(area);
      const summary = owner ? await runtimeFor(deps, caller.installationId).guardian.summary(area) : null;
      return ok({ ...effectOf(deps.gates, policy.mode), area, policyVersion: policy.version, summary });
    }

    if (input.action === "resetIsolation") {
      const ctx = await context(deps, caller, true, null);
      const reset = runtimeFor(deps, caller.installationId).guardian.resetIsolation(ctx);
      return reset.ok ? ok({ reset: true as const }) : fail("NOT_AVAILABLE");
    }

    const role = input.level === "project" ? await projectRole(deps, caller) : null;
    if (input.level === "project" && !role?.admin) return fail("NOT_AVAILABLE");
    const ctx = await context(deps, caller, input.level === "installation", role?.admin ? role.projectId : null);
    const result = fromDomain(await handleGuardianConfigure(ctx, {
      requestId: randomUUID(), idempotencyKey: input.idempotencyKey,
      targetRef: input.level === "project" ? { level: "project", projectId: role!.projectId } : { level: input.level },
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      input: { ...(input.settings !== undefined ? { settings: input.settings } : {}),
        ...(input.adjustable !== undefined ? { adjustable: input.adjustable } : {}) }
    }, { store: policies, clock: deps.clock }));
    if (!result.ok) return result;
    const configured = result.data.effective?.mode ?? (result.data.settings as { mode?: GuardianMode }).mode
      ?? (await policies.getInstallation(caller.installationId)).settings.mode;
    // The setting is saved, but while the gate is closed its effect stays Off.
    return ok({ ...result.data, ...effectOf(deps.gates, configured) });
  });
}

async function context(deps: GuardianHostDeps, caller: Caller, withJiraAdmin: boolean, adminProject: string | null):
    Promise<CallerContext> {
  return {
    installationId: caller.installationId, accountId: caller.accountId,
    jiraAdmin: withJiraAdmin ? (await deps.admins.jiraAdmin(caller.accountId)) === true : false,
    projectAdminOf: adminProject ? [adminProject] : []
  };
}
