import {validCommandInput} from "../domain/messenger";
import { createHash } from "node:crypto";
import { z } from "zod";
import { ChatStore, chatRequest, reviewPair, type RoomGrant, type RoomProvider } from "./chat";
import {replyAccess} from "./reply-access";
import { MessengerWorkflow, type WorkflowRuntime } from "./messenger-workflow";
import { wake } from "./schedule-index";
import type { RevisionStore } from "./storage";

const denied={ok:false,code:"NOT_AVAILABLE"} as const;
const id=z.string().min(1).max(255);
const intervention=z.strictObject({
  scopeKey:id,roomId:id,requestId:id,
  action:z.strictObject({type:z.literal("workflow"),messageId:id,event:z.unknown()})
});
const continuation=z.strictObject({
  scopeKey:id,roomId:id,requestId:id,
  action:z.strictObject({type:z.literal("continue-review"),stage:z.enum(["pm","deliver"]),consent:id})
});
const draft=z.object({text:z.string().trim().min(1).max(12000),threadId:id.optional(),
  sendAt:z.number().int().positive().optional()}).passthrough();

export type RuntimeProvider = (actor:Parameters<RoomProvider>[0],location:{
  roomId:string;scopeKey:string;messageId:string
},scope?:RoomGrant["scope"])=>Promise<WorkflowRuntime|null>;

export async function relayOffer(grant:RoomGrant,actor:Parameters<RoomProvider>[0],runtime?:RuntimeProvider) {
  const {room,scopeKey,scope}=grant;
  if (!runtime || !grant.current() || !grant.canSend || room.kind!=="team" || !room.leaderId ||
      scope.area!=="personal" || scope.ownerId!==actor.accountId || !grant.allowedCommands.includes("/assign")) return;
  const agents=room.members.filter(m=>m.kind==="agent");
  const leader=agents.find(m=>m.id===room.leaderId);
  if(!leader || agents.length<3 || agents.length>4) return;
  const route=[leader,...agents.filter(m=>m!==leader)];
  const names=route.map(m=>m.name);
  if(names.some(name=>!name.trim() || /[@\r\n=]/.test(name) || /^(leader|everyone)$/i.test(name)) ||
      new Set(names.map(n=>n.toLowerCase())).size!==names.length) return;
  const ids=route.map(m=>m.id);
  const bound=await runtime(actor,{roomId:room.id,scopeKey,messageId:"relay-preview"}).catch(()=>null);
  if(!bound?.relayAllowed?.(room.teamId,ids) || !grant.current()) return;
  const code=bound.relayCode??createHash("sha256").update(JSON.stringify([scopeKey,room.id,room.teamId,ids,names])).digest("hex");
  return {names,code};
}

export async function routeChat(store:RevisionStore,provider:RoomProvider,actor:Parameters<RoomProvider>[0],
  input:unknown,control:(grant:RoomGrant)=>Promise<{version:number;epoch:string;stopped:boolean}>,runtime?:RuntimeProvider) {
  const workflow=new MessengerWorkflow(store,provider);
  const next=continuation.safeParse(input);
  if(next.success){
    const {scopeKey,roomId,requestId,action}=next.data;
    const grant=await provider(actor,roomId);
    if(!grant || grant.scopeKey!==scopeKey || !reviewPair(grant) || action.consent!==replyAccess(grant).code) return denied;
    const key=createHash("sha256").update(JSON.stringify([actor.accountId,requestId])).digest("hex");
    const {replyToMessage}=await import("./plain-reply.js");
    const report=await replyToMessage(store,provider,actor,grant,key,action.stage);
    return typeof report==="string"?{ok:true,report}:denied;
  }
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
    if(action.relayCode || /(?:^|\s)strategy=relay(?:\s|$)/.test(message.text) && /^\/assign\s/.test(message.text)){
      const offer=await relayOffer(grant,actor,runtime);
      if(!offer || action.relayCode!==offer.code || action.teamReport || message.threadId || message.quoteId ||
          message.sendAt || (message.refs!==undefined && (!Array.isArray(message.refs) || message.refs.length))) return denied;
      const prefix="/assign strategy=relay @leader "+offer.names.slice(1).map(n=>"@"+n).join(" ")+" ";
      const goal=message.text.slice(prefix.length);
      if(!message.text.startsWith(prefix) || !goal.trim() || /(?:^|\s)(?:@|strategy=|mode=)/.test(goal)) return denied;
    }
    if(action.teamReport && (!reviewPair(grant) || action.consent!==replyAccess(grant).code ||
      message.text.startsWith("/") || /(?:^|\s)@/.test(message.text) || message.threadId || message.quoteId ||
      message.sendAt || (message.refs!==undefined && (!Array.isArray(message.refs) || message.refs.length)))) return denied;
    const [command,...args]=message.text.split(/\s+/);
    if (!grant.canSend || (command!.startsWith("/") && !grant.allowedCommands.some(c=>c===command))) return denied;
    if (!validCommandInput(message.text,message.threadId,message.sendAt!==undefined)) return denied;
    if (message.sendAt!==undefined) {
      if (command==="/schedule") message.text=message.text.slice(command.length).trim();
      if (!grant.guard) return denied;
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
    if (command==="/status" || command==="/stop") {
      const messageId=message.threadId ?? args[0];
      if (!messageId) return denied;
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
  }
  const result=await chat.apply(actor,parsed.data);
  if (!result.ok) return result;
  if (!result.intent) {
    if (action.type==="send" && grant.scope.area==="personal" && (!grant.production || action.consent)) {
      try {
        const {replyToMessage}=await import("./plain-reply.js");
        const reply=await replyToMessage(store,provider,actor,grant,key,action.teamReport?"qa":undefined);
        if(!reply) return {...result,replyUnavailable:true};
        if(typeof reply==="string") return {...result,report:reply};
      } catch { return {...result,replyUnavailable:true}; }
    }
    return result;
  }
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
