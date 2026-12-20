import { channelGeneration } from "./channel-controls";
import { createHash } from "node:crypto";
import { z } from "zod";
import { meetingTypes } from "../domain/meetings.js";
import type { Ledger } from "../domain/runs.js";
import { toReportPolicy, type ReportPolicy } from "../domain/reports.js";
import { StudioReportingStore } from "./studio-reporting.js";
import { commandReport, workflowReport, type WorkflowReportSource } from "./studio-report-runtime.js";
import type { DeliveryOutcome, OutgoingReport } from "./studio-report-delivery.js";
import { resource, type RoomProvider, type Stored } from "./chat.js";
import { CollaborationService, type CollaborationGrant } from "./collaboration.js";
import { CollaborationDispatcher } from "./dispatch.js";
import type { Authority } from "./worker.js";
import type { RevisionStore } from "./storage.js";

const id = z.string().trim().min(1).max(255);
const location = z.strictObject({roomId:id,scopeKey:id,messageId:id});
const change = z.union([
  z.strictObject({type:z.literal("assignment-control"),operation:z.enum(["pause","resume","stop"]),
    taskId:id,expectedVersion:z.number().int().positive()}),
  z.strictObject({type:z.enum(["pause","resume","accept","rework","flush","stop"])}),
  z.strictObject({type:z.literal("agenda"),agenda:z.string().trim().min(1).max(12000)}),
  z.strictObject({type:z.enum(["retry","add-member"]),member:id}),
  z.strictObject({type:z.literal("reassign"),from:id,to:id})
]);
const delegateOptions=z.strictObject({
  mode:z.enum(["assist","partial","full","monitor"]).optional(),
  strategy:z.enum(["auto","relay","sequential","parallel","review","discussion","reactive"]).optional()
});
const meetingOptions=z.strictObject({mode:z.enum(["independent","structured","moderated"]).optional()});

function options(text:string) {
  const values:Record<string,string>={};
  for (const match of text.matchAll(/(?:^|\s)(mode|strategy)=(\S*)/g)) {
    const name=match[1]!;
    if (Object.hasOwn(values,name)) deny();
    values[name]=match[2]!;
  }
  return values;
}

// Only an explicit command authored in the current room can create a weekly plan.
// The plan does not grant authority to spend or post on future occurrences.
const days=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
function weeklyAssignment(text:string,threadId:string) {
  const prefix=/^(?:@\S+\s+)+([A-Z][A-Z0-9_]*-\d+)\s+every\s+/i.exec(text);
  if (!prefix) return;
  const time=/^([a-z]+)\s+(\d{1,2})(?::(\d{2}))?\s+(KST|UTC)\s+([\s\S]+)$/i.exec(text.slice(prefix[0].length));
  if (!time) deny();
  const weekday=days.findIndex(day=>day.toLowerCase()===time[1]!.toLowerCase());
  const hour=Number(time[2]), minute=Number(time[3]??0), zone=time[4]!.toUpperCase();
  if (weekday<0 || hour>23 || minute>59 || !time[5]!.trim()) deny();
  const schedule=days[weekday]+" "+String(hour).padStart(2,"0")+":"+String(minute).padStart(2,"0")+" "+zone;
  return {
    weekly:{target:prefix[1]!.toUpperCase(),schedule,threadId},
    completion:time[5]!.trim(),
    next(now:number) {
      const offset=zone==="KST"?9*3600000:0;
      const local=new Date(now+offset);
      const day=local.getUTCDate()+(weekday-local.getUTCDay()+7)%7;
      const due=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),day,hour,minute)-offset;
      return due>now?due:due+7*86400000;
    }
  };
}

type Actor = Parameters<RoomProvider>[0];
type Location = z.infer<typeof location>;
type Receipt = Awaited<ReturnType<CollaborationService["transition"]>>;
const hash = (v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
function deny(): never { throw Error("NOT_AVAILABLE"); }

/** Trusted server dependencies only. The default creates reviewable plans without
 * any model, tool, posting or notification authority. */
export interface WorkflowRuntime {
  relayCode?:string;
  relayAllowed?:(team:string,targets:string[])=>boolean;
  publish:(callId:string)=>Promise<void>;
  recover?:(callId:string)=>Promise<void>;
  authority:(job:Parameters<Authority>[0],facts?:readonly {sourceId:string;text:string}[])=>ReturnType<Authority>;
  current:()=>boolean;
  budgetAvailable:()=>boolean;
  reports?: Pick<ReportPolicy,"allowDraft"|"quiet"|"offsetMinutes"|"urgentOverride"|
    "escalateAfterMs"|"reminderMs"|"snoozeUntil">;
  /** Proactive report delivery (P08). Each event is replay-safe; a failure never fails the command. */
  reportEvents?: { emit:(owner:{installationId:string;accountId:string},report:OutgoingReport)=>Promise<DeliveryOutcome> };
}

export class MessengerWorkflow {
  constructor(private readonly store:RevisionStore, private readonly provider:RoomProvider,
              private readonly clock:()=>number=Date.now, private readonly runtime?:WorkflowRuntime) {}

  private async open(actor:Actor,input:Location,create=false) {
    const parsed=location.safeParse(input);
    if (!parsed.success) deny();
    const {roomId,messageId,scopeKey}=parsed.data;
    const channel=await this.provider(actor,roomId);
    const {installationId,accountId}=actor;
    if (!channel?.current() || !channel.canSend || channel.scopeKey!==scopeKey ||
        channel.scope.installationId!==installationId || channel.room.installationId!==installationId ||
        channel.room.id!==roomId || (channel.scope.area==="personal" && channel.scope.ownerId!==accountId) ||
        !channel.room.members.some(m=>m.kind==="human" && m.id===accountId)) deny();
    const {room,scope}=channel;
    const stored=await this.store.read<Stored>(scope,resource(channel));
    const message=stored?.value.messages.find(m=>m.id===messageId);
    if (!message || message.sender!==accountId || message.sendAt!==undefined ||
        !message.command || !channel.allowedCommands.includes(message.command) ||
        !["/task","/assign","/review","/meeting","/report"].includes(message.command) ||
        (message.command==="/meeting" && room.kind==="dm")) deny();
    const text=message.text.slice(message.command.length).trim();
    if (!text) deny();
    const recurring=message.command==="/assign" ? weeklyAssignment(text,message.threadId??messageId) : undefined;
    const agents=room.members.filter(m=>m.kind==="agent").map(m=>m.id);
    if (!agents.length || message.targets.some(target=>!agents.includes(target))) deny();
    const readable=(target:string)=>channel.current() && channel.canSend &&
      (target===accountId || agents.includes(target)) && message.audience.includes(target) &&
      message.dependencies.every(r=>channel.canRead(target,r)===true);
    if (!readable(accountId) || !message.targets.every(readable)) deny();

    const taskId=hash([installationId,accountId,room.teamId,roomId,messageId]);
    const source="message:"+taskId;
    const execution=await this.store.read<Ledger>({installationId,area:"execution"},"ledger");
    const ledger=execution?.value;
    if (channel.guard?.executionVersion!==undefined && channel.guard.executionVersion!==(execution?.version ?? 0)) deny();
    const guard=channel.guard && {...channel.guard,executionVersion:execution?.version ?? 0};
    const generation=channelGeneration(ledger,channel,taskId);
    if (!generation) deny();
    const stopEpoch=ledger?.safety.stopEpoch ?? 0;
    const key="messenger-workflow:"+taskId;
    const binding=hash([scopeKey,generation,message.text,message.targets,message.dependencies]);
    type Binding={binding:string;deadline:number};
    const existing=await this.store.read<Binding>(scope,key);
    if (!existing && !create) deny();
    // Bind the deadline and generation once, even across simultaneous starts.
    const origin=existing?.value ?? await this.store.transition<Binding|null,Binding>(scope,key,null,old=>{
      if (!readable(accountId)) deny();
      const now=this.clock();
      const state=old ?? {binding,deadline:recurring?.next(now)??now+86400000};
      return {state,result:state};
    },guard);
    if (origin.binding!==binding) deny();
    const validRef=(ref:string)=>ref===source || !!ledger?.jobs.some(job=>
      job.taskId===taskId && job.rootTaskId===taskId && job.teamId===room.teamId &&
      job.stopEpoch===stopEpoch && job.phase==="completed" && job.result && ref==="run:"+job.callId);
    const context={taskId,rootTaskId:taskId,teamId:room.teamId,deadline:origin.deadline};
    // Who is told about what is the owner's saved choice (P08). Until it is saved, the trusted runtime
    // schedule and the domain defaults apply. The fallback is only the one the owner configured.
    const saved=await new StudioReportingStore(this.store,this.clock)
      .get({scopeType:"personal",ownerAccountId:accountId,installationId});
    const policy=saved.version>0 ? toReportPolicy(saved.settings,{owner:accountId} as Parameters<typeof toReportPolicy>[1]) : undefined;
    const reportSettings=policy ? {routes:policy.routes,quiet:policy.quiet,urgentOverride:policy.urgentOverride,
      snoozeUntil:policy.snoozeUntil,escalateAfterMs:policy.escalateAfterMs,reminderMs:policy.reminderMs,watched:policy.watched} : {};
    // A team channel is this room, never a DM, and only while every person in it may read the evidence.
    const channelId=room.kind!=="dm" ? roomId : undefined;
    const channelReadable=()=>channel.current() && room.members.filter(m=>m.kind==="human")
      .every(m=>message.dependencies.every(r=>channel.canRead(m.id,r)===true));
    const refresh=():CollaborationGrant=>({
      ...this.runtime?.reports,...reportSettings,...context,scope,guard,owner:accountId,actor:accountId,
      confirmed:!!recurring,stopEpoch,approvalVersion:1,accessVersion:guard?.version ?? 1,now:this.clock(),
      approvalValid:readable(accountId),enabled:channel.current() && (this.runtime?.current() ?? true),
      permitted:(target,refs)=>(readable(target) || (target===channelId && channelReadable())) &&
        refs.length>0 && refs.every(validRef),
      shareable:ref=>room.kind!=="dm" && validRef(ref),
      allowDraft:this.runtime?.reports?.allowDraft===true,
      budgetAvailable:this.runtime?.budgetAvailable()===true,
      offsetMinutes:this.runtime?.reports?.offsetMinutes ?? 0,leader:room.leaderId,
      channel:channelId,
      fallback:!policy || saved.settings.leaderFallback==="personal" ? accountId : undefined
    });
    const service=new CollaborationService(this.store,refresh);
    const finish=async ({version,status,pending,assignment}:Receipt)=>{
      const latest=await this.provider(actor,roomId);
      const current=(await this.store.read<Ledger>({installationId,area:"execution"},"ledger"))?.value;
      if (!latest?.current() || latest.scopeKey!==scopeKey || !latest.canSend ||
          !message.dependencies.every(r=>latest.canRead(accountId,r)) ||
          channelGeneration(current,latest,taskId)!==generation || !readable(accountId)) deny();
      return {taskId,version,status,pending,...(assignment?{assignment}:{}),
        ...(["/task","/assign","/review"].includes(message.command!)?{reportThreadId:message.threadId??messageId}:{})};
    };
    const reportSource:WorkflowReportSource={taskId,rootTaskId:taskId,teamId:room.teamId,scope,roomId,roomKind:room.kind,scopeKey,
      dependencies:message.dependencies,stopEpoch,...(message.targets[0]?{agentId:message.targets[0]}:{})};
    return {service,refresh,finish,recurring,room,agents,message,text,ledger,reportSource,
      context:{...context,path:[],sourceRefs:[source]}};
  }

  private async emit(actor:Actor,report:OutgoingReport|null) {
    if(!report || !this.runtime?.reportEvents) return;
    await this.runtime.reportEvents.emit({installationId:actor.installationId,accountId:actor.accountId},report).catch(()=>undefined);
  }

  async apply(actor:Actor,input:Location) {
    const {service,finish,recurring,room,agents,message,text,context,reportSource}=await this.open(actor,input,true);
    const base={expectedVersion:0,idempotencyKey:"start:"+context.taskId};
    const reportTo=actor.accountId;
    const first=text.split(/\s/,1)[0];
    const selected=message.targets;
    if (message.command==="/meeting") {
      const settings=meetingOptions.safeParse(options(text));
      if (!settings.success) deny();
      const type=meetingTypes.find(t=>t===first) ?? "general";
      return finish(await service.transition({...base,type:"meeting",meeting:{...context,agenda:text,type,mode:settings.data.mode,
        reportTo,facilitator:reportTo,automatic:!selected.length,members:selected.length?selected:agents.slice(0,3)}}));
    }
    if (message.command==="/report") {
      const severity=(["Critical","High","Normal","Low","Info"] as const).find(s=>s===first) ?? "Normal";
      const receipt=await finish(await service.transition({...base,type:"report",event:{...context,
        severity,version:1,incidentId:context.taskId}}));
      await this.emit(actor,commandReport(reportSource,severity,text));
      return receipt;
    }
    const settings=delegateOptions.safeParse(options(text));
    if (!settings.success) deny();
    if (settings.data.strategy==="relay") {
      // Ordinary chat expands groups and deduplicates mentions. A relay requires an explicit acyclic route.
      const mentions=[...text.matchAll(/(?:^|\s)@/g)];
      if (message.command!=="/assign" || !room.leaderId || selected[0]!==room.leaderId ||
          recurring || mentions.length!==selected.length) deny();
      for (const [index,mention] of mentions.entries()) {
        const agent=room.members.find(m=>m.kind==="agent" && m.id===selected[index]);
        const tail=text.slice(mention.index!+mention[0].length).toLowerCase();
        const names=index===0 ? ["leader",agent?.name] : [agent?.name];
        if (!names.some(name=>name && tail.startsWith(name.toLowerCase()) &&
            /^(?:$|[\s,.:;!?])/.test(tail.slice(name.length)))) deny();
      }
    }
    const members=selected.length?selected:room.leaderId?[room.leaderId]:agents.length===1?agents:deny();
    return finish(await service.transition({...base,type:"delegate",members,task:{...context,
      mode:settings.data.mode ?? (message.command==="/assign"?"full":"assist"),
      strategy:settings.data.strategy ?? (message.command==="/review" && members.length===2?"review":"auto"),
      requester:reportTo,reportTo,goal:text,completion:recurring?.completion??"Return findings for owner review.",
      origin:"messenger",...(recurring?{weekly:recurring.weekly,recurrence:"weekly"}:{recurrence:"once"})}}));
  }

  details(actor:Actor,input:Location) {
    return this.inspect(actor,input,"details");
  }

  status(actor:Actor,input:Location) {
    return this.inspect(actor,input,"status");
  }

  private async inspect(actor:Actor,input:Location,mode:"details"|"status") {
    const {service,finish,context,ledger,reportSource}=await this.open(actor,input);
    const snapshot=await service.snapshot() ?? deny();
    const task=mode==="details" && snapshot.workflow.type==="delegate" ? snapshot.workflow.value : null;
    const result={...await finish(snapshot),...(task ? {delegation:{
      members:task.members,deadline:task.deadline,recurrence:task.recurrence,completion:task.completion,
      mode:task.mode,strategy:task.strategy
    }} : {})};
    if(snapshot.workflow.type==="delegate")
      await this.emit(actor,workflowReport(reportSource,snapshot.workflow.value.status,snapshot.version));
    if (mode==="details" && !task) return result;
    if (mode==="status" && this.runtime?.recover) {
      for(const job of ledger?.jobs ?? []) {
        if(job.phase!=="queued" || job.taskId!==context.taskId || job.deadline<=this.clock()) continue;
        await service.claimedPlan(job.callId).then(()=>this.runtime!.recover!(job.callId)).catch(()=>undefined);
      }
    }
    // Only return references retained by the current workflow. A superseded
    // opinion, cancelled draft or uncertain charge is never a visible result.
    if(!this.runtime?.current() || !ledger || result.status==="cancelled") return result;
    const flow=snapshot.workflow;
    const refs=new Set(flow.type==="delegate" ? flow.value.outputs.map(o=>o.ref)
      : flow.type==="meeting" ? flow.value.opinions.map(o=>o.ref) : []);
    const proposals=[];
    for(const job of ledger.jobs) {
      if(job.taskId!==context.taskId || job.rootTaskId!==context.taskId || job.teamId!==context.teamId ||
        job.phase!=="completed" || job.stopEpoch!==ledger.safety.stopEpoch || !job.result ||
        !ledger.budget.calls.some(c=>c.id===job.callId && c.status==="settled")) continue;
      if(flow.type==="report") {
        if(!this.runtime.reports?.allowDraft || job.action!=="report-draft" ||
          !await service.claimedPlan(job.callId).catch(()=>null)) continue;
      } else if(!refs.has("run:"+job.callId)) continue;
      const {conclusion,uncertainty,nextAction}=job.result;
      proposals.push({conclusion,uncertainty,nextAction});
    }
    if(!proposals.length) return result;
    if(!this.runtime.current() || (await service.snapshot())?.version!==result.version) deny();
    await finish(snapshot);
    return {...result,proposals};
  }

  stop(actor:Actor,input:Location) { return this.advance(actor,input,{type:"stop"}); }

  async advance(actor:Actor,input:Location,action:unknown,requestId?:string) {
    const parsed=change.safeParse(action);
    if (!parsed.success) deny();
    const {service,finish,context}=await this.open(actor,input);
    const {workflow,version,status}=await service.snapshot() ?? deny();
    const requested=parsed.data;
    if(requested.type==="assignment-control" && (workflow.type!=="delegate" ||
      requested.taskId!==context.taskId || requested.expectedVersion!==version)) deny();
    const event=requested.type==="assignment-control" ? {type:requested.operation} : requested;
    const base={expectedVersion:version,idempotencyKey:requestId ? hash([actor.accountId,requestId]) : hash([version,event])};
    if (workflow.type==="delegate") {
      if (event.type==="stop") return finish(await service.transition({...base,type:"delegate-event",event:{type:"cancel"}}));
      if (event.type==="accept" || event.type==="rework" || event.type==="pause" || event.type==="resume")
        return finish(await service.transition({...base,type:"delegate-event",event:{type:event.type}}));
      if (event.type==="retry") return finish(await service.transition({...base,type:"delegate-event",event:{type:"retry",member:event.member}}));
      if (event.type==="reassign") return finish(await service.transition({...base,type:"delegate-event",event}));
    } else if (workflow.type==="meeting") {
      if (event.type==="stop" || event.type==="pause" || event.type==="resume")
        return finish(await service.transition({...base,type:"meeting-event",event:{type:event.type==="resume"?"resume":"pause"}}));
      if (event.type==="agenda") return finish(await service.transition({...base,type:"meeting-event",event}));
      if (event.type==="add-member") return finish(await service.transition({...base,type:"meeting-event",event:{type:"add-member",member:event.member}}));
    } else if (status!=="cancelled") {
      if (event.type==="stop") return finish(await service.transition({...base,type:"cancel-report"}));
      if (event.type==="flush") return finish(await service.transition({...base,type:"report",event:null}));
    }
    return deny();
  }

  /** Reopen before every queue step so the current room, safety epoch and settled results are checked. */
  async dispatch(actor:Actor,input:Location,operation:"enqueue"|"consume"|"collect",intentId:string) {
    if (!this.runtime) deny();
    const {refresh,finish,reportSource,message}=await this.open(actor,input);
    const runtime=this.runtime;
    const worker=new CollaborationDispatcher(this.store,refresh,runtime.publish,async job=>{
      const fresh=await this.open(actor,input);
      const grant=fresh.refresh();
      if (!grant.permitted(job.target,job.sourceRefs) || grant.stopEpoch!==job.stopEpoch) return null;
      const facts = job.sourceRefs.map(sourceId=>{
        if (sourceId===fresh.context.sourceRefs[0]) return {sourceId,text:fresh.message.text};
        // permitted() has bound this result to the same task, room, team and stop epoch.
        const prior=fresh.ledger?.jobs.find(item=>"run:"+item.callId===sourceId);
        if (!prior?.result || !fresh.ledger?.budget.calls.some(c=>c.id===prior.callId && c.status==="settled")) deny();
        return {sourceId,text:JSON.stringify(prior.result)};
      });
      const authority=await runtime.authority(job,facts);
      if(!authority) return null;
      // Model discovery may outlive a recipient grant. Reopen after the network round trip.
      const latest=await this.open(actor,input);
      const check=latest.refresh();
      if(!check.enabled || !check.approvalValid || check.stopEpoch!==job.stopEpoch ||
         check.accessVersion!==grant.accessVersion || !check.permitted(job.target,job.sourceRefs) ||
         latest.message.text!==fresh.message.text) return null;
      return authority;
    });
    if (operation==="enqueue") return worker.enqueue(intentId);
    if (operation==="consume") return worker.consume(intentId);
    if (operation==="collect") {
      const receipt=await worker.collect(intentId);
      if ("pending" in receipt && (message.command==="/task" || message.command==="/assign" || message.command==="/review")) {
        const report=workflowReport(reportSource,receipt.status,receipt.version);
        if (report && runtime.reportEvents) {
          await finish(receipt);
          await this.emit(actor,report);
        }
      }
      return receipt;
    }
    return deny();
  }
}
