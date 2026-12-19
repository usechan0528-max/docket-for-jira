import type {TeamDeployment} from "../domain/deployments/types";
import {conversationEvidence,verifiedMessage} from "./conversation-evidence";
import type { Ledger } from "../domain/runs";
import { stopCheck } from "../domain/safety-center/controls";
import { WorkspaceStore } from "./workspace-store";
import { taskResource } from "../domain/workspace/private-tasks";
import type { PersonalTask } from "../domain/workspace/types";
import { collectEvidence } from "./evidence";
import { jiraEvidence } from "./jira-evidence";
import type { ApprovalRecord } from "../domain/approvals";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { FIRST_INTEGRATION_LAYER } from "../domain/policy";
import type { ApprovalsHostDeps } from "./hosts/approvals";
import type { Caller } from "./hosts/common";
import { JIRA_WRITE_WINDOW_MS, RevisionWriteVolume } from "./hosts/jira-actions";
import { forgeTargetVersion } from "./hosts/jira-write-forge";
import { forgePermissions } from "./permissions";
import type { RevisionStore } from "./storage";

const cap = z.strictObject({
  installationId:z.string().min(1), projectId:z.string().regex(/^[1-9]\d*$/),
  maxJiraWritesPerWindow:z.number().int().nonnegative().safe()
});

// A configured window is a ceiling, never a grant. The installation layer still denies writes.
function ceiling(installationId:string, projectId:string) {
  try {
    const limit=cap.parse(JSON.parse(process.env.DOCKET_JIRA_WRITE_LIMIT ?? "null"));
    if(limit.installationId===installationId && limit.projectId===projectId) return limit.maxJiraWritesPerWindow;
  } catch { /* Missing or malformed settings leave the window closed. */ }
  return 0;
}

async function currentSources(record:Readonly<ApprovalRecord>,revisions:RevisionStore,caller:Caller) {
  const {taskId,conversationId}=record.links;
  const messages=record.evidence.filter(ref=>ref.sourceId.startsWith("message:"));
  if(conversationId){
    if(messages.length!==1 || !messages[0]) return false;
    const scope=record.visibility==="private" ?
      {area:"personal" as const,installationId:caller.installationId,ownerId:caller.accountId} :
      {area:"project" as const,installationId:caller.installationId,projectId:record.target.projectId};
    // Bind to the exact room assignment, never another team in the same project.
    type Directory={version:number;rooms:{id:string;deploymentId:string;deployment?:TeamDeployment}[];
      deployments?:TeamDeployment[]};
    const row=await revisions.read<Directory>(scope,"messenger:deployments");
    if(!row || row.version!==row.value.version) return false;
    const rooms=row.value.rooms.filter(r=>r.id===conversationId);
    const room=rooms[0];
    if(!room || rooms.length!==1) return false;
    const matches=row.value.deployments?.filter(d=>d.deploymentId===room.deploymentId);
    const deployment=matches ? (matches.length===1 ? matches[0] : undefined) : room.deployment;
    if(!deployment || deployment.deploymentId!==room.deploymentId ||
      deployment.status!=="Active" || deployment.leaderSuspended) return false;
    // Equality is ambiguous at millisecond precision. A new request is required.
    if(deployment.leaderChangedAt!==undefined){
      const changed=Date.parse(deployment.leaderChangedAt);
      if(!Number.isSafeInteger(record.createdAt) || !Number.isFinite(changed) ||
        record.createdAt<=changed) return false;
    }
    const current=await conversationEvidence(revisions,scope,caller,conversationId,messages[0].sourceId.slice(8));
    if(!current || current.revision!==messages[0].revision ||
      (await revisions.read(scope,"messenger:deployments"))?.version!==row.version) return false;
  } else if(messages.length) return false;
  const taskRefs=record.evidence.filter(ref=>ref.sourceId.startsWith("task:"));
  if(taskId){
    if(record.requesterId!==caller.accountId || record.executor.kind!=="user" ||
      taskRefs.length!==1 || taskRefs[0]?.sourceId!==taskResource(taskId)) return false;
    const scope={area:"personal" as const,installationId:caller.installationId,ownerId:caller.accountId};
    const row=await new WorkspaceStore(revisions,scope).read<PersonalTask>(scope,taskResource(taskId));
    if(!row || row.value.id!==taskId || row.value.ownerId!==caller.accountId ||
      row.value.installationId!==scope.installationId || row.value.status==="deleted" ||
      String(row.version)!==taskRefs[0].revision) return false;
  } else if(taskRefs.length) return false;
  const refs=record.evidence.filter(ref=>!ref.sourceId.startsWith("task:") && !ref.sourceId.startsWith("message:"));
  if(!refs.length) return true;
  const {issueKey,projectId}=record.target;
  if(!issueKey) return false;
  const issue=await jiraEvidence.issue(issueKey);
  const parsed=z.object({id:z.string().regex(/^[1-9]\d*$/),key:z.literal(issueKey)}).safeParse(issue);
  if(!parsed.success) return false;
  let initial=true;
  const snapshot=await collectEvidence({projectId,issueId:parsed.data.id},
    {issue:async()=>{
      if(!initial) return jiraEvidence.issue(issueKey);
      initial=false;
      return issue;
    },comments:jiraEvidence.comments});
  return snapshot.ok && refs.every(ref=>snapshot.sources.some(source=>
    source.sourceId===ref.sourceId && source.revision===ref.revision));
}

export function liveApprovals(revisions:RevisionStore, caller:Caller, reportSink?:ApprovalsHostDeps["reportSink"]):ApprovalsHostDeps {
  const {accountId}=caller;
  const volume=new RevisionWriteVolume(revisions);
  return {
    revisions,reportSink,
    teamMessage:async(roomId,messageId)=>caller.projectId && caller.moduleKey==="docket-project"
      ? verifiedMessage(revisions,{area:"project",projectId:caller.projectId,installationId:caller.installationId},
        caller,roomId,messageId) : null,
    captureConversation:async(projectId,roomId,messageId)=>{
      if(caller.projectId && projectId!==caller.projectId) return null;
      return conversationEvidence(revisions,{area:"project",projectId,installationId:caller.installationId},
        caller,roomId,messageId);
    },
    access:()=>({accountId,
      writeGuardResource:record=>record.links.conversationId?"messenger:deployments":undefined,
      current:record=>!!record.links.conversationId ||
        (record.visibility!=="team" && record.executor.kind==="user"),
      async executionVersion(record){
        if(!["approved","claimed"].includes(record.history.at(-1)?.kind ?? "")) return undefined;
        const {installationId}=caller;
        const row=await revisions.read<Ledger>({area:"execution",installationId},"ledger");
        const controls=row?.value.controls;
        if(row?.value.safety.stopped || (controls && (
          stopCheck(controls)({installationId,kind:"personal",ownerAccountId:accountId}) ||
          stopCheck(controls)({installationId,kind:"project",projectId:record.target.projectId})
        ))) throw Error("STOPPED");
        return row?.version ?? 0;
      },
      async revalidate(record,op){
        if(op==="read") return currentSources(record,revisions,caller);
        if(["approved","claimed"].includes(record.history.at(-1)?.kind ?? "") &&
          ((record.visibility!=="private" && record.visibility!=="team") || record.executor.userId!==accountId || record.action!=="save_memory" || record.executor.kind!=="user")) return false;
        const version=await forgeTargetVersion(record.target);
        return version!==null && (record.status==="cancelled" || version===record.target.sourceVersion) &&
          currentSources(record,revisions,caller);
      }
    }),
    ports:{
      clock:{now:Date.now},ids:{next:randomUUID},targets:{async currentVersion(target){
        // A second read can lose access after canViewTarget. Do not reuse that earlier grant.
        const version=await forgeTargetVersion(target);
        if(version===null) throw Error("NOT_AVAILABLE");
        return version;
      }},
      permissions:{
        jiraPermission:async(id,action,target)=>id===accountId && action==="save_memory" &&
          await forgeTargetVersion(target) ? "granted" : "denied",
        isEligibleApprover:async(id,record)=>id===accountId &&
          record.requirements.some(req=>req.approvers.includes(id)) &&
          (await forgePermissions(accountId).project(accountId,record.target.projectId))?.browse===true,
        canViewTarget:async(id,target)=>id===accountId && await forgeTargetVersion(target)?"granted":"denied"
      },
      policy:{async load(installationId,{projectId},executor) {
        if(installationId!==caller.installationId || executor.kind!=="user" || executor.userId!==accountId ||
          (caller.projectId && caller.projectId!==projectId) ||
          !(await forgePermissions(accountId).project(accountId,projectId))?.browse) throw Error("NOT_AVAILABLE");
        const jiraWritesInWindow=await volume.count(installationId,projectId,Date.now(),JIRA_WRITE_WINDOW_MS);
        return {
          policy:{layers:[FIRST_INTEGRATION_LAYER],rules:[],limits:{
            maxJiraWritesPerWindow:ceiling(installationId,projectId),maxNotificationsPerWindow:0
          }},
          usage:{jiraWritesInWindow,notificationsInWindow:0,ruleRuns:{}}
        };
      }}
    }
  };
}
