import React,{useEffect,useRef,useState} from "react";
import type {EvidenceAnswer,EvidenceReview,EvidenceSelection,EvidenceSource} from "../studio/trackCClient";

type Props=Pick<EvidenceSelection,"skillId"|"version"|"inputs"> & {
  sources:EvidenceSource[];
  review:(selection:EvidenceSelection)=>Promise<EvidenceReview>;
  run:(selection:EvidenceSelection,confirmation:string)=>Promise<EvidenceAnswer>;
};

export function SkillEvidence({skillId,version,inputs,sources,review,run}:Props){
  const [sourceId,select]=useState("");
  const [preview,setPreview]=useState<EvidenceReview>();
  const [answer,setAnswer]=useState<Exclude<EvidenceAnswer,{held:"budget"}>>();
  const [maxCents,setMaxCents]=useState<1|2>(2);
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const generation=useRef(0);
  const source=sources.find(s=>s.sourceId===sourceId);
  function clear(){
    generation.current++;
    setBusy(false);
    setNotice("");
    setPreview(undefined);
    setAnswer(undefined);
  }
  useEffect(()=>{
    const hide=()=>{if(document.hidden) clear();};
    document.addEventListener("visibilitychange",hide);
    return ()=>{generation.current++;document.removeEventListener("visibilitychange",hide);};
  },[]);
  async function request(confirmation?:string){
    if(!source || busy) return;
    const ticket=++generation.current;
    const selection={skillId,version,inputs,sourceId,revision:source.revision,maxCents};
    setBusy(true);
    setAnswer(undefined);
    setNotice("");
    try{
      if(confirmation){
        const result=await run(selection,confirmation);
        if(ticket!==generation.current) return;
        if("held" in result){
          setPreview(undefined);
          setNotice("Budget exceeded. No data was sent to Claude. Check your limit and review again.");
        }else setAnswer(result);
      } else {
        const details=await review(selection);
        if(ticket===generation.current) setPreview(details);
      }
    }catch{
      if(ticket!==generation.current) return;
      setPreview(undefined);
      setNotice(confirmation
        ?"No AI result is available. Check the current document, skill and budget before starting a new preview."
        :"Choose a short synthetic Markdown document without links, credentials or issue keys. Refresh if the skill or document changed.");
    }finally{if(ticket===generation.current) setBusy(false);}
  }
  return <section className="skills-form" aria-label="Private AI preview" aria-busy={busy}>
    <label>Synthetic Markdown
      <select value={sourceId} disabled={busy} onChange={e=>{clear();select(e.currentTarget.value);}}>
        <option value="">Choose a personal document</option>
        {sources.map(s=><option value={s.sourceId} key={s.sourceId}>{s.title} · {s.revision}</option>)}
      </select>
    </label>
    {!preview && <>
      <label>Preview spending limit
        <select value={maxCents} disabled={busy} onChange={e=>{clear();setMaxCents(e.target.value==="1"?1:2);}}>
          <option value="1">US$0.01</option><option value="2">US$0.02</option>
        </select>
      </label>
      <small className="skills-muted">Use test data containing the word “synthetic”. Review the exact text before sending it.</small>
      <div className="skills-actions"><button type="button" disabled={!source || busy}
        onClick={()=>void request()}>Review AI preview</button></div>
    </>}
    {preview && <div className="studio-preview-box" style={{overflowWrap:"anywhere"}}>
      <strong>{source?.title} · {source?.revision} · Skill v{version}</strong>
      <blockquote style={{whiteSpace:"pre-wrap",marginInline:0}}>{preview.markdown}</blockquote>
      <ol>{preview.steps.map((step,i)=><li key={i}>{step}</li>)}</ol>
      {answer ? <div role="status">
        <h4>Claude preview · Check against the excerpt above</h4>
        <p>{answer.conclusion}</p>
        <p>Uncertainty · {answer.uncertainty}</p>
        <p>Next action · {answer.nextAction}</p>
      </div> : <p>Confirm that this is synthetic data. Send the excerpt, skill name and steps above to Anthropic (Claude)
        for one paid preview using the demo budget. Limit US$0.0{maxCents}. Jira and messages stay unchanged.</p>}
      <div className="skills-actions">
        {!answer && <button type="button" className="docket-primary" disabled={busy}
          onClick={()=>void request(preview.confirmation)}>Send once to Claude</button>}
        <button type="button" disabled={busy} onClick={clear}>{answer?"Close preview":"Cancel"}</button>
      </div>
    </div>}
    {busy && <p role="status">{preview?"Waiting for Claude…":"Checking the selected evidence…"}</p>}
    {notice && <p role="alert">{notice}</p>}
  </section>;
}
