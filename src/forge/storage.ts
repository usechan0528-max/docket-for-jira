import { createHash } from "node:crypto";

export type Scope = { installationId: string } & (
  | { area: "project"; projectId: string }
  | { area: "personal"; ownerId: string }
  | { area: "execution" }
);
export type FileRef = { objectKey: string; sourceId: string; revision: string; accessVersion: number };
export type DisplaySettings = { density: "compact" | "comfortable"; widgets: string[] };
type Guard = {resource:string;version:number};
type Params = (string | number)[];
export interface Database {
  read(sql: string, args: Params): Promise<{version:number; body:string} | undefined>;
  write(sql: string, args: Params): Promise<number>;
}
export const schema = `CREATE TABLE IF NOT EXISTS docket_state (
  record_key CHAR(64) PRIMARY KEY, version INT NOT NULL, body MEDIUMTEXT NOT NULL
)`;

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function scopeKey(scope: Scope, resource: string) {
  const owner = scope.area === "personal" ? scope.ownerId :
    scope.area === "project" ? scope.projectId : scope.area === "execution" ? "ledger" : "";
  const parts = [scope.installationId,scope.area,owner,resource];
  if (parts.some(v => typeof v !== "string" || !v.trim())) throw Error("INVALID_SCOPE");
  return hash(parts);
}
interface Change<T> {
  commandId: string;
  actor: string;
  action: string;
  value: T;
}
interface Activity<T> extends Omit<Change<T>, "value"> {
  version: number;
  signature: string;
  before: T | null;
  after: T;
  at: number;
}
interface Revision<T> {
  version: number;
  value: T;
  history: Activity<T>[];
}

export class RevisionStore {
  constructor(private readonly db: Database) {}

  async read<T>(scope: Scope, resource: string): Promise<Revision<T> | null> {
    const row = await this.db.read("SELECT version,body FROM docket_state WHERE record_key=?",
      [scopeKey(scope,resource)]);
    if (!row) return null;
    const record = JSON.parse(row.body);
    if (!record || !Array.isArray(record.history) || record.version !== row.version ||
      !Number.isSafeInteger(row.version) || row.version < 1 || !("value" in record)) throw Error("INVALID_RECORD");
    return record;
  }

  private async write<T>(key: string, revision: Revision<T>, guard?:{key:string;version:number}) {
    const body = JSON.stringify(revision);
    if (Buffer.byteLength(body) > 750_000) throw Error("CAPACITY_HELD");
    const condition = "EXISTS (SELECT 1 FROM docket_state AS acl WHERE acl.record_key=? AND acl.version=?)";
    const count = guard ? (revision.version===1
      ? await this.db.write("INSERT INTO docket_state(record_key,version,body) SELECT ?,1,? WHERE "+condition,
        [key,body,guard.key,guard.version])
      : await this.db.write("UPDATE docket_state SET body=?,version=version+1 WHERE record_key=? AND version=? AND "+condition,
        [body,key,revision.version-1,guard.key,guard.version]))
      : revision.version === 1
      ? await this.db.write("INSERT INTO docket_state(record_key,version,body) VALUES(?,1,?)",[key,body])
      : await this.db.write("UPDATE docket_state SET body=?,version=version+1 WHERE record_key=? AND version=?",
        [body,key,revision.version-1]);
    if (count !== 1 && count !== 0) throw Error("WRITE_UNKNOWN");
    return count === 1;
  }

  // This journal holds decision metadata and evidence references only, never raw comments.
  async commit<T>(scope: Scope, resource: string, expectedVersion: number, change: Change<T>) {
    if (!change.commandId.trim() || !change.actor.trim() || !change.action.trim()) throw Error("INVALID_INPUT");
    const signature = hash([expectedVersion,change.actor,change.action,change.value]);
    const current = await this.read<T>(scope,resource);
    const replay = current?.history.find(event => event.commandId === change.commandId);
    if (current && replay) {
      if (signature !== replay.signature) throw Error("IDEMPOTENCY_CONFLICT");
      return current;
    }
    if ((current?.version ?? 0) !== expectedVersion) throw Error("VERSION_CONFLICT");
    const {actor,action,commandId,value} = change;
    const version = expectedVersion + 1;
    const event = { commandId,actor,action,signature,version,before:current?.value ?? null,after:value,at:Date.now() };
    const next = {version,value,history:[...(current?.history ?? []),event]};
    if (!await this.write(scopeKey(scope,resource),next)) throw Error("VERSION_CONFLICT");
    return next;
  }

  // One installation-wide execution row keeps all reservations in a single CAS.
  // The reducer is synchronous and side-effect free. Only retry known conflicts.
  async transition<T,R>(scope: Scope, resource: string, initial: T,
    reduce: (state:T) => {state:T; result:R}, guard?:Guard): Promise<R> {
    const fence=guard && {key:scopeKey(scope,guard.resource),version:guard.version};
    const key = scopeKey(scope,resource);
    for (let i=0; i<5; i++) {
      const current = await this.read<T>(scope,resource);
      if (current?.history.length) throw Error("JOURNAL_PROTECTED");
      const {state,result} = reduce(current ? current.value : structuredClone(initial));
      if (await this.write(key,{version:(current?.version ?? 0)+1,value:state,history:[]},fence)) return result;
      if (guard && (await this.read(scope,guard.resource))?.version!==guard.version) throw Error('NOT_AVAILABLE');
    }
    throw Error("VERSION_CONFLICT");
  }
}
