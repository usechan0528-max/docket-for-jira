import { skillEvidence } from "./skill-evidence";
import { teamPlan } from "./studio-team-plan";
import { agentSkills } from "./studio-base-skills";
import { studioChannelStore } from "./channel-commit";
import {interactive,rulesOnly} from "./interactive";
import {liveApprovals} from "./action-policy";
import {forgePermissions} from "./permissions";
import {projectEvidence} from "./project-evidence";
import {personalEvidenceFeed} from "./hosts/evidence-feed";
import {projectHost} from "./hosts/project";
import {studioRequestFacts} from "./studio-request-facts";
import type {AssessedRequest} from "../domain/requests/types.js";
import { createHash } from "node:crypto";
import api, { route } from "@forge/api";
import { z } from "zod";
import { parseIdentity } from "../domain/access.js";
import type { RevisionStore, Scope } from "./storage.js";
import { StudioResolverService, type ApiErrorCode, type ResolverResponse } from "./studio-resolvers.js";

import { TrackCPersistentHost, type PersistedDefinitionCollection } from "./track-c-host.js";
import type { StoredDefinition, LibraryScope } from "../domain/library/types.js";
import { liveOperation } from "./studio-live.js";
import { sourceReader } from "./studio-source-reader";
import { studioFeedPorts } from "./studio-feed.js";
import { StudioReportingStore } from "./studio-reporting.js";
import { StudioReportRuntime } from "./studio-report-runtime.js";
import { ownerReports } from "./studio-report-access.js";

const definitions = "studio:definitions-v2";
const id = z.string().trim().min(1).max(255);
const kind = z.enum(["agent", "team"]);
const save = z.strictObject({
  kind, plan:teamPlan.optional(), roleId: id.optional(), templateId: id.optional(), name: id, goal: z.string().max(4000).optional(),
  instructions: z.string().trim().max(8000).optional(), skills: agentSkills.optional()
});
const publish = z.strictObject({ definitionId: id, expectedVersion: z.number().int().positive() });
const mutation = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("studio.save"), payload: save }),
  z.strictObject({ name: z.literal("studio.publish"), payload: publish })
]);
const envelope = z.strictObject({
  name: id,
  payload: z.object({ requestId: id, idempotencyKey: id.optional() }).catchall(z.unknown())
});
const project = z.object({ extension: z.object({ project: z.object({ id: z.string().regex(/^[1-9]\d*$/) }) }) });
const key = "studio:library-events:v1";
const LIMITS = ["SHARED_TEAM_ALREADY_EXISTS", "AI_MEMBER_LIMIT_EXCEEDED", "LIMIT_REACHED"];
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Entry = { nonce: string; at: number; event: z.infer<typeof mutation>; digest: string };

function error(requestId: string, code: ApiErrorCode = "NOT_AVAILABLE"): ResolverResponse<never> {
  return {
    ok: false, requestId, code, retryable: code === "VERSION_CONFLICT",
    safeMessage: code === "VERSION_CONFLICT" ? "Refresh and try again." :
      code === "INVALID_INPUT" ? "Check the submitted fields." :
      code === "DUPLICATE_NAME" ? "That name is already used. Choose another name." :
      code === "LIMIT_REACHED" ? "This would exceed a team limit: one shared team per project and 15 AI members per team." :
      "This operation is unavailable."
  };
}

async function authorized(projectId: string | undefined, admin: boolean) {
  if (!projectId) return true;
  const response = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS`
  );
  if (!response.ok) return false;
  const grants = (await response.json())?.permissions;
  return grants?.BROWSE_PROJECTS?.havePermission === true &&
    (!admin || grants?.ADMINISTER_PROJECTS?.havePermission === true);
}

// Request IDs and idempotency keys are never persisted. Reject credential-like free text.
const credential = /(?:\b(?:authorization|password|passwd|api[-_ ]?key|secret|token)\s*[:=]|\bbearer\s+\S+|-----BEGIN .*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|ATATT3xFfGF0)|https?:\/\/[^/\s]+:[^/\s]+@)/i;

/** Only replay pure library operations. No deployment, model, personal sample or grant is synthesized. */
export async function studioCall(revisions: RevisionStore, context: unknown,
  scopeType: "personal" | "shared", payload: unknown): Promise<ResolverResponse<unknown>> {
  const input = envelope.safeParse(payload);
  if (!input.success) return error("req-unknown", "INVALID_INPUT");
  const { name, payload: { requestId, idempotencyKey, ...fields } } = input.data;
  const identity = parseIdentity(context);
  if (!identity || (scopeType !== "personal" && scopeType !== "shared")) return error(requestId);
  const { installationId, accountId } = identity;
  const projectId = scopeType === "shared" ? project.safeParse(context).data?.extension.project.id : undefined;
  if (scopeType === "shared" && !projectId) return error(requestId);
  const scope: Scope = projectId ? { area:"project", projectId, installationId }
    : { area:"personal", ownerId:accountId, installationId };

  const writing = !["studio.list","studio.preview","studio.versions","studio.deployments","overview.get","skills.validate"].includes(name);

  const parsed = mutation.safeParse({name, payload:fields});
  if ((name==="studio.save" || name==="studio.publish") && (!idempotencyKey || !parsed.success ||
      credential.test(JSON.stringify(parsed.data.payload)))) {
    return error(requestId, "INVALID_INPUT");
  }

  try {
    if (!await authorized(projectId, writing)) return error(requestId);
    if(["skills.evidenceSources","skills.reviewEvidence","skills.runEvidence"].includes(name)) {
      if(scopeType!=="personal") return error(requestId);
      const data=await skillEvidence(revisions,identity,name,fields);
      return {ok:true,requestId,data};
    }
    if(projectId && name==="overview.get") {
      z.strictObject({}).parse(fields);
      const result=await interactive(revisions,"docket-project",context,"project.call",{action:"overview"});
      return result.ok && await authorized(projectId,false) ? {ok:true,requestId,data:result.data} : error(requestId);
    }
    let at = Date.now();
    const bound = async (actor: string, target: string) => actor === accountId && target === projectId;
    const service = new StudioResolverService({
      nowMs: () => at,
      // Historical mutations have already passed admin checks. Incoming writes are checked separately.
      ports: { isProjectMember: bound, isProjectAdmin: bound }
    });
    const call = async (method: string, args: Record<string, unknown>) => {
      const response = await service.invoke(method, context, { ...args, requestId, scopeType, projectId });
      return response.ok ? response : error(requestId, response.code);
    };
    if (name === "skills.validate") {
      const skill = z.strictObject({ definition:z.record(z.string(),z.unknown()) }).safeParse(fields);
      if (!skill.success) return error(requestId,"INVALID_INPUT");
      return await call(name,skill.data);
    }

    const library:LibraryScope = projectId ? {scopeType:"shared",projectId,installationId}
      : {scopeType:"personal",ownerAccountId:accountId,installationId};
    const linkedProjects = new Set<string>();
    const checkedStore = studioChannelStore(revisions,async () => {
      if (!await authorized(projectId,writing)) return false;
      for (const target of linkedProjects) if (!await authorized(target,false)) return false;
      return true;
    }, name === "studio.channels.reconcile" ? "reconcile" : "normal");
    // Request facts for Work Insights are read as this caller, through the Waiting On host (P15).
    const factsPermissions=forgePermissions(accountId);
    const requestFacts=projectId ? undefined : studioRequestFacts({
      issue:async(user,issueId)=>{
        const permission=await factsPermissions.issue(user,issueId);
        return permission ? {browse:permission.browse===true,projectId:String(permission.projectId)} : null;
      },
      detail:async(target,requestId)=>{
        const result=await projectHost({...rulesOnly,revisions,permissions:factsPermissions,
          jira:(_,id)=>projectEvidence({installationId,projectId:id})},
          {...identity,moduleKey:"docket-project",projectId:target,issueId:undefined},{action:"waitingOn.detail",requestId});
        return result.ok ? (result.data as {request:AssessedRequest}).request : null;
      }
    });
    const host = new TrackCPersistentHost(checkedStore,{ports:{
      ...studioFeedPorts(revisions,context,requestFacts ? {requestFacts} : {}),
      evidenceSnapshot:async actor=>{
        if(projectId || actor.accountId!==accountId || actor.installationId!==installationId) return null;
        const caller={...identity,moduleKey:"docket-global"};
        const permissions=forgePermissions(accountId);
        const result=await personalEvidenceFeed({
          project:{...rulesOnly,revisions,permissions:{...permissions,project:async(user,id)=>{
            const result=await permissions.project(user,id);
            if(!result) throw Error("NOT_AVAILABLE");
            return result;
          }},
            jira:(_,id)=>projectEvidence({installationId,projectId:id})},
          approvals:liveApprovals(revisions,caller),
          projects:async()=>{
            // A partial listing cannot establish totals. Do not accept caller-provided project IDs.
            const response=await api.asUser().requestJira(route`/rest/api/3/project/search?maxResults=50`);
            if(!response.ok) throw Error("NOT_AVAILABLE");
            const page=z.object({isLast:z.literal(true),startAt:z.literal(0).optional(),
              total:z.number().int().nonnegative().optional(),values:z.array(z.object({id:z.string().regex(/^[1-9]\d*$/)})).max(50)})
              .parse(await response.json());
            const ids=page.values.map(p=>p.id);
            if(new Set(ids).size!==ids.length || (page.total!==undefined && page.total!==ids.length))
              throw Error("NOT_AVAILABLE");
            return ids;
          }
        },caller);
        return result.ok && result.data.complete ? result.data : null;
      },
      isProjectMember:(user,target)=>user===accountId && target===projectId ? authorized(target,false):Promise.resolve(false)
    }});
    let collection=(await revisions.read<PersistedDefinitionCollection>(scope,definitions))?.value;
    const row = await revisions.read<Entry[]>(scope,key);
    // Never overwrite another library or discard late events from an older installation.
    if (collection && (collection.legacyVersion ?? 0)!==(row?.version ?? 0)) throw Error("VERSION_CONFLICT");
    if (!collection && row) {
      const log=row.value;
      if (!Array.isArray(log) || log.length!==row.version) throw Error();
      const items=new Map<string,StoredDefinition>();
      const receipts=[];
      for (const entry of log) {
        const event=mutation.parse(entry.event);
        at=entry.at;
        const previous=await call(event.name,event.payload);
        if (!previous.ok || hash(previous.data)!==entry.digest) throw Error();
        const result=previous.data as StoredDefinition;
        receipts.push({nonce:entry.nonce,signature:hash(event),result});
        items.set(result.definitionId,result);
      }
      const migrated={legacyVersion:row.version,items:[...items.values()],seq:items.size,receipts};
      if (!await authorized(projectId,writing)) throw Error();
      collection=await revisions.transition<PersistedDefinitionCollection|null,PersistedDefinitionCollection>(
        scope,definitions,null,old=>{
          if(old && old.legacyVersion!==row.version) throw Error("VERSION_CONFLICT");
          return {state:old ?? migrated,result:old ?? migrated};
        },{resource:key,version:row.version});
    }
    let data:unknown;
    if (parsed.success) {
      const nonce=hash([accountId,idempotencyKey]);
      const signature=hash(parsed.data);
      const receipt=collection?.receipts?.find(r=>r.nonce===nonce);
      const request={nonce,signature,expectedSeq:collection?.seq ?? 0};
      if (receipt) {
        if (receipt.signature!==signature) return error(requestId,"IDEMPOTENCY_CONFLICT");
        data=receipt.result;
      } else if (parsed.data.name==="studio.save") {
        const {kind,name,roleId,templateId,goal,instructions,skills,plan}=parsed.data.payload;
        if(plan && (kind!=="team" || templateId || roleId || instructions || skills)) return error(requestId,"INVALID_INPUT");
        data=await host.saveDefinition(library,{kind,name,goal,...(plan?{plan}:{}),
          ...(instructions!==undefined?{instructions}:{}), ...(skills?{skills}:{}),
          roleOrTemplateId:kind==="agent" ? roleId ?? "PM" : templateId ?? "TEAM-02"},request);
      } else {
        const {definitionId,expectedVersion}=parsed.data.payload;
        data=await host.publishDefinition(library,definitionId,expectedVersion,request);
      }
    } else if (name==="studio.list") {
      const query=z.strictObject({kind:kind.optional()}).parse(fields);
      data={items:(collection?.items ?? []).filter(x=>!query.kind || x.kind===query.kind)};
    } else if (name==="studio.preview") {
      const query=z.strictObject({definitionId:id,prompt:z.string().trim().min(1).max(4000)}).parse(fields);
      data=await host.previewDefinition(library,query.definitionId,query.prompt);
    } else {
      if (credential.test(JSON.stringify(fields))) throw Error();
      data=await liveOperation(host,library,{installationId,accountId,canManageProject:!!projectId && writing},
        name,fields,async target => {
          if (!await authorized(target,false)) return false;
          linkedProjects.add(target);
          return true;
        },sourceReader(revisions,{...identity,moduleKey:"docket-global"}),{reporting:new StudioReportingStore(checkedStore),
          // The personal inbox is checked interactively as this caller; a project library has no inbox.
          reportDelivery:projectId ? new StudioReportRuntime(checkedStore)
            : ownerReports(checkedStore,{installationId,accountId})});
    }
    return await authorized(projectId,writing) ? {ok:true,requestId,data:data ?? null} : error(requestId);
  } catch (cause) {
    if (cause instanceof Error && (cause.message === "VERSION_CONFLICT" ||
        cause.message === "UNIQUE constraint failed: docket_state.record_key" ||
        ("code" in cause && cause.code === "ER_DUP_ENTRY"))) return error(requestId,"VERSION_CONFLICT");
    // Reached only after the caller was authorized for this library, so these name nothing they cannot see.
    if (cause instanceof Error && cause.message.startsWith("DUPLICATE_NAME")) return error(requestId,"DUPLICATE_NAME");
    if (cause instanceof Error && LIMITS.some(code => cause.message.startsWith(code))) return error(requestId,"LIMIT_REACHED");
    return error(requestId);
  }
}
