import {affected,superseded,type Invalidation} from "../domain/workspace/ports.js";
import type { Change, DerivedLedger, PersonalScope, RecordStore, Revision } from "../domain/workspace/ports.js";
import type { DerivedRecord } from "../domain/workspace/types.js";
import type { RevisionStore } from "./storage.js";

const ledger = "workspace:derived";
function key(resource: string) {
  if (!resource.trim()) throw Error("INVALID_INPUT");
  return "workspace:record:" + resource;
}

// Exit the reducer without issuing a SQL write on a replay or unchanged ledger.
class Unchanged<T> {
  constructor(readonly result: T) {}
}

export class WorkspaceStore implements RecordStore, DerivedLedger {
  private readonly bound: PersonalScope;
  constructor(private readonly revisions: RevisionStore, scope: PersonalScope) {
    if (scope.area !== "personal" || !scope.ownerId.trim() || !scope.installationId.trim()) throw Error("NOT_AVAILABLE");
    this.bound = { ...scope };
  }

  private check(scope: PersonalScope, value?: unknown) {
    if (scope.area !== "personal" || scope.installationId !== this.bound.installationId ||
        scope.ownerId !== this.bound.ownerId) throw Error("NOT_AVAILABLE");
    if (value && typeof value === "object" &&
        (("ownerId" in value && value.ownerId !== this.bound.ownerId) ||
         ("installationId" in value && value.installationId !== this.bound.installationId))) throw Error("NOT_AVAILABLE");
  }

  private async update<T,R>(resource: string, initial: T, reduce: (current:T) => {state:T; result:R}): Promise<R> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.revisions.transition(this.bound, resource, initial, reduce);
      } catch (error) {
        if (error instanceof Unchanged) return error.result;
        // A concurrent first insert can fail before transition's normal update retry.
        if (attempt || !(error instanceof Error) ||
            !(("code" in error && error.code === "ER_DUP_ENTRY") ||
              error.message === "UNIQUE constraint failed: docket_state.record_key")) throw error;
      }
    }
  }

  async read<T>(scope: PersonalScope, resource: string): Promise<Revision<T> | null> {
    this.check(scope);
    const row = await this.revisions.read<Revision<T>>(this.bound, key(resource));
    if (!row) return null;
    this.check(this.bound, row.value.value);
    if (row.value.version !== row.version || row.value.history.length !== row.version) throw Error("INVALID_RECORD");
    return row.value;
  }

  async commit<T>(scope: PersonalScope, resource: string, expectedVersion: number, change: Change<T>): Promise<Revision<T>> {
    const { actor, commandId, action, signature, at, value } = structuredClone(change);
    this.check(scope, value);
    if (actor !== this.bound.ownerId &&
        !(resource === "candidates" && actor === "ai-discovery" && action === "candidate.propose")) throw Error("NOT_AVAILABLE");
    if (![commandId, action, signature, at].every(field => typeof field === "string" && field.trim())) throw Error("INVALID_INPUT");
    return this.update<Revision<T> | null, Revision<T>>(key(resource), null, current => {
      this.check(this.bound, current?.value);
      const replay = current?.history.find(event => event.commandId === commandId);
      if (current && replay) {
        if (replay.signature !== signature || replay.actor !== actor || replay.action !== action) throw Error("IDEMPOTENCY_CONFLICT");
        throw new Unchanged(current);
      }
      if ((current?.version ?? 0) !== expectedVersion) throw Error("VERSION_CONFLICT");
      const version = expectedVersion + 1;
      const event = { actor, commandId, action, signature, at, version };
      const next = { version, value, history: [...(current?.history ?? []), event] };
      return { state: next, result: next };
    });
  }

  async list(scope: PersonalScope): Promise<DerivedRecord[]> {
    this.check(scope);
    return (await this.revisions.read<DerivedRecord[]>(this.bound, ledger))?.value ?? [];
  }

  async put(scope: PersonalScope, record: DerivedRecord): Promise<void> {
    this.check(scope, record);
    const copy = structuredClone(record);
    if (copy.invalidated) copy.value = null;
    await this.update<DerivedRecord[],void>(ledger, [], records => {
      if(superseded(records,copy)) throw new Unchanged(undefined);
      return {state: [...records.filter(item => item.id !== copy.id), copy], result: undefined};
    });
  }

  async invalidateTask(scope: PersonalScope, taskId: string, limit?:Invalidation): Promise<number> {
    this.check(scope);
    return this.update<DerivedRecord[],number>(ledger, [], records => {
      let count = 0;
      const state = records.map(record => {
        if (!affected(record,taskId,limit)) return record;
        count++;
        return { ...record, invalidated: true, value: null };
      });
      if (!count) throw new Unchanged(0);
      return { state, result: count };
    });
  }
}
