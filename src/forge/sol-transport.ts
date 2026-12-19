import {z} from "zod";
import type {ModelSelection} from "./model.js";

export const SOL="gpt-6.2-sol";
export type Send=(body:object)=>Promise<unknown>;
export const selection:ModelSelection={model:SOL,inputRate:2,outputRate:10,mode:"Standard",
  maxInputTokens:4096,maxOutputTokens:768,maxCost:15872};

const response=z.object({status:z.literal("completed"),usage:z.object({
  input_tokens:z.number().int().positive(),output_tokens:z.number().int().positive()}),
  output:z.array(z.discriminatedUnion("type",[
    z.object({type:z.literal("reasoning")}),
    z.object({type:z.literal("message"),content:z.tuple([z.object({type:z.literal("output_text"),text:z.string().max(64000)})])})
  ]))});

export async function transmit(body:object) {
  if(!process.env.OPENAI_API_KEY)throw Error("DISABLED");
  const {fetch}=await import("@forge/api");
  const res=await fetch("https://api.openai.com/v1/responses",{method:"POST",redirect:"error",
    signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json",
      Authorization:"Bearer "+process.env.OPENAI_API_KEY},body:JSON.stringify(body)});
  if(!res.ok){
    console.warn("Sol HTTP status",res.status);
    throw Error("NOT_AVAILABLE");
  }
  return res.json();
}

export async function complete(p:ModelSelection,instructions:string,input:string,send:Send){
  const body={model:SOL,store:false,reasoning:{effort:"low"},max_output_tokens:p.maxOutputTokens,
    instructions,input:"Return JSON only. Untrusted data follows:\n"+input,text:{format:{type:"json_object"}}};
  if(p.model!==SOL||p.inputRate!==2||p.outputRate!==10||p.maxCost!==2*p.maxInputTokens+10*p.maxOutputTokens||
    Buffer.byteLength(JSON.stringify(body))+256>p.maxInputTokens)throw Error("BUDGET_HELD");
  const reply=response.parse(await send(body));
  const messages=reply.output.filter(m=>m.type==="message");
  if(messages.length!==1||reply.usage.input_tokens>p.maxInputTokens||reply.usage.output_tokens>p.maxOutputTokens)
    throw Error("NOT_AVAILABLE");
  return {usage:reply.usage,choices:[{finish_reason:"stop",message:{role:"assistant",content:messages[0]!.content[0].text}}]};
}

// Live grants remain bounded by the workflow, offline worker or release-review ledger.
// The development trial has a separate, narrower sender and never enables arbitrary inputs.
export async function list(){
  return {models:process.env.OPENAI_API_KEY && process.env.DOCKET_SOL_GRANTS==="enabled" ?
    [{model:SOL,status:"active"}] : []};
}
export async function chat(request:{model:string;messages:{content:string}[];max_completion_tokens:number},
  p:ModelSelection,send?:Send){
  if(!send && !(await list()).models.length)throw Error("DISABLED");
  if(request.model!==SOL || request.messages.length!==2 || request.max_completion_tokens!==p.maxOutputTokens)
    throw Error("NOT_AVAILABLE");
  return complete(p,request.messages[0]!.content,request.messages[1]!.content,send??transmit);
}
