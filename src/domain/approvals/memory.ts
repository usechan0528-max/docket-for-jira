import type { ApprovalRecord, ApprovalStore, Clock } from "./types.js";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Test and local implementation of the compare-and-set approval store. */
export class InMemoryApprovalStore implements ApprovalStore {
  private readonly records = new Map<string, ApprovalRecord>();
  private key = (installationId: string, id: string) => `${installationId}\u0000${id}`;

  async read(installationId: string, id: string): Promise<ApprovalRecord | null> {
    const found = this.records.get(this.key(installationId, id));
    return found ? copy(found) : null;
  }

  async write(record: ApprovalRecord, expectedVersion: number): Promise<boolean> {
    const k = this.key(record.installationId, record.id);
    const current = this.records.get(k);
    if ((current?.version ?? 0) !== expectedVersion || record.version !== expectedVersion + 1) return false;
    this.records.set(k, copy(record));
    return true;
  }

  async list(installationId: string): Promise<ApprovalRecord[]> {
    return [...this.records.values()].filter(r => r.installationId === installationId).map(copy);
  }
}

export class ManualClock implements Clock {
  constructor(private current: number) {}
  now() { return this.current; }
  set(value: number) { this.current = value; }
  advance(ms: number) { this.current += ms; }
}
