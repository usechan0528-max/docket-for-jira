import {activation,judgingLimit} from "./activation";
import {createHash} from "node:crypto";
import {z} from "zod";
import {isDeepStrictEqual} from "node:util";
import {quoteCost,type Meter} from "../domain/budget";
import {advanceRun,admitted,expireRunning,initialLedger,runScopes,type Gate,type Job,type Ledger} from "../domain/runs";
import type {BudgetPort,Interpreter,Interpretation,IssueAssessment,RequestCandidate,IssueFacts,ModelSource,RequestPolicy} from "../domain/requests/types";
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
  maxInputTokens:positive,maxOutputTokens:positive,calls:positive.optional(),cost:positive,
  taskId:z.string().regex(/^[a-z0-9-]{1,60}$/).optional(),expiresAt:positive.nullable(),sourceHashes:z.array(hash).min(1).max(64)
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

// Reconstruct only request definitions. Responses, eligibility and state are always re-evaluated.
function committedUnits(facts:IssueFacts,sources:ModelSource[],policy:RequestPolicy,previous?:IssueAssessment){
  const fixed=new Map<string,RequestCandidate[]>();
  if(!previous || previous.status!=="current" || previous.installationId!==facts.installationId ||
     previous.projectId!==facts.projectId || previous.issueId!==facts.issueId ||
     previous.policyVersion!==policy.version) return fixed;
  for(const source of sources){
    const units=new Map<number,RequestCandidate>();
    for(const r of previous.requests){
      const origin=r.evidence.find(e=>e.relation==="request" && e.sourceId===source.id);
      if(r.sourceId!==source.id || !origin || origin.revision!==source.revision ||
        origin.authorId!==source.authorId || r.requestedAt!==source.createdAt) continue;
      const existing=units.get(r.unit);
      if(existing && r.assignment==="all"){
        existing.responderIds=[...existing.responderIds,...r.responderIds];
        continue;
      }
      units.set(r.unit,{sourceId:r.sourceId,revision:origin.revision,unit:r.unit,quote:origin.quote,
        kind:r.kind,assignment:r.assignment,responderIds:r.assignment==="role" ||
          (r.kind==="promise" && r.assignment==="unknown")?[]:[...r.responderIds],
        deliverable:r.deliverable,...(r.role?{role:r.role}:{}),...(r.target?{target:r.target}:{}),
        ...(r.due?{dueDate:r.due.date}:{})});
    }
    const candidates=[...units.values()].sort((a,b)=>a.unit-b.unit);
    if(candidates.length && !validateInterpretation([source],{candidates,claims:[]}).length)
      fixed.set(source.id,candidates);
  }
  return fixed;
}

// Only exact source substrings and local aliases identify previously accepted units to the model.
function evidence(sources:ModelSource[],fixed:Map<string,RequestCandidate[]>){
  const users=[...new Set(sources.flatMap(s=>[s.authorId,...s.mentions]))];
  const user=(account:string)=>"u"+users.indexOf(account);
  const rows=sources.map((s,i)=>{
    const redact=(text:string)=>text.replace(/@\[([^\]]+)\]/g,(token,account:string)=>
      s.mentions.includes(account) ? "@["+user(account)+"]" : token);
    const units=fixed.get(s.id);
    return {id:"s"+i,revision:"r"+i,authorId:user(s.authorId),mentions:s.mentions.map(user),text:redact(s.text),
      ...(units?{fixedRequests:units.map(c=>({unit:c.unit,kind:c.kind,quote:redact(c.quote)}))}:{})};
  });
  const resolve=(key:string)=>sources[rows.findIndex(r=>r.id===key)] ?? reject();
  function restore<T extends {sourceId:string;revision:string;quote:string}>(item:T){
    const s=resolve(item.sourceId);
    if(!rows.some(row=>row.id===item.sourceId && row.revision===item.revision)) reject();
    const row=rows.find(r=>r.id===item.sourceId)!;
    if(!row.text.includes(item.quote) || ("dueDate" in item && typeof item.dueDate==="string" && !item.quote.includes(item.dueDate))) return reject();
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
    // Never transfer a claim from a re-numbered or merged proposal to another request.
    for(const [id,units] of fixed){
      const proposed=value.candidates.filter(c=>c.sourceId===id);
      if(proposed.length && value.claims.some(c=>c.request.sourceId===id) &&
         (proposed.length!==units.length || proposed.some(c=>!units.some(u=>
           u.unit===c.unit && u.kind===c.kind && u.quote===c.quote && u.deliverable===c.deliverable)))) reject();
    }
    return {candidates:[...[...fixed.values()].flat(),...value.candidates.filter(c=>!fixed.has(c.sourceId))],
      claims:value.claims};
  }};
}

/** The synchronous budget port admits a local estimate only. The shared SQL ledger
 * reserves the full token quote before the interpreter can transmit any evidence. */
export function projectInterpreter(store:RevisionStore,accountId:string,facts:IssueFacts,policy:RequestPolicy,
  recheck:()=>Promise<boolean>,background=false,previous?:IssueAssessment,authorized?:string):{interpreter:Interpreter;budget:BudgetPort}|null{
  const raw=authorized ?? process.env.DOCKET_PROJECT_GRANTS;
  if(!raw || !facts.complete || policy.instructionsText) return null;
  const mode=background?"event":"manual";
  let grants;
  try {grants=z.array(grant).max(32).parse(JSON.parse(raw));}catch{console.warn("Docket project invalid configuration");return null;}
  const {installationId,projectId,issueId,issueKey}=facts;
  const matches=grants.filter(g=>g.installationId===installationId && g.projectKey===issueKey.split("-")[0] &&
    g.issueKey===issueKey && g.accountHash===digest(accountId));
  const p=matches[0];
  if(!grants.some(g=>g.issueKey===issueKey)) return null;
  if(!p || matches.length!==1 || (p.expiresAt!==null && p.expiresAt<=Date.now())) {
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
  const current=()=>{
    if(p.expiresAt!==null) return (authorized ?? process.env.DOCKET_PROJECT_GRANTS)===raw && Date.now()<p.expiresAt;
    if(!authorized || p.taskId) return false;
    const live=activation(installationId,projectId);
    return !!live?.reviews && live.expires===null && live.key===p.projectKey;
  };
  if(!current() || (p.expiresAt!==null && p.calls===undefined)) return null;
  const quota=p.expiresAt===null?{cost:p.cost}:{calls:p.calls,cost:p.cost};
  const fixed=committedUnits(facts,sources,policy,previous);
  const binding=evidence(sources,fixed);
  const scope={area:"execution" as const,installationId};
  const issueTask="project:"+projectId+":"+issueId;
  const originalRoot=p.taskId ? issueTask+":"+p.taskId : issueTask;
  const version=digest(JSON.stringify([installationId,projectId,issueId,policy.version,p.model,sources]));
  const callId=(authorized?"interpret:v2:":"interpret:")+version;
  let admittedLocally=false;
  const budget:BudgetPort={
    reserve(request){
      if(!current() || request.rootTaskId!==issueTask || admittedLocally) return {ok:false,reason:"BUDGET_HELD"};
      admittedLocally=true;
      return {ok:true,reservationId:callId};
    },
    settle(){admittedLocally=false},release(){admittedLocally=false}
  };
  const interpreter:Interpreter={role:"reviewer",modelVersion:p.model,
    acceptsCached(value){
      if(validateInterpretation(sources,value).length) return false;
      for(const [id,units] of fixed){
        const prior=value.candidates.filter(c=>c.sourceId===id).sort((a,b)=>a.unit-b.unit);
        if(!isDeepStrictEqual(prior,units)) return false;
      }
      return true;
    },
    async interpret(input){
    if(!admittedLocally || !current() || input.issueKey!==issueKey || input.policyVersion!==policy.version ||
       !isDeepStrictEqual(input.sources,sources) || !await recheck()) return reject();
    const before=(await store.read<Ledger>(scope,"ledger"))?.value ?? initialLedger();
    if(before.safety.stopped || before.jobs.some(j=>j.callId===callId)) {
      console.warn("Docket project admission refused",mode,before.safety.stopped?"stopped":"duplicate");
      return reject();
    }
    if(!(await activeModels([p.model],authorized?projectId:undefined)).includes(p.model) || !current()){
      console.warn("Docket project model unavailable",mode);
      return reject();
    }
    const teamId="project:"+projectId;
    const now=Date.now();
    const prefix=issueTask+":snapshot:";
    const prior=before.jobs.filter(j=>j.rootTaskId===originalRoot ||
      (p.expiresAt===null && j.rootTaskId.startsWith(prefix)));
    // Only a new approved revision can start another window. Never renew an existing job.
    const live=prior.find(j=>j.deadline>now);
    const root=p.expiresAt===null && prior.length ? live?.rootTaskId ?? prefix+version : originalRoot;
    const deadline=p.expiresAt ?? Math.min(live?.deadline ?? Infinity,now+86400000);
    const gate:Gate={userId:accountId,area:{kind:"project",installationId,projectId},inputVersion:version,
      authorized:true,approvalValid:true,now:Date.now(),maxCost:selected.maxCost,
      limits:["installation","project:"+projectId,"team:"+teamId,"user:"+accountId,"agent:reviewer","root:"+root]
        .map(scope=>({scope,period:scope==="root:"+root?"lifetime":"day",...quota}))};
    if(authorized) gate.limits.push(...judgingLimit(activation(installationId,projectId)));
    const job:Job={rootTaskId:root,taskId:root,runId:callId,agentRunId:callId,skillRunId:callId,
      callId,teamId,inputVersion:version,action:"project:interpret",kind:"model",target:"reviewer",path:["reviewer"],
      sourceRefs:[issueId],stopEpoch:before.safety.stopEpoch,deadline};
    const issueAllowed=(state:Ledger)=>admitted(state,{...job,taskId:issueTask},gate.now,gate.area);
    // A refused admission must name its reason. Codes only, never ids or text.
    const refuse=(reason:string):never=>{console.warn("Docket project admission refused",mode,reason);return reject();};
    await store.transition(scope,"ledger",initialLedger(),state=>{
      gate.now=Date.now();
      if(!current()) return refuse("authorization");
      if(!issueAllowed(state)) return refuse("issue_stopped");
      if(state.jobs.some(j=>j.callId===callId)) return refuse("duplicate");
      // Another operator task may start only after the previous authorization has expired.
      if(state.jobs.some(j=>j.rootTaskId!==root && (j.rootTaskId===issueTask ||
        j.rootTaskId.startsWith(issueTask+":")) && j.deadline>gate.now)) return refuse("other_window");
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
      // A later window must still debit the original issue and obey its local limits.
      const limits=[...gate.limits];
      if(root!==originalRoot && gate.area){
        const scope="root:"+originalRoot;
        const original=state.budget.calls.find(c=>c.scopes.includes(scope) && c.initialLimits);
        limits.push({scope,period:"lifetime",...quota},...(original?.initialLimits ?? []));
        for(const {ref,id} of runScopes(gate.area,{...job,rootTaskId:originalRoot,taskId:originalRoot})){
          const limit=state.localLimits?.[ref];
          if(id===originalRoot && limit) limits.push(limit);
        }
      }
      const start={...gate,limits};
      const queued=advanceRun(expireRunning(bound,gate.now),{type:"enqueue",job},start);
      return {state:advanceRun(queued,{type:"start",callId},start),result:true};
    }).catch(error=>{
      const code=error instanceof Error && /^[A-Z_]{3,40}$/.test(error.message) ? error.message : "unknown";
      if(code!=="PROJECT_MODEL_UNAVAILABLE") console.warn("Docket project admission refused",mode,code);
      throw error;
    });
    let meter:Meter|undefined,answer:Interpretation|undefined,sent=false;
    try {
      if(!await recheck()) return reject();
      const live=(await store.read<Ledger>(scope,"ledger"))?.value;
      if(!live || !current() || Date.now()>=job.deadline || live.safety.stopped || live.safety.stopEpoch!==job.stopEpoch ||
         !issueAllowed(live) || !admitted(live,job) || !live.jobs.some(j=>j.callId===callId && j.phase==="running")) return reject();
      sent=true;
      const rawAnswer=await reviewCompletion(selected,"qa",{sources:binding.rows},m=>{meter=m},fixed.size>0,authorized?projectId:undefined)
        .catch(()=>{console.warn("Docket project completion unavailable",mode,meter?"invalid":"unmetered");return reject();});
      let decoded:Interpretation;
      try { decoded=binding.decode(rawAnswer); }
      catch(error) {
        const code=error instanceof z.ZodError?error.issues[0]?.code:"evidence";
        console.warn("Docket project rejected output",mode,code,fixed.size);
        return reject();
      }
      console.info("Docket project fixed units",mode,[...fixed.values()].flat().length);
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
