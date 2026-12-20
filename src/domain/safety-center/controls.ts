import { areaKey } from "../guardian/types.js";
import type { Area, ControlState, ControlStore, ControlTarget, ScopeControl, WorkItem } from "./types.js";

export function scopeKey(target: ControlTarget): string {
  switch (target.kind) {
    case "installation": return JSON.stringify(["installation"]);
    case "area": return JSON.stringify(["area", areaKey(target.area)]);
    case "team": return JSON.stringify(["team", target.teamId]);
    case "agent": return JSON.stringify(["agent", target.agentId]);
    case "task": return JSON.stringify(["task", target.taskId]);
  }
}

/** Scopes that enclose a work item, from the widest to the narrowest. */
export function enclosingTargets(work: Pick<WorkItem, "area" | "teamId" | "agentId" | "taskId">): ControlTarget[] {
  return [
    { kind: "installation" },
    { kind: "area", area: work.area },
    { kind: "team", teamId: work.teamId },
    { kind: "agent", agentId: work.agentId },
    { kind: "task", taskId: work.taskId }
  ];
}

export function inScope(target: ControlTarget, work: WorkItem): boolean {
  switch (target.kind) {
    case "installation": return true;
    case "area": return areaKey(target.area) === areaKey(work.area);
    case "team": return work.teamId === target.teamId;
    case "agent": return work.agentId === target.agentId;
    case "task": return work.taskId === target.taskId;
  }
}

export type Admission = { ok: true } | { ok: false; reason: "STOPPED" | "TERMINATED" | "STALE" };

/**
 * Gate for every checkpoint (enqueue, start, commit), including scheduled runs, Guardian
 * calls and late results. Work enqueued before the latest stop of any enclosing scope is
 * stale: a resume never replays it, it must be resubmitted explicitly.
 */
export function admit(state: ControlState,
                      work: Pick<WorkItem, "area" | "teamId" | "agentId" | "taskId" | "enqueuedAt">): Admission {
  const targets = new Set(enclosingTargets(work).map(scopeKey));
  const scopes = Object.values(state.scopes).filter(control =>
    (!control.area || areaKey(control.area) === areaKey(work.area)) && targets.has(scopeKey(control.target)));
  if (scopes.some(s => s.state === "terminated")) return { ok: false, reason: "TERMINATED" };
  if (scopes.some(s => s.state === "paused")) return { ok: false, reason: "STOPPED" };
  if (scopes.some(s => s.stoppedAt !== null && work.enqueuedAt <= s.stoppedAt)) return { ok: false, reason: "STALE" };
  return { ok: true };
}

/** Adapter for the Guardian SafetyEnginePort.isStopped check. */
export function stopCheck(state: ControlState): (area: Area) => boolean {
  return area => {
    const install = state.scopes[scopeKey({ kind: "installation" })];
    const scoped = state.scopes[scopeKey({ kind: "area", area })];
    return install?.state === "paused" || scoped?.state === "paused" || scoped?.state === "terminated";
  };
}

export function emergencyActive(state: ControlState): boolean {
  return state.scopes[scopeKey({ kind: "installation" })]?.state === "paused";
}

export function initialControlState(installationId: string): ControlState {
  return { installationId, revision: 0, stopEpoch: 0, scopes: {} };
}

export class InMemoryControlStore implements ControlStore {
  private readonly states = new Map<string, ControlState>();
  private readonly replays = new Map<string, { signature: string; data: unknown }>();

  async get(installationId: string) {
    return structuredClone(this.states.get(installationId) ?? initialControlState(installationId));
  }
  async put(state: ControlState, expectedRevision: number) {
    const current = this.states.get(state.installationId);
    if ((current?.revision ?? 0) !== expectedRevision) return false;
    this.states.set(state.installationId, structuredClone(state));
    return true;
  }
  async getReplay(key: string) {
    const found = this.replays.get(key);
    return found ? structuredClone(found) : undefined;
  }
  async putReplay(key: string, value: { signature: string; data: unknown }) {
    this.replays.set(key, structuredClone(value));
  }
}
