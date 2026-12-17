import {randomUUID} from "node:crypto";
import {z} from "zod";
import {getReleaseTeam,getTeamRoom,saveReleaseTeam,sendTeamMessage,
  type JiraReader,type ReleaseTeamDeps} from "../domain/release-team/index.js";
import {ReleaseTeamStore} from "./release-store.js";
import type {RevisionStore} from "./storage.js";

const id=z.string().trim().min(1).max(128);
const command=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("load")}),
  z.strictObject({action:z.literal("save"),name:id,reportFormat:z.enum(["brief","detailed"]),
    expectedVersion:z.number().int().positive().nullable(),idempotencyKey:id}),
  z.strictObject({action:z.literal("send"),text:z.string().trim().min(1).max(2000),teamId:id,idempotencyKey:id})
]);
const denied={ok:false} as const;
const disabled=():never=>{throw Error("NOT_AVAILABLE");};

// Project context selects the preset. The team and conversation belong only to the caller.
// Deliberately omit issueRef until an authorized, metered QA/PM worker can accept reviews.
export async function releaseRoom(store:RevisionStore,
  actor:{installationId:string;accountId:string;projectId:string},reader:JiraReader,input:unknown) {
  try {
    const parsed=command.safeParse(input);
    if (!parsed.success) return denied;
    const data=parsed.data;
    const {installationId,accountId,projectId}=actor;
    const deps:ReleaseTeamDeps={
      reader,store:new ReleaseTeamStore(store,actor),clock:{now:()=>new Date().toISOString()},
      ids:{next:prefix=>prefix+"-"+randomUUID()},runs:{enqueue:disabled},
      budget:{reserve:disabled,release:disabled,settle:disabled},
      qa:{role:"qa",modelVersion:"disabled",interpret:disabled},
      pm:{role:"pm",modelVersion:"disabled",synthesize:disabled}
    };
    const result=data.action==="save"
      ? await saveReleaseTeam(deps,actor,{...data,projectId})
      : await getReleaseTeam(deps,actor,{projectId});
    if (!result.ok) return denied;
    const {teamId,name,reportFormat,version}=result.data;
    const team={teamId,name,reportFormat,version};
    if (data.action==="send" && (!teamId || teamId!==data.teamId ||
      !(await sendTeamMessage(deps,actor,data)).ok)) return denied;
    const messages:{id:string;sender:"user"|"pm";text:string}[]=[];
    if (teamId) {
      const room=await getTeamRoom(deps,actor,{teamId});
      if (!room.ok || room.data.team.version!==version) return denied;
      for (const m of room.data.messages) {
        if (!m.taskId && !m.issueId && !m.reportId &&
            ((m.kind==="instruction" && m.sender==="user") || (m.kind==="reply" && m.sender==="pm")))
          messages.push({id:m.messageId,text:m.text,sender:m.sender});
      }
    }
    if (!await reader.canBrowseProject(accountId,installationId,projectId)) return denied;
    return {ok:true as const,data:{team,messages}};
  } catch {return denied;}
}
