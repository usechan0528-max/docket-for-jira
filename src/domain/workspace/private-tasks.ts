import { aiTaskView, decideAiAccess, isNarrowing, isOwnersPersonalTeam, teamMayUse } from "./access.js";
import type { Clock, DerivedLedger, PersonalScope, RecordStore, Revision, RunControl, TeamDirectory } from "./ports.js";
import { fail, parseEnvelope, personalScope, storeFailure, success, type Envelope } from "./result.js";
import {
  applyCommand, checkTaskInvariants, newTask, noAiAccess, ownerView, parseCommand, parseCreateInput,
  type CreateTaskInput, type TaskCommand
} from "./tasks.js";
import { digest } from "./time.js";
import type {
  AiAccess, AiDecision, AiPrincipal, AiTaskView, CallerContext, DerivedKind, DerivedRecord, Instant,
  PersonalTask, Result, TaskView, TeamInfo, WorkspaceSettings
} from "./types.js";

export interface PrivateTaskDeps {
  store: RecordStore;
  clock: Clock;
  directory: TeamDirectory;
  runs: RunControl;
  ledger: DerivedLedger;
}

export const TASK_INDEX = "tasks";
export const SETTINGS = "settings";
export const taskResource = (taskId: string) => `task:${taskId}`;

export interface TaskIndex {
  taskIds: string[];
}

export function defaultSettings(): WorkspaceSettings {
  return { defaultTeamId: null };
}

export interface SetAccessInput {
  taskId: string;
  mode: AiAccess["mode"];
  teamIds?: string[];
  agentIds?: string[];
  fields?: { notes?: boolean; attachments?: boolean };
}

export interface DueReminder {
  taskId: string;
  reminderId: string;
  at: Instant;
  title: string;
}

function isStringList(value: unknown, max: number): value is string[] {
  return Array.isArray(value) && value.length <= max &&
    value.every(v => typeof v === "string" && v.trim().length > 0 && v.length <= 200);
}

export function createPrivateTasks(deps: PrivateTaskDeps) {
  const { store, clock, directory, runs, ledger } = deps;

  async function readOwned(scope: PersonalScope, taskId: unknown): Promise<Revision<PersonalTask> | null> {
    if (typeof taskId !== "string" || !taskId.trim() || taskId.length > 200) return null;
    const rev = await store.read<PersonalTask>(scope, taskResource(taskId));
    if (!rev || rev.value.ownerId !== scope.ownerId || rev.value.installationId !== scope.installationId) return null;
    return rev;
  }

  async function readSettings(scope: PersonalScope): Promise<Revision<WorkspaceSettings> | null> {
    return store.read<WorkspaceSettings>(scope, SETTINGS);
  }

  async function ownedTasks(scope: PersonalScope): Promise<Array<Revision<PersonalTask>>> {
    const index = await store.read<TaskIndex>(scope, TASK_INDEX);
    const out: Array<Revision<PersonalTask>> = [];
    for (const id of index?.value.taskIds ?? []) {
      const rev = await readOwned(scope, id);
      if (rev && rev.value.status !== "deleted") out.push(rev);
    }
    return out;
  }

  async function ensureIndexed(scope: PersonalScope, taskId: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const index = await store.read<TaskIndex>(scope, TASK_INDEX);
      const ids = index?.value.taskIds ?? [];
      if (ids.includes(taskId)) return;
      try {
        await store.commit<TaskIndex>(scope, TASK_INDEX, index?.version ?? 0, {
          commandId: `index:${taskId}`, actor: scope.ownerId, action: "task.index", signature: taskId,
          at: clock.now(), value: { taskIds: [...ids, taskId] }
        });
        return;
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "VERSION_CONFLICT") throw error;
      }
    }
    throw new Error("VERSION_CONFLICT");
  }

  /** Initial AI access: the default personal team if it is still valid, else No AI access. */
  async function initialAccess(scope: PersonalScope, now: Instant, teamId: string | null): Promise<AiAccess> {
    if (!teamId) return noAiAccess();
    const team = await directory.team(scope.installationId, teamId);
    if (!isOwnersPersonalTeam(team, scope_(scope))) return noAiAccess();
    return { ...noAiAccess(), mode: "default_team", teamIds: [teamId], grantedAt: { [teamId]: now } };
  }

  function scope_(scope: PersonalScope) {
    return { ownerId: scope.ownerId, installationId: scope.installationId };
  }

  /** Commits a new task version, or returns the stored result for a replay of the same command. */
  async function commitTask(
    scope: PersonalScope, env: Envelope, current: Revision<PersonalTask>, action: string,
    build: (task: PersonalTask) => Promise<PersonalTask | string> | PersonalTask | string
  ): Promise<{ ok: true; rev: Revision<PersonalTask>; replay: boolean } | { ok: false; failure: ReturnType<typeof fail> }> {
    const signature = digest({ action, input: env.input, expectedVersion: env.expectedVersion });
    const replay = current.history.find(h => h.commandId === env.idempotencyKey);
    if (replay) {
      if (replay.signature !== signature) {
        return { ok: false, failure: fail("INVALID_INPUT", env.requestId, "This request key was already used with different input.") };
      }
      return { ok: true, rev: current, replay: true };
    }
    if (current.value.status === "deleted") return { ok: false, failure: fail("NOT_AVAILABLE", env.requestId) };
    if (env.expectedVersion !== current.version) return { ok: false, failure: fail("VERSION_CONFLICT", env.requestId) };
    const next = await build(current.value);
    if (typeof next === "string") return { ok: false, failure: fail("INVALID_INPUT", env.requestId, next) };
    try {
      const rev = await store.commit<PersonalTask>(scope, taskResource(current.value.id), current.version, {
        commandId: env.idempotencyKey, actor: scope.ownerId, action, signature, at: clock.now(), value: next
      });
      return { ok: true, rev, replay: false };
    } catch (error) {
      return { ok: false, failure: storeFailure(error, env.requestId) };
    }
  }

  /** Invalidate derived results and, when access narrowed or the task was deleted, stop work. */
  async function enforce(scope: PersonalScope, taskId: string, stop: "access_revoked" | "task_deleted" | null,
    beforeVersion?:number) {
    try {
      await ledger.invalidateTask(scope, taskId, beforeVersion===undefined ? undefined : {beforeVersion});
    } finally {
      if (stop) await runs.stopTask(scope, taskId, stop);
    }
  }

  async function createTaskWith(
    ctx: CallerContext, payload: unknown, input: CreateTaskInput | null, seed?: { links?: PersonalTask["links"] }
  ): Promise<Result<TaskView>> {
    const scope = personalScope(ctx);
    const requestId = (payload as { requestId?: unknown } | null)?.requestId;
    if (!scope) return fail("NOT_AVAILABLE", requestId);
    const env = parseEnvelope(payload, false);
    if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
    let fields = input;
    if (!fields) {
      const parsed = parseCreateInput(env.input);
      if (!parsed.ok) return fail("INVALID_INPUT", env.requestId, parsed.message);
      fields = parsed.value;
    }
    const id = `pt-${digest([scope.installationId, scope.ownerId, env.idempotencyKey])}`;
    const signature = digest({ action: "task.create", input: env.input });
    const existing = await store.read<PersonalTask>(scope, taskResource(id));
    if (existing) {
      const first = existing.history[0];
      if (!first || first.commandId !== env.idempotencyKey || existing.value.ownerId !== scope.ownerId) {
        return fail("INVALID_INPUT", env.requestId, "This request key was already used.");
      }
      if (first.signature !== signature) {
        return fail("INVALID_INPUT", env.requestId, "This request key was already used with different input.");
      }
      if (existing.value.status === "deleted") return fail("NOT_AVAILABLE", env.requestId);
      try {
        await ensureIndexed(scope, id);
      } catch (error) {
        return storeFailure(error, env.requestId);
      }
      return success(env.requestId, ownerView(existing.value, existing.version));
    }
    const now = clock.now();
    // Check the same settings snapshot used for the initial grant, after replay detection.
    const settings = await readSettings(scope);
    if (env.expectedVersion !== undefined && env.expectedVersion !== (settings?.version ?? 0)) {
      return fail("VERSION_CONFLICT", env.requestId);
    }
    const access = await initialAccess(scope, now, settings?.value.defaultTeamId ?? null);
    const task = newTask({ id, installationId: scope.installationId, ownerId: scope.ownerId, now, access, input: fields });
    if (seed?.links) task.links = JSON.parse(JSON.stringify(seed.links)) as PersonalTask["links"];
    const invariant = checkTaskInvariants(task);
    if (invariant) return fail("INVALID_INPUT", env.requestId, invariant);
    try {
      const rev = await store.commit<PersonalTask>(scope, taskResource(id), 0, {
        commandId: env.idempotencyKey, actor: scope.ownerId, action: "task.create", signature, at: now, value: task
      });
      await ensureIndexed(scope, id);
      return success(env.requestId, ownerView(rev.value, rev.version));
    } catch (error) {
      return storeFailure(error, env.requestId);
    }
  }

  async function personalTeamOf(scope: PersonalScope, teamId: string): Promise<TeamInfo | null> {
    const team = await directory.team(scope.installationId, teamId);
    return isOwnersPersonalTeam(team, scope_(scope)) ? team : null;
  }

  async function decide(scope: PersonalScope, principal: AiPrincipal, taskId: string, field?: "notes" | "attachments"): Promise<AiDecision> {
    const rev = await readOwned(scope, taskId);
    if (!rev || rev.value.status === "deleted") return { allowed: false, reason: "task_unavailable" };
    const team = await directory.team(scope.installationId, principal.teamId);
    return decideAiAccess(rev.value, principal, team, field);
  }

  async function aiTasks(scope: PersonalScope, principal: AiPrincipal): Promise<AiTaskView[]> {
    const team = await directory.team(scope.installationId, principal.teamId);
    const out: AiTaskView[] = [];
    for (const rev of await ownedTasks(scope)) {
      if (decideAiAccess(rev.value, principal, team).allowed) out.push(aiTaskView(rev.value));
    }
    return out;
  }

  /** A derived result is usable only while every input task still grants the consumer the same access version. */
  async function inputsValid(scope: PersonalScope, record: Pick<DerivedRecord, "consumer" | "inputs">): Promise<boolean> {
    if (record.inputs.length === 0) return false;
    const team = await directory.team(scope.installationId, record.consumer.teamId);
    for (const input of record.inputs) {
      const rev = await readOwned(scope, input.taskId);
      if (!rev || rev.value.accessVersion !== input.accessVersion) return false;
      const allowed = record.consumer.agentId
        ? decideAiAccess(rev.value, { agentId: record.consumer.agentId, teamId: record.consumer.teamId }, team).allowed
        : teamMayUse(rev.value, team);
      if (!allowed) return false;
    }
    return true;
  }

  const handlers = {
    createTask(ctx: CallerContext, payload: unknown): Promise<Result<TaskView>> {
      return createTaskWith(ctx, payload, null);
    },

    async getTask(ctx: CallerContext, payload: { requestId: string; taskId: string }): Promise<Result<TaskView>> {
      const scope = personalScope(ctx);
      if (!scope) return fail("NOT_AVAILABLE", payload?.requestId);
      const rev = await readOwned(scope, payload?.taskId);
      if (!rev || rev.value.status === "deleted") return fail("NOT_AVAILABLE", payload.requestId);
      return success(payload.requestId, ownerView(rev.value, rev.version));
    },

    async listTasks(ctx: CallerContext, payload: { requestId: string }): Promise<Result<{
      items: TaskView[]; asOf: Instant; defaults: { teamId: string | null; version: number }
    }>> {
      const scope = personalScope(ctx);
      if (!scope) return fail("NOT_AVAILABLE", payload?.requestId);
      const items = (await ownedTasks(scope)).map(rev => ownerView(rev.value, rev.version));
      const settings = await readSettings(scope);
      return success(payload.requestId, { items, asOf: clock.now(),
        defaults: { teamId: settings?.value.defaultTeamId ?? null, version: settings?.version ?? 0 } });
    },

    async taskCommand(ctx: CallerContext, payload: unknown): Promise<Result<TaskView>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, true);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const rev = await readOwned(scope, env.input.taskId);
      if (!rev) return fail("NOT_AVAILABLE", env.requestId);
      const parsed = parseCommand(env.input.command);
      if (!parsed.ok) return fail("INVALID_INPUT", env.requestId, parsed.message);
      const command: TaskCommand = parsed.value;
      const result = await commitTask(scope, env, rev, `task.${command.type}`, async task => {
        if (command.type === "consent.grant") {
          if (task.access.mode === "none" || task.access.mode === "agents" || !task.access.teamIds.includes(command.teamId)) {
            return "This team has no access to the task.";
          }
          const team = await personalTeamOf(scope, command.teamId);
          if (!team || !team.members.some(m => m.agentId === command.agentId)) return "This agent is not a member of the team.";
        }
        const applied = applyCommand(task, command, clock.now());
        return applied.ok ? applied.value : applied.message;
      });
      if (!result.ok) return result.failure;
      if (command.type === "delete") await enforce(scope, rev.value.id, "task_deleted");
      return success(env.requestId, ownerView(result.rev.value, result.rev.version));
    },

    /** personal.setAccess: changes AI access, bumps accessVersion and enforces revocation. */
    async setTaskAccess(ctx: CallerContext, payload: unknown): Promise<Result<TaskView>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, true);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const rev = await readOwned(scope, env.input.taskId);
      if (!rev) return fail("NOT_AVAILABLE", env.requestId);
      const input = env.input as unknown as SetAccessInput;
      const allowedKeys = ["taskId", "mode", "teamIds", "agentIds", "fields"];
      if (Object.keys(env.input).some(k => !allowedKeys.includes(k)) ||
        !["none", "default_team", "teams", "agents"].includes(input.mode) ||
        (input.teamIds !== undefined && !isStringList(input.teamIds, 10)) ||
        (input.agentIds !== undefined && !isStringList(input.agentIds, 20)) ||
        (input.fields !== undefined && (typeof input.fields !== "object" || input.fields === null ||
          Object.entries(input.fields).some(([k, v]) => !["notes", "attachments"].includes(k) || typeof v !== "boolean")))) {
        return fail("INVALID_INPUT", env.requestId, "Invalid access settings.");
      }
      let narrowed = false;
      const result = await commitTask(scope, env, rev, "task.access", async task => {
        const now = clock.now();
        let teamIds: string[] = [];
        let agentIds: string[] = [];
        if (input.mode === "default_team") {
          const settings = await readSettings(scope);
          const teamId = settings?.value.defaultTeamId ?? null;
          if (!teamId || !await personalTeamOf(scope, teamId)) return "No default personal team is set.";
          teamIds = [teamId];
        } else if (input.mode === "teams") {
          teamIds = [...new Set(input.teamIds ?? [])];
          if (teamIds.length === 0) return "Choose at least one personal team.";
          for (const teamId of teamIds) if (!await personalTeamOf(scope, teamId)) return "Only your own personal teams can be selected.";
        } else if (input.mode === "agents") {
          agentIds = [...new Set(input.agentIds ?? [])];
          if (agentIds.length === 0) return "Choose at least one agent.";
          const teams = (await directory.personalTeams(scope.installationId, scope.ownerId)).filter(t => isOwnersPersonalTeam(t, scope_(scope)));
          for (const agentId of agentIds) {
            if (!teams.some(t => t.members.some(m => m.agentId === agentId))) return "Only agents in your own personal teams can be selected.";
          }
        }
        const grantedAt: Record<string, Instant> = {};
        for (const teamId of teamIds) grantedAt[teamId] = task.access.grantedAt[teamId] ?? now;
        const access: AiAccess = {
          mode: input.mode,
          teamIds,
          agentIds,
          fields: input.mode === "none" ? { notes: false, attachments: false }
            : { notes: input.fields?.notes ?? false, attachments: input.fields?.attachments ?? false },
          grantedAt,
          consents: task.access.consents.filter(pair => teamIds.includes(pair.split("/")[0] ?? ""))
        };
        narrowed = isNarrowing(task.access, access);
        return { ...task, access, accessVersion: task.accessVersion + 1, updatedAt: now };
      });
      if (!result.ok) return result.failure;
      // Every access change makes earlier derived results stale. A replay re-applies only the
      // idempotent invalidation; read-time version checks already refuse late results.
      await enforce(scope, rev.value.id, narrowed && !result.replay ? "access_revoked" : null, result.rev.value.accessVersion);
      return success(env.requestId, ownerView(result.rev.value, result.rev.version));
    },

    /** Sets the default personal team used as initial AI access for new tasks. */
    async setDefaultTeam(ctx: CallerContext, payload: unknown): Promise<Result<{ settings: WorkspaceSettings; version: number }>> {
      const scope = personalScope(ctx);
      const requestId = (payload as { requestId?: unknown } | null)?.requestId;
      if (!scope) return fail("NOT_AVAILABLE", requestId);
      const env = parseEnvelope(payload, false);
      if (typeof env === "string") return fail("INVALID_INPUT", requestId, env);
      const teamId = env.input.teamId;
      if (Object.keys(env.input).some(k => k !== "teamId") || (teamId !== null && typeof teamId !== "string")) {
        return fail("INVALID_INPUT", env.requestId, "Invalid team.");
      }
      if (teamId !== null && !await personalTeamOf(scope, teamId)) {
        return fail("INVALID_INPUT", env.requestId, "Only your own personal teams can be the default.");
      }
      const current = await readSettings(scope);
      const signature = digest({ action: "settings.defaultTeam", input: env.input });
      const value = { ...defaultSettings(), ...(current?.value ?? {}), defaultTeamId: teamId };
      try {
        const rev = await store.commit<WorkspaceSettings>(scope, SETTINGS, env.expectedVersion ?? 0, {
          commandId: env.idempotencyKey, actor: scope.ownerId, action: "settings.defaultTeam", signature, at: clock.now(), value
        });
        return success(env.requestId, { settings: rev.value, version: rev.version });
      } catch (error) {
        return storeFailure(error, env.requestId);
      }
    },

    /** Ordinary reminders. Independent of AI access; revocation never removes them. */
    async dueReminders(scope: PersonalScope): Promise<DueReminder[]> {
      const now = Date.parse(clock.now());
      const out: DueReminder[] = [];
      for (const rev of await ownedTasks(scope)) {
        if (rev.value.status !== "open") continue;
        for (const reminder of rev.value.reminders) {
          if (Date.parse(reminder.at) <= now) out.push({ taskId: rev.value.id, reminderId: reminder.id, at: reminder.at, title: rev.value.title });
        }
      }
      return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    }
  };

  /** Server-internal AI gate used by runs, search, reports, learning, Guardian and caches. */
  const ai = {
    decide,
    tasks: aiTasks,
    async search(scope: PersonalScope, principal: AiPrincipal, query: string): Promise<{ items: AiTaskView[]; count: number }> {
      const needle = query.trim().toLowerCase();
      const items = (await aiTasks(scope, principal)).filter(view => !needle ||
        [view.title, view.description, ...view.tags, view.notes ?? ""].some(text => text.toLowerCase().includes(needle)));
      return { items, count: items.length };
    },
    /** Guardian inputs obey the same gate; AI-blocked tasks are absent from inputs, summaries and counts. */
    guardianInputs(scope: PersonalScope, principal: AiPrincipal): Promise<AiTaskView[]> {
      return aiTasks(scope, principal);
    },
    /** Stores a derived result only if its inputs are still allowed; late results after revocation are refused. */
    async recordDerived(scope: PersonalScope, record: DerivedRecord): Promise<boolean> {
      const pending=structuredClone({...record,invalidated:false});
      if (!await inputsValid(scope, pending)) return false;
      let valid=false;
      try {
        await ledger.put(scope,pending);
        valid=await inputsValid(scope,pending);
        return valid;
      } finally {
        // Revocation may finish between validation and persistence. Match only this input version.
        const input=pending.inputs[0];
        if(!valid && input) await ledger.invalidateTask(scope,input.taskId,
          {recordId:pending.id,inputs:pending.inputs});
      }
    },
    /** Derived results re-checked against current access at read time. */
    async readDerived(scope: PersonalScope, consumer: DerivedRecord["consumer"], kind?: DerivedKind): Promise<DerivedRecord[]> {
      const out: DerivedRecord[] = [];
      for (const record of await ledger.list(scope)) {
        if (record.invalidated || (kind && record.kind !== kind)) continue;
        if (record.consumer.teamId !== consumer.teamId || (record.consumer.agentId ?? null) !== (consumer.agentId ?? null)) continue;
        if (await inputsValid(scope, record)) out.push(record);
      }
      return out;
    }
  };

  /**
   * Server-side update with its own command ID (no client version). Idempotent: a command
   * already in history returns the stored task. Retries only known version conflicts.
   */
  async function internalUpdate(
    scope: PersonalScope, taskId: string, commandId: string, action: string, mutate: (task: PersonalTask) => PersonalTask | string
  ): Promise<Revision<PersonalTask> | string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const rev = await readOwned(scope, taskId);
      if (!rev || rev.value.status === "deleted") return "NOT_AVAILABLE";
      if (rev.history.some(h => h.commandId === commandId)) return rev;
      const next = mutate(JSON.parse(JSON.stringify(rev.value)) as PersonalTask);
      if (typeof next === "string") return next;
      next.updatedAt = clock.now();
      try {
        return await store.commit<PersonalTask>(scope, taskResource(taskId), rev.version, {
          commandId, actor: scope.ownerId, action, signature: digest({ action, commandId }), at: clock.now(), value: next
        });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "VERSION_CONFLICT") return "WRITE_UNKNOWN";
      }
    }
    return "VERSION_CONFLICT";
  }

  /** Server-internal hooks for later steps (jira-conversion). */
  const system = {
    /** Records the Jira issue created from a task so the two are merged and counted once. */
    async linkConvertedIssue(
      scope: PersonalScope, taskId: string, issueId: string, meta?: { issueKey?: string; conversionId?: string }
    ): Promise<boolean> {
      const result = await internalUpdate(scope, taskId, `convert-link:${issueId}`, "task.convertLink", task => {
        if (task.jiraIssueId && task.jiraIssueId !== issueId) return "ALREADY_LINKED";
        return {
          ...task, jiraIssueId: issueId,
          ...(meta?.issueKey ? { jiraIssueKey: meta.issueKey } : {}),
          ...(meta?.conversionId ? { jiraConversionId: meta.conversionId } : {})
        };
      });
      return typeof result !== "string";
    }
  };

  return { handlers, ai, system, internal: { readOwned, ownedTasks, readSettings, createTaskWith, internalUpdate } };
}
