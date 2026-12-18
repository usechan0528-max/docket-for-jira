import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";

export type Scope = { installationId: string } & (
  | { area: "project"; projectId: string }
  | { area: "personal"; ownerId: string }
  | { area: "execution" }
);
export type FileRef = { objectKey: string; sourceId: string; revision: string; accessVersion: number };
export type DisplaySettings = { density: "compact" | "comfortable"; widgets: string[] };
type Guard = {resource:string;version:number;executionVersion?:number};
type Fence = {key:string;version:number;execution?:{key:string;version:number}};
type Params = (string | number)[];
export interface Database {
  dialect?: "mysql";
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

// Preserve a single atomic decision + activity row, including on large installations.
// Existing plain JSON rows remain readable. Bound both SQL payload and inflate cost.
const rowBytes = 750_000;
const decodedBytes = 6_000_000;
const compressed = "gzip:";

function encode(value: unknown) {
  const json = JSON.stringify(value, (key, item) => {
    if (Buffer.byteLength(key) > rowBytes || (typeof item === "string" && Buffer.byteLength(item) > rowBytes))
      throw Error("CAPACITY_HELD");
    return item;
  });
  const bytes = Buffer.byteLength(json);
  if (bytes <= rowBytes) return json;
  if (bytes > decodedBytes) throw Error("CAPACITY_HELD");
  const body = compressed + gzipSync(json).toString("base64");
  if (body.length > rowBytes) throw Error("CAPACITY_HELD");
  return body;
}

function decode(body: string) {
  try {
    if (Buffer.byteLength(body) > rowBytes) throw Error();
    return JSON.parse(body.startsWith(compressed)
      ? gunzipSync(Buffer.from(body.slice(compressed.length),"base64"), {maxOutputLength:decodedBytes}).toString()
      : body);
  } catch {
    throw Error("INVALID_RECORD");
  }
}

export class RevisionStore {
  constructor(private readonly db: Database) {}

  async read<T>(scope: Scope, resource: string): Promise<Revision<T> | null> {
    const row = await this.db.read("SELECT version,body FROM docket_state WHERE record_key=?",
      [scopeKey(scope,resource)]);
    if (!row) return null;
    const record = decode(row.body);
    if (!record || !Array.isArray(record.history) || record.version !== row.version ||
      !Number.isSafeInteger(row.version) || row.version < 1 || !("value" in record)) throw Error("INVALID_RECORD");
    return record;
  }

  private async write<T>(key: string, revision: Revision<T>, guard?:Fence) {
    const body = encode(revision);
    // Both predicates are evaluated in the mutation. Version zero denotes a missing ledger.
    const execution = guard?.execution;
    const tables = "docket_state AS acl" + (execution ? " LEFT JOIN docket_state AS ctl ON ctl.record_key=?" : "");
    const conditions = "acl.record_key=? AND acl.version=?" + (execution
      ? execution.version === 0 ? " AND ctl.record_key IS NULL" : " AND ctl.version=?"
      : "");
    const tableArgs = execution ? [execution.key] : [];
    const whereArgs = guard ? [guard.key,guard.version,...(execution?.version ? [execution.version] : [])] : [];
    let count: number;
    if (revision.version === 1) {
      try {
        count = guard
          ? await this.db.write("INSERT INTO docket_state(record_key,version,body) SELECT ?,1,? FROM " + tables + " WHERE " + conditions,
              [key,body,...tableArgs,...whereArgs])
          : await this.db.write("INSERT INTO docket_state(record_key,version,body) VALUES(?,1,?)",[key,body]);
      } catch (error) {
        if (error instanceof Error && (error.message === "UNIQUE constraint failed: docket_state.record_key" ||
            ("code" in error && error.code === "ER_DUP_ENTRY"))) return false;
        throw error;
      }
    } else if (guard && this.db.dialect === "mysql") {
      // MySQL forbids selecting from the UPDATE target in a subquery.
      count = await this.db.write("UPDATE docket_state AS dest CROSS JOIN " + tables +
        " SET dest.body=?,dest.version=dest.version+1 WHERE dest.record_key=? AND dest.version=? AND " + conditions,
        [...tableArgs,body,key,revision.version-1,...whereArgs]);
    } else {
      const condition = guard ? " AND EXISTS (SELECT 1 FROM " + tables + " WHERE " + conditions + ")" : "";
      count = await this.db.write("UPDATE docket_state SET body=?,version=version+1 WHERE record_key=? AND version=?" + condition,
        [body,key,revision.version-1,...tableArgs,...whereArgs]);
    }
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
    const control = {installationId:scope.installationId,area:"execution"} as const;
    const expected = guard?.executionVersion;
    if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0)) throw Error("NOT_AVAILABLE");
    const fence=guard && {key:scopeKey(scope,guard.resource),version:guard.version,
      execution:expected === undefined ? undefined : {key:scopeKey(control,"ledger"),version:expected}};
    const key = scopeKey(scope,resource);
    for (let i=0; i<5; i++) {
      const current = await this.read<T>(scope,resource);
      if (current?.history.length) throw Error("JOURNAL_PROTECTED");
      const {state,result} = reduce(current ? current.value : structuredClone(initial));
      if (await this.write(key,{version:(current?.version ?? 0)+1,value:state,history:[]},fence)) return result;
      if (guard && (await this.read(scope,guard.resource))?.version!==guard.version) throw Error("NOT_AVAILABLE");
      if (expected !== undefined && ((await this.read(control,"ledger"))?.version ?? 0)!==expected)
        throw Error("NOT_AVAILABLE");
    }
    throw Error("VERSION_CONFLICT");
  }
}
