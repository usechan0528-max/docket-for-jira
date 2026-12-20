import {reserve} from "./judging";
import {productionChat,productionRelayAccess,type ProductionChat} from "./reply-access";
import {activation} from "./activation";
import {getAppContext} from "@forge/api";
import {z} from "zod";

const base="https://api.anthropic.com/v1";
const unavailable=():never=>{throw Error("MODEL_UNAVAILABLE");};

async function request(model:string,body?:string,guardianProject?:string,production?:ProductionChat):Promise<unknown>{
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),20000);
  try {
    if(production){
      const {relay,previewCurrent,cloudId}=production;
      const valid=()=>{
        const context=getAppContext();
        if(!production.current()) return false;
        if(relay) return !previewCurrent && !!cloudId &&
          productionRelayAccess(context,relay.installationId)?.cloudId===cloudId;
        return !!productionChat(context.environmentType,cloudId);
      };
      if(guardianProject!==undefined || !body || model!=="claude-haiku-4-5-20251001" ||
        Buffer.byteLength(body)>8192 || !valid()) return unavailable();
      try {await reserve(production.cloudId,"claude");}
      catch {console.warn("Chat reply unavailable: reservation");return unavailable();}
      if((relay && !await relay.current()) || (previewCurrent && !await previewCurrent()) || !valid()) return unavailable();
    }
    const enabled=!!production || (guardianProject!==undefined
      ? model==="claude-haiku-4-5-20251001" && !!activation(getAppContext().installationAri.installationId,guardianProject)?.reviews
      : process.env.DOCKET_ANTHROPIC_ENABLED==="true");
    if(!enabled ||
       (!production && guardianProject===undefined && getAppContext().environmentType!=="DEVELOPMENT") ||
       !/^claude-[a-z0-9-]{1,120}$/.test(model)) return unavailable();
    const key=process.env.ANTHROPIC_API_KEY;
    if(!key?.trim()) return unavailable();
    const response=await fetch(base+(body?"/messages":"/models/"+model),{
      method:body?"POST":"GET",body,redirect:"error",signal:controller.signal,
      headers:{"x-api-key":key,"anthropic-version":"2023-06-01","content-type":"application/json"}
    });
    if(!response.ok) {
      console.warn("Docket provider HTTP",body?"messages":"models",response.status);
      return unavailable();
    }
    return await response.json();
  } catch {
    if(controller.signal.aborted) console.warn("Docket provider timeout");
    return unavailable();
  }
  finally {clearTimeout(timer);}
}

// Resolve only configured IDs. Aliases resolving to a different ID are ineligible.
export async function list(ids:readonly string[],projectId?:string){
  const models:{model:string;status:string}[]=[];
  for(const model of new Set(ids)){
    const info=z.object({type:z.literal("model"),id:z.literal(model),
      status:z.literal("active").optional()}).safeParse(await request(model,undefined,projectId));
    if(info.success) models.push({model,status:"active"});
  }
  return {models};
}

const envelope=z.object({
  type:z.literal("message"),role:z.literal("assistant"),model:z.string(),
  stop_reason:z.unknown(),content:z.unknown(),
  usage:z.object({input_tokens:z.number().int().positive(),output_tokens:z.number().int().nonnegative(),
    cache_creation_input_tokens:z.literal(0).nullish(),cache_read_input_tokens:z.literal(0).nullish()})
});

// Keep usage independent of text validation so even rejected completions are settled.
export async function chat(input:{model:string;messages:{role:string;content:string}[];max_completion_tokens:number;conversation?:boolean;production?:ProductionChat},guardianProject?:string){
  if(input.production && (!input.conversation || input.max_completion_tokens>700)) return unavailable();
  const [system,user]=input.messages;
  if(input.messages.length!==2 || system?.role!=="system" || user?.role!=="user") return unavailable();
  const opus=input.model==="claude-opus-5-5";
  const body=JSON.stringify({model:input.model,system:system.content,messages:[user],max_tokens:input.max_completion_tokens,
    ...(input.conversation ? {output_config:{format:{type:"json_schema",schema:{
      type:"object",additionalProperties:false,required:["conclusion","uncertainty","nextAction","sourceIds"],
      properties:{conclusion:{type:"string"},uncertainty:{type:"string"},nextAction:{type:"string"},
        sourceIds:{type:"array",items:{type:"string",enum:[input.production?.previewCurrent?"markdown":"room"]}}}
    }}}} : opus?{output_config:{effort:"low"}}:{})});
  return decodeClaude(input.model,await request(input.model,body,guardianProject,input.production));
}

export function decodeClaude(model:string,raw:unknown){
  const opus=model==="claude-opus-5-5";
  const result=envelope.safeParse(raw);
  if(!result.success || result.data.model!==model) return unavailable();
  const {usage,stop_reason,content}=result.data;
  // Adaptive thinking is always enabled on Opus 5.5. Never forward reasoning or signatures.
  const visible=opus && Array.isArray(content)
    ? content.filter(part=>part?.type!=="thinking" && part?.type!=="redacted_thinking") : content;
  const blocks=z.array(z.object({type:z.literal("text"),text:z.string()})).nonempty().safeParse(visible);
  return {usage,choices:stop_reason==="end_turn" && blocks.success
    ? [{finish_reason:stop_reason,message:{role:"assistant",content:blocks.data}}] : []};
}
