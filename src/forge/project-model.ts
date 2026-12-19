import {createHash} from "node:crypto";
import {z} from "zod";
import {isDeepStrictEqual} from "node:util";
import {quoteCost,type Meter} from "../domain/budget";
import {advanceRun,admitted,expireRunning,initialLedger,type Gate,type Job,type Ledger} from "../domain/runs";
import type {BudgetPort,Interpreter,Interpretation,IssueFacts,ModelSource,RequestPolicy} from "../domain/requests/types";
import {modelSources,shareableSources} from "../domain/requests/sources";
import {validateInterpretation} from "../domain/requests/validate";
import {activeModels,reviewCompletion,selectModel} from "./model";
import type {RevisionStore} from "./storage";

const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const positive=z.number().int().positive();
const grant=z.strictObject({
  installationId:z.string().min(1),projectKey:z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  issueKey:z.string().regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/),accountHash:hash,
  externalTransfer:z.literal("anthropic"),currency:z.literal("USD"),
  model:z.string().regex(/^claude-[a-z0-9-]+$/),inputRate:positive,outputRate:positive,
  maxInputTokens:positive,maxOutputTokens:positive,calls:positive,cost:positive,
  taskId:z.string().regex(/^[a-z0-9-]{1,60}$/).optional(),expiresAt:positive,sourceHashes:z.array(hash).min(1).max(64)
});
const reject=():never=>{throw Error("PROJECT_MODEL_UNAVAILABLE")};
const id=z.string().min(1).max(64);
const quote=z.string().min(1).max(4096);
const origin={sourceId:id,revision:id,quote};
const unit=z.number().int().nonnegative();
const shape=z.strictObject({
  candidates:z.array(z.strictObject({...origin,unit,kind:id,assignment:id,responderIds:z.array(id),
    deliverable:quote,role:id.optional(),dueDate:id.optional(),target:z.strictObject({
      subject:quote.optional(),version:id.optional()}).optional()})).max(50),
  claims:z.array(z.strictObject({...origin,request:z.strictObject({sourceId:id,unit}),relation:id,
    outcome:id.optional(),targetVersion:id.optional(),scheduledDate:id.optional()})).max(100)
});

// Aliases are local to this invocation. No Jira URLs, issue keys, timestamps or account IDs leave Forge.
function evidence(sources:ModelSource[]){
  const users=[...new Set(sources.flatMap(s=>[s.authorId,...s.mentions]))];
  const user=(account:string)=>"u"+users.indexOf(account);
  const rows=sources.map((s,i)=>({id:"s"+i,revision:"r"+i,authorId:user(s.authorId),
    mentions:s.mentions.map(user),text:s.text.replace(/@\[([^\]]+)\]/g,(token,account:string)=>
      s.mentions.includes(account) ? "@["+user(account)+"]" : token)}));
  const resolve=(key:string)=>sources[rows.findIndex(r=>r.id===key)] ?? reject();
  function restore<T extends {sourceId:string;revision:string;quote:string}>(item:T){
    const s=resolve(item.sourceId);
    if(!rows.some(row=>row.id===item.sourceId && row.revision===item.revision)) reject();
    const row=rows.find(r=>r.id===item.sourceId)!;
    if(!row.text.includes(item.quote)) return reject();
    const quote=item.quote.replace(/@\[(u\d+)\]/g,(token,alias:string)=>{
      const account=s.mentions.find(a=>user(a)===alias);
      return account ? "@["+account+"]" : token;
    });
    return {...item,sourceId:s.id,revision:s.revision,quote};
  }
  return {rows,decode(raw:unknown){
    const parsed=shape.parse(raw);
    const value={candidates:parsed.candidates.map(c=>({...restore(c),
      responderIds:c.responderIds.map(alias=>users.find(u=>user(u)===alias) ?? reject())})),
      claims:parsed.claims.map(c=>({...restore(c),request:{...c.request,sourceId:resolve(c.request.sourceId).id}}))
    } as Interpretation;
    const errors=validateInterpretation(sources,value);
    if(errors.length) {
      console.warn("Docket project evidence rejected",errors[0]?.code);
      reject();
    }
    return value;
  }};
}

/** The synchronous budget port admits a local estimate only. The shared SQL ledger
 * reserves the full token quote before the interpreter can transmit any evidence. */
export function projectInterpreter(store:RevisionStore,accountId:string,facts:IssueFacts,policy:RequestPolicy,
  recheck:()=>Promise<boolean>,background=false):{interpreter:Interpreter;budget:BudgetPort}|null{
  const raw=process.env.DOCKET_PROJECT_GRANTS;
  if(!raw || !facts.complete || policy.instructionsText) return null;
  const mode=background?"event":"manual";
  let grants;
  try {grants=z.array(grant).max(32).parse(JSON.parse(raw));}catch{console.warn("Docket project invalid configuration");return null;}
  const {installationId,projectId,issueId,issueKey}=facts;
  const matches=grants.filter(g=>g.installationId===installationId && g.projectKey===issueKey.split("-")[0] &&
    g.issueKey===issueKey && g.accountHash===digest(accountId));
  const p=matches[0];
  if(!grants.some(g=>g.issueKey===issueKey)) return null;
  if(!p || matches.length!==1 || p.expiresAt<=Date.now()) {
    console.warn("Docket project scope unavailable",mode);
    return null;
  }
  if(p.model==="claude-opus-5-5" && (p.inputRate!==4 || p.outputRate!==20)) return null;
  const sources=modelSources(shareableSources(facts));
  const corpus=sources.map(s=>s.text).join(" ").replace(/\s+/g," ").trim();
  if(!sources.length || sources.length>100 || !p.sourceHashes.includes(digest(corpus))) {
    console.warn("Docket project input not granted",mode);
    return null;
  }
  const selected=selectModel("Standard",[{...p,mode:"Standard"}],[p.model],p.cost);
  if(!selected?.maxCost) return null;
  const current=()=>process.env.DOCKET_PROJECT_GRANTS===raw && Date.now()<p.expiresAt;
  const binding=evidence(sources);
  const scope={area:"execution" as const,installationId};
  const issueTask="project:"+projectId+":"+issueId;
  const root=p.taskId ? issueTask+":"+p.taskId : issueTask;
  const version=digest(JSON.stringify([installationId,projectId,issueId,policy.version,p.model,sources]));
  const callId="interpret:"+version;
  let admittedLocally=false;
  const budget:BudgetPort={
    reserve(request){
      if(!current() || request.rootTaskId!==issueTask || admittedLocally) return {ok:false,reason:"BUDGET_HELD"};
      admittedLocally=true;
      return {ok:true,reservationId:callId};
    },
    settle(){admittedLocally=false},release(){admittedLocally=false}
  };
  const interpreter:Interpreter={role:"reviewer",modelVersion:p.model,async interpret(input){
    if(!admittedLocally || !current() || input.issueKey!==issueKey || input.policyVersion!==policy.version ||
       !isDeepStrictEqual(input.sources,sources) || !await recheck()) return reject();
    const before=(await store.read<Ledger>(scope,"ledger"))?.value ?? initialLedger();
    if(before.safety.stopped || before.jobs.some(j=>j.callId===callId)) return reject();
    if(!(await activeModels([p.model])).includes(p.model) || !current()){
      console.warn("Docket project model unavailable",mode);
      return reject();
    }
    const teamId="project:"+projectId;
    const gate:Gate={userId:accountId,area:{kind:"project",installationId,projectId},inputVersion:version,
      authorized:true,approvalValid:true,now:Date.now(),maxCost:selected.maxCost,
      limits:["installation","project:"+projectId,"team:"+teamId,"user:"+accountId,"agent:reviewer","root:"+root]
        .map(scope=>({scope,period:scope==="root:"+root?"lifetime":"day",calls:p.calls,cost:p.cost}))};
    const job:Job={rootTaskId:root,taskId:root,runId:callId,agentRunId:callId,skillRunId:callId,
      callId,teamId,inputVersion:version,action:"project:interpret",kind:"model",target:"reviewer",path:["reviewer"],
      sourceRefs:[issueId],stopEpoch:before.safety.stopEpoch,deadline:p.expiresAt};
    const issueAllowed=(state:Ledger)=>admitted(state,{...job,taskId:issueTask},gate.now,gate.area);
    await store.transition(scope,"ledger",initialLedger(),state=>{
      gate.now=Date.now();
      if(!current() || !issueAllowed(state) || state.jobs.some(j=>j.callId===callId)) return reject();
      // Another operator task may start only after the previous authorization has expired.
      if(state.jobs.some(j=>j.rootTaskId!==root && (j.rootTaskId===issueTask ||
        j.rootTaskId.startsWith(issueTask+":")) && j.deadline>gate.now)) return reject();
      // Older project jobs recorded the principal only on the matching budget reservation.
      // Backfill closed calls atomically, never reset their history or adopt ambiguous work.
      const calls=state.safety.calls.map(call=>{
        if(call.root!==root || call.userId!==undefined) return call;
        const paid=state.budget.calls.find(c=>c.id===call.id);
        const owners=paid?.scopes.filter(s=>s.startsWith("user:"));
        const prior=state.jobs.find(j=>j.callId===call.id);
        if(call.action!==job.action || call.kind!=="model" || prior?.rootTaskId!==root ||
           prior.teamId!==teamId || !["completed","failed"].includes(prior.phase) ||
           paid?.status!=="settled" || !paid.scopes.includes("root:"+root) ||
           owners?.length!==1 || owners[0]!=="user:"+accountId) return reject();
        return {...call,userId:accountId};
      });
      const bound={...state,safety:{...state.safety,calls}};
      const queued=advanceRun(expireRunning(bound,gate.now),{type:"enqueue",job},gate);
      return {state:advanceRun(queued,{type:"start",callId},gate),result:true};
    });
    let meter:Meter|undefined,answer:Interpretation|undefined,sent=false;
    try {
      if(!await recheck()) return reject();
      const live=(await store.read<Ledger>(scope,"ledger"))?.value;
      if(!live || !current() || live.safety.stopped || live.safety.stopEpoch!==job.stopEpoch ||
         !issueAllowed(live) || !admitted(live,job) || !live.jobs.some(j=>j.callId===callId && j.phase==="running")) return reject();
      sent=true;
      const rawAnswer=await reviewCompletion(selected,"qa",{sources:binding.rows},m=>{meter=m});
      let decoded:Interpretation;
      try { decoded=binding.decode(rawAnswer); }
      catch { console.warn("Docket project rejected output",mode); return reject(); }
      console.info("Docket project extracted",mode,decoded.candidates.length,decoded.claims.length,
        decoded.claims.filter(c=>c.relation==="withdrawal").length);
      if(current() && await recheck()) answer=decoded;
    } finally {
      const usage=meter as Meter|undefined;
      const cost=usage?quoteCost(usage.inputTokens,usage.outputTokens,p.inputRate,p.outputRate):sent?null:0;
      // Compare substantive evidence, ignoring revision churn and generated labels.
      const progress=answer ? digest(JSON.stringify([
        answer.candidates.map(c=>JSON.stringify([c.sourceId,c.unit,c.quote,c.kind,c.assignment,
          [...c.responderIds].sort(),c.role,c.dueDate,c.target?.subject,c.target?.version])).sort(),
        answer.claims.map(c=>JSON.stringify([c.sourceId,c.request.sourceId,c.request.unit,c.quote,
          c.relation,c.outcome,c.targetVersion,c.scheduledDate])).sort()
      ])) : undefined;
      const completed=await store.transition(scope,"ledger",initialLedger(),state=>{
        const allowed=!!answer && current() && issueAllowed(state);
        const next=advanceRun(state,{type:"finish",callId,cost,meter:usage,result:allowed?{
          conclusion:"Interpretation validated "+progress,uncertainty:"Subject to project policy",
          nextAction:"Evaluate evidence",sourceIds:[issueId]}:null},{...gate,now:Date.now(),authorized:allowed});
        return {state:next,result:next.jobs.some(j=>j.callId===callId && j.phase==="completed")};
      });
      console.info("Docket project settlement",mode,completed?"validated":"withheld",
        usage?.inputTokens ?? "unknown",usage?.outputTokens ?? "unknown",cost ?? "unknown");
      if(!completed) answer=undefined;
    }
    return answer ?? reject();
  }};
  return {budget,interpreter};
}
