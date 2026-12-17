import {createHash} from "node:crypto";
import {aiTaskView,decideAiAccess,isInstant,type AiTaskView,type PersonalTask,type TeamInfo}
  from "../domain/workspace/index.js";
import type {DelegationRequest} from "../domain/delegation.js";
import {CollaborationService,type CollaborationGrant} from "./collaboration.js";
import type {RevisionStore} from "./storage.js";

type Field = "description"|"notes"|"attachments";
export interface WorkspaceDelegationRequest {
  installationId:string;
  accountId:string;
  taskId:string;
  teamId:string;
  deadline:number;
  members:readonly string[];
  mode?:DelegationRequest["mode"];
  fields?:readonly Field[];
}

export interface WorkspaceGrantSource extends Pick<CollaborationGrant,
  "now"|"deadline"|"enabled"|"approvalValid"|"approvalVersion"|"stopEpoch"|"budgetAvailable"> {
  task:PersonalTask|null;
  team:TeamInfo|null;
  canReadRun?:(target:string,ref:string)=>boolean;
}

/** Server-only. Use the latest owner task and directory for each grant, including
 * the worker's final preflight. Never accept policy, team or references from the UI. */
export class WorkspaceDelegation {
  readonly collaboration:CollaborationService;
  private readonly request:WorkspaceDelegationRequest;

  constructor(store:RevisionStore, request:WorkspaceDelegationRequest,
              private readonly refresh:()=>WorkspaceGrantSource) {
    this.request=structuredClone(request);
    this.collaboration=new CollaborationService(store,this.grant);
  }

  private resolve() {
    const {installationId,accountId,taskId,teamId,deadline,members,mode="assist",fields=[]}=this.request;
    const current=this.refresh();
    const {task,team,enabled,approvalValid,approvalVersion,stopEpoch,now,budgetAvailable}=current;
    if (!task || !team || task.id!==taskId || task.ownerId!==accountId ||
        task.installationId!==installationId || task.status!=="open" ||
        !["agents","teams","default_team"].includes(task.access.mode) ||
        !["assist","partial","full","monitor"].includes(mode) ||
        !Array.isArray(members) || !members.length || members.length>15 ||
        new Set(members).size!==members.length || members.includes(accountId) ||
        !Array.isArray(fields) || fields.length>3 || new Set(fields).size!==fields.length ||
        fields.some(f=>!["description","notes","attachments"].includes(f)) ||
        current.deadline!==deadline || now>=deadline || enabled!==true || approvalValid!==true ||
        ![approvalVersion,stopEpoch,task.accessVersion,now,deadline].every(n=>Number.isSafeInteger(n)&&n>=0))
      throw Error("NOT_AVAILABLE");

    const granted=task.access.grantedAt[teamId];
    if (task.access.mode!=="agents" && granted!==undefined && !isInstant(granted))
      throw Error("NOT_AVAILABLE");
    const assignments=members.map(agentId=>{
      const principal={agentId,teamId};
      const matches=team.members.filter(m=>m.agentId===agentId);
      const member=matches[0];
      if (!member || matches.length!==1 || !isInstant(member.joinedAt) ||
          !decideAiAccess(task,principal,team).allowed ||
          fields.some((f:Field)=>f!=="description" &&
            (task.access.fields[f]!==true || !decideAiAccess(task,principal,team,f).allowed)))
        throw Error("NOT_AVAILABLE");
      return [agentId,member.joinedAt];
    });

    const view=aiTaskView(task);
    const input:Pick<AiTaskView,"taskId"|"accessVersion"|"title"> & Partial<Pick<AiTaskView,Field>>={
      taskId,accessVersion:task.accessVersion,title:view.title
    };
    if (fields.includes("description")) input.description=view.description;
    if (fields.includes("notes")) input.notes=view.notes;
    if (fields.includes("attachments")) input.attachments=view.attachments;
    const ref="personal:"+createHash("sha256").update(JSON.stringify([
      installationId,accountId,teamId,assignments,mode,task.updatedAt,input,approvalVersion,stopEpoch
    ])).digest("hex");
    const grant:CollaborationGrant={
      scope:{area:"personal",installationId,ownerId:accountId},actor:accountId,owner:accountId,
      taskId,teamId,rootTaskId:taskId,deadline,now,stopEpoch,approvalValid,approvalVersion,enabled,
      accessVersion:task.accessVersion,budgetAvailable:budgetAvailable===true,offsetMinutes:0,
      allowDraft:false,shareable:()=>false,
      permitted:(target,refs)=>(target===accountId || members.includes(target)) && refs.length>0 &&
        refs.every(r=>r===ref || (/^run:[a-f0-9]{64}$/.test(r) && current.canReadRun?.(target,r)===true))
    };
    return {grant,input,ref};
  }

  readonly grant=():CollaborationGrant=>this.resolve().grant;

  async start(idempotencyKey:string) {
    const {grant,ref}=this.resolve();
    const {taskId,rootTaskId,teamId,actor,deadline}=grant;
    return this.collaboration.transition({type:"delegate",expectedVersion:0,idempotencyKey,
      members:this.request.members,task:{taskId,rootTaskId,teamId,deadline,path:[],origin:"tasks",
        requester:actor,reportTo:actor,mode:this.request.mode??"assist",strategy:"auto",recurrence:"once",
        goal:"Analyze the authorized personal task.",completion:"Return findings for owner review.",
        sourceRefs:[ref]}});
  }

  async inputFor(intentId:string) {
    const {plan,type}=await this.collaboration.claimedPlan(intentId);
    const {grant,input,ref}=this.resolve();
    if (type!=="delegate" || !plan.sourceRefs.includes(ref) || !this.request.members.includes(plan.target) ||
        !grant.permitted(plan.target,plan.sourceRefs)) throw Error("NOT_AVAILABLE");
    return input;
  }
}
