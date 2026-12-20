import {Confirmation} from "../components/Workspace";
import { LoadingSkeleton } from "../components/Skeleton";
import React, {useEffect, useRef, useState} from "react";
import {z} from "zod";

type Call = (route:string, input:Record<string,unknown>)=>Promise<unknown>;
const draft = z.object({text:z.string(),rules:z.strictObject({requireLinkFor:z.array(z.string()).optional()})});
const history = z.array(z.object({number:z.number().int(),draft}));
const preview = z.object({
  previewToken:z.string().min(1),
  issues:z.array(z.object({issueId:z.string(),changes:z.array(z.object({
    requestId:z.string(),from:z.string(),to:z.string()
  }))}))
});
type Review = z.infer<typeof preview> & {draft:z.infer<typeof draft>; restore?:number};

export function ProjectRules({version,call,refresh,provider}:{provider?:string|undefined;version:number;call:Call;refresh:()=>void}) {
  const [versions,setVersions]=useState<z.infer<typeof history>>([]);
  const [key,setKey]=useState("");
  const [consent,allow]=useState(false);
  const sampleKey=key.trim().toUpperCase();
  const blocked=!!sampleKey && (!consent || !/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(sampleKey));
  const [terms,setTerms]=useState("");
  const [checked,setChecked]=useState(false);
  const [review,setReview]=useState<Review>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const current=versions.at(-1)?.draft;
  const previous=versions.at(-2);
  const isQA=(s:string)=>s.trim().toLowerCase()==="qa";
  const links=current?.rules.requireLinkFor??[];
  const changed=terms!==current?.text || checked!==links.some(isQA);

  async function run(job:()=>Promise<void>) {
    if(busy) return;
    setBusy(true);
    setError("");
    setReview(undefined);
    try {await job();}
    catch (cause) {
      setVersions([]);
      setError(cause instanceof Error && cause.message==="BUDGET_HELD"
        ? "No current interpretation for this preview. Check model access and budget before retrying."
        : "Rules unavailable or changed. Refresh settings and check your access before retrying.");
    } finally {setBusy(false);}
  }
  async function load() {
    const list=history.parse(await call("project.call",{action:"policy.history"}));
    const latest=list.at(-1);
    if(!latest || latest.number!==version) throw Error("VERSION_CONFLICT");
    setVersions(list);
    setTerms(latest.draft.text);
    setChecked(latest.draft.rules.requireLinkFor?.some(isQA)??false);
  }
  async function inspect(restore?:number) {
    if(!current) return;
    const keywords=links.filter(s=>!isQA(s));
    if(checked) keywords.push("QA");
    const next=restore===undefined
      ? {text:terms,rules:keywords.length?{requireLinkFor:keywords}:{}}
      : z.object({draft}).parse(await call("project.call",{action:"policy.restore",version:restore})).draft;
    if(blocked) return;
    allow(false);
    const result=preview.parse(await call("project.call",{action:"policy.preview",draft:next,
      ...(provider && sampleKey?{sample:{key:sampleKey,provider,confirmTransfer:true}}:{})}));
    setReview({...result,draft:next,restore});
  }
  async function publish() {
    if(!review) return;
    const result=await call("project.call",{action:"policy.publish",draft:review.draft,
      baseVersion:version,previewToken:review.previewToken});
    z.object({version:z.literal(version+1)}).parse(result);
    refresh();
  }
  return <>
    <h3>Project rules · v{version}</h3>
    {!current ? <button disabled={busy} onClick={()=>void run(load)}>Review rules</button> : <>
      <label>Project terminology
        <textarea rows={3} maxLength={4000} value={terms} disabled={busy}
          style={{display:"block",width:"100%",boxSizing:"border-box"}}
          onChange={e=>{allow(false);setTerms(e.target.value);setReview(undefined);}}/>
      </label>
      <p>Define terms for shared request analysis. Do not include private information. Published text is sent to the analysis model.</p>
      <label><input type="checkbox" disabled={busy} checked={checked}
        onChange={e=>{allow(false);setChecked(e.target.checked);setReview(undefined);}}/> Require a report link for QA results</label>
      <div className="docket-tools">
        {provider && <div>
          <label>Sample issue key <input disabled={busy} value={key} placeholder="Optional"
            onChange={e=>{setKey(e.target.value);allow(false);setReview(undefined);}}/></label>
          <p>Leave blank to use cached interpretations. For new terminology, choose one current issue.</p>
          {sampleKey && !review && <label><input type="checkbox" checked={consent} disabled={busy}
            onChange={e=>allow(e.target.checked)}/> Allow {provider==="claude"?"Claude":"OpenAI"} to review shared evidence from {sampleKey} and the proposed rules for this preview only. Uses the shared allowance.</label>}
        </div>}
        <button disabled={busy||blocked||!changed} onClick={()=>void run(()=>inspect())}>Preview changes</button>
        {previous && <button disabled={busy||blocked} onClick={()=>void run(()=>inspect(previous.number))}>Preview restore to v{previous.number}</button>}
      </div>
      {review && <section aria-label="Rule preview">
        <h4>{review.restore ? "Restore all rules from v"+review.restore : "Proposed rule"}</h4>
        {sampleKey && <p>Preview limited to {sampleKey}. Applying these rules affects the entire project.</p>}
        <p>Report links required for {review.draft.rules.requireLinkFor?.join(", ")||"no categories"}.</p>
        {review.draft.text && <blockquote>{review.draft.text}</blockquote>}
        {!review.issues.some(i=>i.changes.length) && <p>No changes to visible requests.</p>}
        <ul className="docket-list">{review.issues.flatMap(i=>i.changes.map(c=>
          <li key={c.requestId}>{c.requestId} · {c.from.replaceAll("_"," ")} → {c.to.replaceAll("_"," ")}</li>))}</ul>
        <p>Applying updates the project rule and schedules reassessment. Check background access afterwards.</p>
        <div className="docket-tools">
          <button className="docket-primary" disabled={busy} onClick={()=>void run(publish)}>
            {review.restore ? "Restore rules" : "Apply rule"}
          </button>
          <button disabled={busy} onClick={()=>setReview(undefined)}>Cancel</button>
        </div>
      </section>}
    </>}
    {busy && <LoadingSkeleton layout="inline">Checking project rules…</LoadingSkeleton>}
    {error && <p role="alert">{error}</p>}
  </>;
}

const followUp=z.object({text:z.string().min(1),resultVersion:z.number().int(),
  posting:z.object({actionId:z.string(),payloadHash:z.string(),draftVersion:z.number().int().positive().default(1)}).optional()});

export function FollowUp({requestId,call}:{requestId:string;call:Call}) {
  const [value,setValue]=useState<z.infer<typeof followUp>>();
  const [manual,setManual]=useState("");
  useEffect(()=>{
    if(!manual) return;
    const clear=()=>{setManual("");setNotice("");};
    const timer=window.setTimeout(clear,30000);
    document.addEventListener("visibilitychange",clear);
    return ()=>{window.clearTimeout(timer);document.removeEventListener("visibilitychange",clear);};
  },[manual]);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const turn=useRef(0);
  useEffect(()=>{setManual("");setValue(undefined);setBusy(false);setNotice("");return ()=>{turn.current++;};},[requestId]);
  async function post(){
    if(!value?.posting || busy) return;
    const ticket=++turn.current;
    setBusy(true);
    setNotice("Checking the request and posting…");
    try{
      z.object({status:z.literal("succeeded")}).parse(await call("project.call",{action:"followUp.post",
        requestId,expectedVersion:value.resultVersion,...value.posting,confirmed:true}));
      if(ticket===turn.current) setNotice("Follow-up posted to Jira.");
    }catch{
      if(ticket!==turn.current) return;
      setNotice("Checking the posting result…");
      try{
        z.object({status:z.literal("succeeded")}).parse(await call("project.call",{action:"followUp.status",
          requestId,expectedVersion:value.resultVersion,...value.posting}));
        if(ticket===turn.current) setNotice("Follow-up posted to Jira.");
      }catch{
        if(ticket===turn.current) setNotice("Posting could not be confirmed. Check Jira and Pending changes before retrying.");
      }
    }finally{if(ticket===turn.current){setBusy(false);setValue(undefined);}}
  }
  async function run() {
    if(busy) return;
    const ticket=++turn.current;
    setBusy(true);
    setValue(undefined);
    setNotice("");
    try {
      const result=followUp.parse(await call("project.call",value
        ? {action:"followUp.copy",requestId,expectedVersion:value.resultVersion}
        : {action:"followUp.preview",requestId}));
      if(turn.current!==ticket) return;
      if(!value) return setValue(result);
      if(value.text!==result.text || value.resultVersion!==result.resultVersion) throw Error("STALE_DRAFT");
      try{
        await navigator.clipboard.writeText(result.text);
        if(turn.current===ticket) setNotice("Draft copied. Nothing was posted.");
      }catch{
        if(turn.current!==ticket) return;
        setManual(result.text);
        setNotice("Automatic copy is unavailable. Select the verified draft and copy it within 30 seconds. Nothing was posted.");
      }
    } catch {
      setNotice("Draft unavailable. Refresh requests and check access.");
    } finally {if(turn.current===ticket) setBusy(false);}
  }
  return <>
    {value && <blockquote>{value.text}</blockquote>}
    {!busy && value?.posting && <Confirmation title="Post this follow-up to Jira?" trigger="Review posting"
      confirm="Post comment" onConfirm={()=>void post()}>
      <p>Everyone with access to this issue will see the following comment.</p><blockquote>{value.text}</blockquote>
    </Confirmation>}
    {manual ? <>
      <textarea readOnly aria-label="Verified draft" rows={3} value={manual} onFocus={e=>e.currentTarget.select()}/>
      <button onClick={()=>{setManual("");setNotice("");}}>Dismiss draft</button>
    </> : <button disabled={busy} onClick={()=>void run()}>{value?"Copy draft":"Preview follow-up"}</button>}
    {notice && <p role="status">{notice}</p>}
  </>;
}
