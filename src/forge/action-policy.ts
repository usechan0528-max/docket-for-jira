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

export function liveApprovals(revisions:RevisionStore, caller:Caller):ApprovalsHostDeps {
  const {accountId}=caller;
  const volume=new RevisionWriteVolume(revisions);
  return {
    revisions,
    access:()=>({accountId,current:(record,op)=>op==="read" && !record.evidence.length &&
      !record.links.taskId && !record.links.conversationId}),
    ports:{
      clock:{now:Date.now},ids:{next:randomUUID},targets:{async currentVersion(target){
        // A second read can lose access after canViewTarget. Do not reuse that earlier grant.
        const version=await forgeTargetVersion(target);
        if(version===null) throw Error("NOT_AVAILABLE");
        return version;
      }},
      permissions:{
        jiraPermission:async()=>"denied",isEligibleApprover:async()=>false,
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
