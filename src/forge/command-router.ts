import { createHash } from "node:crypto";
import { z } from "zod";
import { ChatStore, chatRequest, type RoomGrant, type RoomProvider } from "./chat";
import { MessengerWorkflow, type WorkflowRuntime } from "./messenger-workflow";
import { wake } from "./schedule-index";
import type { RevisionStore } from "./storage";

const denied={ok:false,code:"NOT_AVAILABLE"} as const;
const id=z.string().min(1).max(255);
const intervention=z.strictObject({
  scopeKey:id,roomId:id,requestId:id,
  action:z.strictObject({type:z.literal("workflow"),messageId:id,event:z.unknown()})
});
const draft=z.object({text:z.string().trim().min(1).max(12000),threadId:id.optional(),
  sendAt:z.number().int().positive().optional()}).passthrough();

export type RuntimeProvider = (actor:Parameters<RoomProvider>[0],location:{
  roomId:string;scopeKey:string;messageId:string
},scope?:RoomGrant["scope"])=>Promise<WorkflowRuntime|null>;

export async function routeChat(store:RevisionStore,provider:RoomProvider,actor:Parameters<RoomProvider>[0],
  input:unknown,control:(grant:RoomGrant)=>Promise<{version:number;epoch:string;stopped:boolean}>,runtime?:RuntimeProvider) {
  const workflow=new MessengerWorkflow(store,provider);
  const change=intervention.safeParse(input);
  if (change.success) {
    const {scopeKey,roomId,action}=change.data;
    const target={scopeKey,roomId,messageId:action.messageId};
    const bound=await runtime?.(actor,target);
    const service=bound ? new MessengerWorkflow(store,provider,Date.now,bound) : workflow;
    if (action.event==="details") return {ok:true,workflow:await service.details(actor,target)};
    if (action.event==="status") return {ok:true,workflow:await service.status(actor,target)};
    const result=await service.advance(actor,target,action.event,change.data.requestId);
    if (bound) for (const intent of result.pending) await service.dispatch(actor,target,"enqueue",intent);
    return {ok:true,workflow:result};
  }
  const parsed=chatRequest.safeParse(input);
  if (!parsed.success) return denied;
  const {scopeKey,roomId,action,requestId}=parsed.data;
  const grant=await provider(actor,roomId);
  if (!grant || grant.scopeKey!==scopeKey || !grant.current()) return denied;
  const key=createHash("sha256").update(JSON.stringify([actor.accountId,requestId])).digest("hex");
  const chat=new ChatStore(store,provider);
  if (action.type==="send") {
    const message=draft.parse(action.message);
    const [command,...args]=message.text.split(/\s+/);
    if (!grant.canSend || (command!.startsWith("/") && !grant.allowedCommands.some(c=>c===command))) return denied;
    if (message.sendAt!==undefined) {
      if (command==="/schedule") message.text=message.text.slice(command.length).trim();
      if (!message.text || (command==="/schedule" && message.text.startsWith("/")) || !grant.guard) return denied;
      const safety=await control(grant);
      if (safety.stopped) return denied;
      const scheduled=new ChatStore(store,async (subject,id)=>{
        const current=await provider(subject,id);
        return current?.guard && {...current,deliveryEpoch:safety.epoch,
          guard:{...current.guard,executionVersion:safety.version}} || null;
      });
      const result=await scheduled.apply(actor,{...parsed.data,action:{type:"send",message}});
      if (!result.ok) return denied;
      try {
        await wake(store,{scope:grant.scope,roomId,scopeKey,accountId:actor.accountId,
          id:roomId+":"+key,epoch:safety.epoch,due:message.sendAt});
        return {ok:true,intent:"/schedule"};
      } catch { return {ok:true,refreshRequired:true}; }
    }
    if (command==="/schedule") return denied;
    if (command==="/status" || command==="/stop") {
      const messageId=message.threadId ?? args[0];
      if (!messageId || args.length>(message.threadId ? 0 : 1)) return denied;
      const target={scopeKey,roomId,messageId};
      const bound=command==="/status" ? await runtime?.(actor,target) : null;
      const service=bound ? new MessengerWorkflow(store,provider,Date.now,bound) : workflow;
      return {ok:true,intent:command,workflow:command==="/status" ? await service.status(actor,target)
        : await workflow.advance(actor,target,{type:"stop"},requestId)};
    }
    if (command==="/skill" || command==="/remember" || command==="/approval") {
      return {ok:true,intent:command,page:command==="/skill"?"Skills":command==="/remember"?"Knowledge":"Approval Inbox"};
    }
    if (command==="/summary" || command==="/help") return {ok:true,intent:command};
    if (command!.startsWith("/") && !args.length) return denied;
  }
  const result=await chat.apply(actor,parsed.data);
  if (!result.ok || !result.intent) return result;
  if (result.intent==="/skill") return {...result,page:"Skills"};
  try {
    const target={scopeKey,roomId,messageId:key};
    const bound=await runtime?.(actor,target);
    const service=bound ? new MessengerWorkflow(store,provider,Date.now,bound) : workflow;
    const receipt=await service.apply(actor,target);
    if (bound) {
      for (const intent of receipt.pending) await service.dispatch(actor,target,"enqueue",intent);
    }
    return {...result,workflow:receipt};
  } catch {
    // The message commit may already be visible. Never resubmit on an uncertain acknowledgement.
    return {...result,unconfirmed:true};
  }
}
