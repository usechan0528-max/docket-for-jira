import { isDeepStrictEqual } from "node:util";
import type { ApprovalRecord, ApprovalStore as Port } from "../domain/approvals/index.js";
import { isLapsed, participants, recordHash } from "../domain/approvals/model.js";
import { RevisionStore, scopeKey, type Scope } from "./storage.js";

type ApprovalScope = Exclude<Scope, {area:"execution"}>;
export interface ApprovalAccess {
  accountId: string;
  /** Server-side grant covering the target, sources, membership and operation. */
  current(record: Readonly<ApprovalRecord>, action: "read" | "write"): boolean;
  revalidate?(record: Readonly<ApprovalRecord>, action: "read" | "write"): Promise<boolean>;
  writeGuardResource?(record:Readonly<ApprovalRecord>):string|undefined;
  executionVersion?(record:Readonly<ApprovalRecord>):Promise<number | undefined>;
  /** Supply the current scoped ACL revision to fence revocations within SQL. */
  guard?: {resource:string;version:number};
}

const resource = "approvals-v1";
const rejected = Symbol("approval rejected");
interface Inbox { records: ApprovalRecord[] }

function matchesPrevious(record: ApprovalRecord, old: ApprovalRecord | undefined) {
  if (!old) return record.status==="pending" && record.revision===1 && record.claim===null &&
    record.approvals.length===0 && record.history.length===1 && record.history[0]?.kind==="created";
  return old.claim===null && old.createKey===record.createKey && old.createSignature===record.createSignature &&
    old.requesterId===record.requesterId && old.createdAt===record.createdAt &&
    old.action===record.action && old.visibility===record.visibility &&
    isDeepStrictEqual(old.executor,record.executor) && isDeepStrictEqual(old.target,record.target) &&
    (record.revision===old.revision || record.revision===old.revision+1) &&
    record.history.length===old.history.length+1 &&
    isDeepStrictEqual(record.history.slice(0,-1),old.history);
}

/**
 * Internal port for approvalHandlers and claimApprovedAction only. Per-scope inbox,
 * creation keys and history share a single CAS so the list cannot lag a decision.
 * Never construct an ApprovalRecord or the authorization callback from client input.
 */
export class ApprovalStore implements Port {
  private readonly scope: ApprovalScope;
  private readonly access: ApprovalAccess;

  constructor(private readonly revisions: RevisionStore, scope: ApprovalScope, access: ApprovalAccess) {
    scopeKey(scope,resource);
    if ((scope.area!=="personal" && scope.area!=="project") ||
        !access.accountId.trim() || (scope.area==="personal" && access.accountId!==scope.ownerId))
      throw Error("INVALID_SCOPE");
    if (access.guard && (access.guard.resource===resource || !access.guard.resource.trim() ||
        !Number.isSafeInteger(access.guard.version) || access.guard.version<1)) throw Error("INVALID_GUARD");
    this.scope={...scope};
    this.access={accountId:access.accountId,current:access.current.bind(access),
      writeGuardResource:access.writeGuardResource?.bind(access),
      executionVersion:access.executionVersion?.bind(access),
      revalidate:access.revalidate?.bind(access),guard:access.guard && {...access.guard}};
  }

  private allowed(record: ApprovalRecord, action:"read"|"write") {
    try {
      if (record.installationId!==this.scope.installationId ||
          !participants(record).has(this.access.accountId) ||
          !record.target.projectId.trim() || recordHash(record)!==record.changeHash) return false;
      if (this.scope.area==="personal") {
        if (record.visibility!=="private" || record.requesterId!==this.scope.ownerId ||
            record.executor.userId!==this.scope.ownerId) return false;
      } else if (record.target.projectId!==this.scope.projectId ||
          !["team","project"].includes(record.visibility)) return false;
      return this.access.current(structuredClone(record),action)===true;
    } catch { return false; }
  }

  private async authorized(record:ApprovalRecord, action:"read"|"write") {
    if (!this.allowed(record,action)) return false;
    try {
      return !this.access.revalidate || await this.access.revalidate(structuredClone(record),action)===true;
    } catch (error) {
      // An unknown check is not a denial: fail the whole read so no count silently shrinks.
      if (action==="read" && error instanceof Error && error.message==="RESULT_UNKNOWN") throw Error("RESULT_UNKNOWN");
      return false;
    }
  }

  private async guardCurrent() {
    const guard=this.access.guard;
    return !guard || (await this.revisions.read(this.scope,guard.resource))?.version===guard.version;
  }

  private async visible(installationId: string, id?:string) {
    if (installationId!==this.scope.installationId) return [];
    const row=await this.revisions.read<Inbox>(this.scope,resource);
    if (!row || !await this.guardCurrent()) return [];
    const visible:ApprovalRecord[]=[];
    for(const record of row.value.records)
      if((id===undefined || record.id===id) && await this.authorized(record,"read")) visible.push(record);
    return await this.guardCurrent() ? visible : [];
  }

  async read(installationId:string,id:string) {
    if (!id?.trim()) return null;
    return (await this.visible(installationId,id))[0] ?? null;
  }

  async list(installationId:string) {
    return this.visible(installationId);
  }

  async write(input: ApprovalRecord, expectedVersion: number): Promise<boolean> {
    const record=structuredClone(input);
    const last=record.history.at(-1);
    const expiry=last?.actorId==="system" && last.kind==="expired" && record.status==="expired";
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion<0 ||
        !Number.isSafeInteger(record.version) || record.version!==expectedVersion+1 ||
        !record.id.trim() || !record.createKey.startsWith(record.requesterId+"|") ||
        !record.createSignature.trim() || (!expiry && last?.actorId!==this.access.accountId) ||
        (expectedVersion===0 && record.requesterId!==this.access.accountId) ||
        !this.allowed(record,"write") || !await this.guardCurrent()) return false;

    for (let attempt=0; attempt<2; attempt++) {
      try {
        // Capture before authorization so a newer directory cannot validate an older grant.
        const acl=this.access.writeGuardResource?.(record);
        if(acl && (acl===resource || this.access.guard)) return false;
        const directory=acl ? await this.revisions.read(this.scope,acl) : null;
        if(acl && !directory) return false;
        if (!await this.authorized(record,"write")) return false;
        const executionVersion=await this.access.executionVersion?.(record);
        const guard=acl && directory ? {resource:acl,version:directory.version} :
          this.access.guard ?? (executionVersion===undefined ? undefined :
          {resource,version:(await this.revisions.read(this.scope,resource))?.version ?? 0});
        await this.revisions.transition<Inbox,boolean>(this.scope,resource,{records:[]},state=>{
          const old=state.records.find(row=>row.id===record.id);
          if (expiry && (!old || !isLapsed(old,last.at) || last.at>Date.now() ||
              !isDeepStrictEqual(record,{...old,status:"expired",version:old.version+1,history:[...old.history,last]}))) throw rejected;
          if ((old?.version??0)!==expectedVersion ||
              (old && !this.allowed(old,"write")) || !this.allowed(record,"write") ||
              !matchesPrevious(record,old) ||
              state.records.some(row=>row.id!==record.id && row.createKey===record.createKey)) throw rejected;
          return {state:{records:old ? state.records.map(row=>row===old?record:row)
            : [...state.records,record]},result:true};
        },guard && {...guard,executionVersion});
        return await this.guardCurrent() && this.authorized(record,"read");
      } catch (error) {
        if (error===rejected) return false;
        if (error instanceof Error) {
          if (["NOT_AVAILABLE","VERSION_CONFLICT"].includes(error.message)) return false;
          // A competing initial insert may have won the scope's single SQL key.
          if (error.message==="UNIQUE constraint failed: docket_state.record_key" ||
              ("code" in error && error.code==="ER_DUP_ENTRY")) continue;
        }
        throw error;
      }
    }
    return false;
  }
}
