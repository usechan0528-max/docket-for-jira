import {createHash,createHmac,randomUUID,timingSafeEqual} from "node:crypto";
import {z} from "zod";
import type {RevisionStore} from "./storage";

const provider=z.enum(["openai","claude"]);
export type Provider=z.infer<typeof provider>;
// Micro-USD. Charge the entire ceiling even for timeouts. Allow 2x the wire
// byte limit for input framing and the highest cache write rate for Sol.
export const prices={openai:8192*5+768*10,claude:8192*4+2048*20};
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const amount=z.number().int().nonnegative().safe();
const ledger=z.strictObject({openai:amount,claude:amount,sites:z.record(hash,amount),
  recent:z.record(z.string().uuid(),amount),started:amount});
export const empty=():z.infer<typeof ledger>=>({openai:0,claude:0,sites:{},recent:{},started:0});
const duration=60*24*60*60*1000;
const held=():never=>{throw Error("BUDGET_HELD");};
export function debit(previous:ReturnType<typeof empty>,site:string,id:Provider){
  const next=ledger.parse(previous);
  const local=(next.sites[hash.parse(site)]??0)+prices[id];
  if(local>3000000 || next[id]+prices[id]>80000000)return held();
  next.sites[site]=local;
  next[id]+=prices[id];
  return next;
}

export function providers(environment:string):Provider[]{
  const env=process.env;
  const start=Number(env.DOCKET_JUDGE_START);
  if(environment!=="PRODUCTION" || !Number.isSafeInteger(start) || start<=0 || Date.now()<start || Date.now()>=start+duration ||
    !env.DOCKET_JUDGE_HUB || (env.DOCKET_JUDGE_SECRET?.length??0)<32 ||
    !/^https:\/\/[a-z0-9-]+\.hello\.atlassian-dev\.net\/x1\/[\w-]+$/.test(env.DOCKET_JUDGE_URL??""))return [];
  return provider.options.filter(id=>Boolean((id==="openai"?env.OPENAI_API_KEY:env.ANTHROPIC_API_KEY)?.trim()));
}
const sign=(data:string)=>createHmac("sha256",process.env.DOCKET_JUDGE_SECRET!).update(data).digest("hex");
const ticket=z.strictObject({site:hash,id:provider,nonce:z.string().uuid(),at:amount});
const signature=(data:string,sig:unknown)=>hash.safeParse(sig).success &&
  timingSafeEqual(Buffer.from(sign(data)),Buffer.from(String(sig)));

export async function reserve(cloudId:string,id:Provider){
  if(!cloudId || !providers("PRODUCTION").includes(id))return held();
  const data=JSON.stringify({site:createHash("sha256").update(cloudId).digest("hex"),id,nonce:randomUUID(),at:Date.now()});
  const response=await fetch(process.env.DOCKET_JUDGE_URL!,{method:"POST",redirect:"error",
    signal:AbortSignal.timeout(5000),headers:{"Content-Type":"application/json"},
    body:JSON.stringify({data,sig:sign("request:"+data)})});
  if(response.status!==200 || !signature("reserved:"+data,await response.text()))return held();
}

export async function handle(store:RevisionStore,installationId:string,environment:string,event:unknown){
  const denied={statusCode:403,body:"Denied"};
  try{
    if(!installationId || installationId!==process.env.DOCKET_JUDGE_HUB || !providers(environment).length)return denied;
    const {body}=z.object({method:z.literal("POST"),body:z.string().max(1024)}).parse(event);
    const {data,sig}=z.strictObject({data:z.string(),sig:hash}).parse(JSON.parse(body));
    if(!signature("request:"+data,sig))return denied;
    const {site,id,at,nonce}=ticket.parse(JSON.parse(data));
    await store.transition({area:"execution",installationId},"judge-budget-v1",empty(),state=>{
      const now=Date.now();
      if(!providers(environment).includes(id) || Math.abs(at-now)>15000)return held();
      const next=debit(state,site,id);
      next.started ||= Number(process.env.DOCKET_JUDGE_START);
      if(next.started!==Number(process.env.DOCKET_JUDGE_START) || next.recent[nonce])return held();
      for(const [key,time] of Object.entries(next.recent))if(time<now-15000)delete next.recent[key];
      next.recent[nonce]=at;
      return {state:next,result:true};
    });
    return {statusCode:200,body:sign("reserved:"+data)};
  }catch{return denied;}
}
