import {affected,superseded,type Invalidation} from "./ports.js";
import type { Change, Clock, DerivedLedger, PersonalScope, RecordStore, Revision } from "./ports.js";
import type { DerivedRecord, Instant } from "./types.js";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function key(scope: PersonalScope, resource: string): string {
  return JSON.stringify([scope.installationId, scope.area, scope.ownerId, resource]);
}

/** In-memory RecordStore for tests and local runs. Same semantics as the Forge adapter. */
export class InMemoryRecordStore implements RecordStore {
  private readonly rows = new Map<string, string>();
  commits = 0;

  async read<T>(scope: PersonalScope, resource: string): Promise<Revision<T> | null> {
    const row = this.rows.get(key(scope, resource));
    return row === undefined ? null : JSON.parse(row) as Revision<T>;
  }

  async commit<T>(scope: PersonalScope, resource: string, expectedVersion: number, change: Change<T>): Promise<Revision<T>> {
    // Read and replace without yielding, just like a single compare-and-set operation.
    const row = this.rows.get(key(scope, resource));
    const current = row === undefined ? null : JSON.parse(row) as Revision<T>;
    const replay = current?.history.find(entry => entry.commandId === change.commandId);
    if (current && replay) {
      if (replay.signature !== change.signature) throw new Error("IDEMPOTENCY_CONFLICT");
      return current;
    }
    if ((current?.version ?? 0) !== expectedVersion) throw new Error("VERSION_CONFLICT");
    const version = expectedVersion + 1;
    const next: Revision<T> = {
      version,
      value: clone(change.value),
      history: [...(current?.history ?? []), {
        commandId: change.commandId, actor: change.actor, action: change.action,
        signature: change.signature, version, at: change.at
      }]
    };
    this.rows.set(key(scope, resource), JSON.stringify(next));
    this.commits += 1;
    return clone(next);
  }
}

export class ManualClock implements Clock {
  private current: number;
  constructor(start: Instant) {
    this.current = Date.parse(start);
  }
  now(): Instant {
    return new Date(this.current).toISOString();
  }
  set(instant: Instant): void {
    this.current = Date.parse(instant);
  }
  advance(ms: number): void {
    this.current += ms;
  }
}

export class InMemoryDerivedLedger implements DerivedLedger {
  private readonly records = new Map<string, DerivedRecord[]>();

  private bucket(scope: PersonalScope): DerivedRecord[] {
    const k = key(scope, "derived");
    let list = this.records.get(k);
    if (!list) {
      list = [];
      this.records.set(k, list);
    }
    return list;
  }

  async put(scope: PersonalScope, record: DerivedRecord): Promise<void> {
    const list = this.bucket(scope);
    if(superseded(list,record)) return;
    const index = list.findIndex(r => r.id === record.id);
    if (index >= 0) list.splice(index, 1);
    list.push(clone(record));
  }

  async invalidateTask(scope: PersonalScope, taskId: string, limit?:Invalidation): Promise<number> {
    let changed = 0;
    for (const record of this.bucket(scope)) {
      if (affected(record,taskId,limit)) {
        record.value = null;
        record.invalidated = true;
        changed += 1;
      }
    }
    return changed;
  }

  async list(scope: PersonalScope): Promise<DerivedRecord[]> {
    return clone(this.bucket(scope));
  }
}
