import {randomUUID} from "node:crypto";
import {z} from "zod";
import {ALL_ROLES} from "../domain/library/catalog.js";
import type {BudgetPort,Interpreter} from "../domain/requests/types.js";
import {callModel,reviewCompletion} from "./model.js";
import {selection,type Send} from "./sol-transport.js";
export {selection,complete} from "./sol-transport.js";

export function reserve(used:number) {
  if(!Number.isSafeInteger(used)||used<0||used>=20)throw Error("BUDGET_HELD");
  return used+1;
}

export async function runRole(role:string,send:Send){
  if(!ALL_ROLES.some(r=>r.id===role))throw Error("INVALID_INPUT");
  return callModel(selection,[{sourceId:"sample",text:"Synthetic exercise. A release has no delivery evidence. Identify one missing check. Cite sample."}],
    undefined,role,send);
}

// The synchronous port only issues an intent. The sender must acquire a durable reservation before dispatch.
export function intentBudget():BudgetPort{
  const pending=new Set<string>();
  const finish=(id:string)=>{if(!pending.delete(id))throw Error("INVALID_RESERVATION");};
  return {reserve:()=>{
    const reservationId=randomUUID();
    pending.add(reservationId);
    return {ok:true,reservationId};
  },settle:finish,release:finish};
}

export function projectModel(send:Send):{interpreter:Interpreter;budget:BudgetPort}{
  const budget=intentBudget();
  return {budget,interpreter:{role:"reviewer",modelVersion:selection.model,
    async interpret(input){
      const [title]=input.sources;
      if(input.issueKey!=="DEMO-1" || input.instructions || input.sources.length!==1 ||
         title?.id!=="title" || title.text!=="Docket QA – Completion Check")throw Error("NOT_AVAILABLE");
      const result=await reviewCompletion(selection,"qa",
        {sources:[{sourceId:"title",revision:"1",text:title.text}],status:"미해결"},()=>{},send);
      // A title alone cannot substantiate a request, a delivery or approval.
      z.strictObject({candidates:z.tuple([]),claims:z.tuple([])}).parse(result);
      return {candidates:[],claims:[]};
    }}};
}

export interface TrialLedger {
  used:number;
  calls:{role:string;input:number;output:number;ok:boolean}[];
}

export function trialState():TrialLedger{return {used:0,calls:[]};}
export const trialResource="sol-integration-v1";
export function trialSender(store:import("./storage.js").RevisionStore,installationId:string,
    role:string,check:()=>Promise<unknown>,send:Send):Send{
  const scope={area:"execution" as const,installationId};
  return async body=>{
    let step="authorization";
    try {
      await check();
      step="reservation";
      const index=await store.transition(scope,trialResource,trialState(),state=>{
        const used=reserve(state.used);
        return {state:{used,calls:[...state.calls,{role,input:0,output:0,ok:false}]},result:used-1};
      });
      step="preflight";
      await check();
      step="dispatch";
      const reply=await send(body);
      step="usage";
      const usage=z.object({status:z.literal("completed"),usage:z.object({input_tokens:z.number().int().positive(),
        output_tokens:z.number().int().positive()})}).parse(reply).usage;
      step="revalidation";
      await check();
      step="accounting";
      await store.transition(scope,trialResource,trialState(),state=>{
        if(state.calls[index]?.role!==role || state.calls[index]?.ok)throw Error("STALE");
        state.calls[index]={role,input:usage.input_tokens,output:usage.output_tokens,ok:true};
        return {state,result:true};
      });
      return reply;
    } catch(error){
      console.warn("Sol dispatch stopped",step);
      throw error;
    }
  };
}

export function trialPhases(issues:readonly {issueId:string;phase:string}[],issueId:string){
  return issues.filter(issue=>issue.issueId===issueId).map(issue=>issue.phase);
}
