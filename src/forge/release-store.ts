import { nameKey, normaliseTeamName, MAX_NAME_LENGTH } from "../domain/release-team/preset.js";
import type {
  CallerContext, ClaimRecord, ReleaseReport, ReleaseTask, ReleaseTeam,
  ReleaseTeamStore as StorePort, RoomMessage
} from "../domain/release-team/types.js";
import type { RevisionStore, Scope } from "./storage.js";

type State = {
  teams: ReleaseTeam[];
  tasks: ReleaseTask[];
  claims: ClaimRecord[];
  messages: RoomMessage[];
  reports: ReleaseReport[];
};
const empty: State = {teams: [], tasks: [], claims: [], messages: [], reports: []};
const key = "release-review-v1";
const rejected = Symbol("not applied");

function validRevision(old: {version: number} | undefined, expected: number | null, next: number) {
  return (old?.version ?? null) === expected && Number.isSafeInteger(next) && next === (expected ?? 0) + 1;
}

/** A single personal CAS boundary protects uniqueness across all of the owner's projects. */
export class ReleaseTeamStore implements StorePort {
  private readonly scope: Extract<Scope, {area: "personal"}>;

  constructor(private readonly revisions: RevisionStore, actor: CallerContext,
    private readonly current: () => boolean = () => true) {
    if (!actor.installationId.trim() || !actor.accountId.trim()) throw Error("INVALID_SCOPE");
    this.scope = {area: "personal", installationId: actor.installationId, ownerId: actor.accountId};
  }

  private allowed(installationId: string, owner = this.scope.ownerId) {
    return this.scope.installationId === installationId && this.scope.ownerId === owner && this.current();
  }

  private async read(installationId: string, owner?: string): Promise<State> {
    if (!this.allowed(installationId, owner)) return empty;
    const row = await this.revisions.read<State>(this.scope, key);
    return row && this.allowed(installationId, owner) ? row.value : empty;
  }

  private async update<T>(change: (state: State) => T | false): Promise<T | false> {
    // Concurrent first writes race on the unique SQL key. Retry only that known conflict.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.revisions.transition<State,T>(this.scope, key, empty, state => {
          if (!this.current()) throw Error("NOT_AVAILABLE");
          const result = change(state);
          if (result === false) throw rejected;
          return {state, result};
        });
      } catch (error) {
        if (error === rejected) return false;
        if (error instanceof Error && (error.message === "UNIQUE constraint failed: docket_state.record_key" ||
          ("code" in error && error.code === "ER_DUP_ENTRY"))) continue;
        throw error;
      }
    }
    throw Error("VERSION_CONFLICT");
  }

  async getTeamById(installation: string, teamId: string) {
    return (await this.read(installation)).teams.find(t => t.teamId === teamId) ?? null;
  }

  async getTeam(installation: string, owner: string, project: string) {
    return (await this.read(installation, owner)).teams.find(t => t.projectId === project) ?? null;
  }

  async listTeams(installation: string, owner: string) {
    return (await this.read(installation, owner)).teams;
  }

  async putTeam(value: ReleaseTeam, expected: number | null) {
    const team = structuredClone(value);
    if (!this.allowed(team.installationId, team.ownerAccountId) || !team.teamId.trim() || !team.projectId.trim())
      return false;
    team.name = normaliseTeamName(team.name);
    if (!team.name || team.name.length > MAX_NAME_LENGTH) return false;
    team.normalizedName = nameKey(team.name);
    return this.update(state => {
      const old = state.teams.find(t => t.teamId === team.teamId);
      if (!validRevision(old, expected, team.version) || (old && old.projectId !== team.projectId) ||
          state.teams.some(t => t !== old && (t.projectId === team.projectId || t.normalizedName === team.normalizedName)))
        return false;
      if (old) Object.assign(old, team);
      else state.teams.push(team);
      return true;
    });
  }

  async getTask(installation: string, taskId: string) {
    return (await this.read(installation)).tasks.find(t => t.taskId === taskId) ?? null;
  }

  async listTasks(installation: string, teamId: string) {
    return (await this.read(installation)).tasks.filter(t => t.teamId === teamId);
  }

  async putTask(value: ReleaseTask, expected: number | null) {
    const task = structuredClone(value);
    if (!this.allowed(task.installationId, task.ownerAccountId) || !task.taskId ||
        task.rootTaskId !== task.taskId || !task.inputVersion || !task.issueId) return false;
    return this.update(state => {
      const index = state.tasks.findIndex(t => t.taskId === task.taskId);
      const old = state.tasks[index];
      if (!validRevision(old, expected, task.version) ||
          !state.teams.some(t => t.teamId === task.teamId && t.projectId === task.projectId) ||
          (old && (old.teamId !== task.teamId || old.issueId !== task.issueId || old.inputVersion !== task.inputVersion)) ||
          state.tasks.some(t => t !== old && t.teamId === task.teamId && t.issueId === task.issueId &&
            t.inputVersion === task.inputVersion)) return false;
      if (index === -1) state.tasks.push(task);
      else state.tasks[index] = task;
      return true;
    });
  }

  async claim(value: ClaimRecord) {
    const claim = structuredClone(value);
    // The handler treats false as a duplicate and retries. Revocation must terminate instead.
    if (!this.allowed(claim.installationId, claim.ownerAccountId) || !claim.key.trim()) throw Error("NOT_AVAILABLE");
    return this.update(state => {
      if (state.claims.some(c => c.key === claim.key)) return false;
      state.claims.push(claim);
      return true;
    });
  }

  async getClaim(installation: string, owner: string, claimKey: string) {
    return (await this.read(installation, owner)).claims.find(c => c.key === claimKey) ?? null;
  }

  async appendMessage(value: RoomMessage) {
    const message = structuredClone(value);
    if (!this.allowed(message.installationId) || !message.messageId.trim()) throw Error("NOT_AVAILABLE");
    const result = await this.update(state => {
      if (!state.teams.some(t => t.teamId === message.teamId) ||
          state.messages.some(m => m.messageId === message.messageId) ||
          (message.taskId && !state.tasks.some(t => t.taskId === message.taskId && t.teamId === message.teamId)) ||
          (message.reportId && !state.reports.some(r => r.reportId === message.reportId && r.teamId === message.teamId)))
        return false;
      const sequence = state.messages.filter(m => m.teamId === message.teamId).length + 1;
      const stored = { ...message, sequence };
      state.messages.push(stored);
      return stored;
    });
    if (!result) throw Error("NOT_AVAILABLE");
    return result;
  }

  async listMessages(installation: string, teamId: string) {
    return (await this.read(installation)).messages.filter(m => m.teamId === teamId);
  }

  async getReport(installation: string, reportId: string) {
    return (await this.read(installation)).reports.find(r => r.reportId === reportId) ?? null;
  }

  async putReport(value: ReleaseReport) {
    const report = structuredClone(value);
    if (!this.allowed(report.installationId, report.ownerAccountId) || !report.reportId.trim()) return false;
    return this.update(state => {
      if (state.reports.some(r => r.reportId === report.reportId) ||
          !state.tasks.some(t => t.taskId === report.taskId && t.rootTaskId === report.rootTaskId &&
            t.teamId === report.teamId && t.issueId === report.issueId && t.projectId === report.projectId &&
            t.reportId === report.reportId)) return false;
      state.reports.push(report);
      return true;
    });
  }
}
