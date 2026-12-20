import React, { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Confirmation } from "../components/Workspace";

type Status = { stopped:boolean; stopEpoch:number };

async function request(payload:Record<string,unknown>):Promise<Status|null> {
  const { invoke } = await import("@forge/bridge");
  const result = await invoke<Status|null>("execution.control",payload);
  if (!result || typeof result !== "object" || !("stopped" in result) || typeof result.stopped !== "boolean" ||
      !Number.isSafeInteger(result.stopEpoch) || result.stopEpoch < 0) return null;
  return { stopped:result.stopped, stopEpoch:result.stopEpoch };
}

export async function changeExecution(status:Status) {
  const next = await request({action:status.stopped ? "resume" : "stop",
    expectedEpoch:status.stopEpoch}).catch(()=>null);
  return next && next.stopEpoch===status.stopEpoch+1 && next.stopped!==status.stopped ? next : null;
}

type Props = {status:Status; pending:boolean; onChange:()=>void; onRefresh:()=>void};

const impactSchema=z.strictObject({running:z.boolean(),queued:z.boolean(),paused:z.boolean(),
  uncertain:z.boolean(),grants:z.boolean(),incomplete:z.boolean()});

export function ImpactSummary({value}:{value:unknown}) {
  const check=impactSchema.safeParse(value);
  if(!check.success)return <p role="status">Stop impact unknown. Check again before a drill.</p>;
  const {running,queued,paused,uncertain,grants,incomplete}=check.data;
  const risks=[running && "running work",queued && "queued work",paused && "paused or waiting work",
    uncertain && "unresolved calls",grants && "background access that may need renewal",
    incomplete && "incomplete project coverage"].filter(Boolean);
  return <div role="status">
    <p>{risks.length ? "Check before a drill — "+risks.join(", ")+"." : "No risks found in the checked records."}</p>
    <p>Snapshot of the run ledger and visible or indexed projects. Confirm direct reviewer calls,
      external queues and Jira sends separately. New work can start at any time.</p>
  </div>;
}

function StopImpact({epoch}:{epoch:number}) {
  const [checking,setChecking]=useState(false);
  const [impact,setImpact]=useState<unknown>();
  async function check(){
    setChecking(true);
    try {
      const {invoke}=await import("@forge/bridge");
      setImpact(await invoke("execution.control",{action:"impact",expectedEpoch:epoch}) ?? null);
    } catch {setImpact(null);}
    finally {setChecking(false);}
  }
  return <div>
    <button type="button" disabled={checking} onClick={check}>Check stop impact</button>
    {checking ? <p role="status">Checking stop impact…</p> : impact!==undefined && <ImpactSummary value={impact}/>}
  </div>;
}

export function ControlPanel({status,pending,onChange,onRefresh}:Props) {
  const action = status.stopped ? "Resume execution" : "Emergency stop";
  return <section aria-label="Site execution controls" aria-busy={pending} className="docket-tools">
    <h2>Site execution</h2>
    <span role="status" className="docket-scope">
      {pending ? "Checking…" : status.stopped ? "Stopped" : "Enabled"}
    </span>
    <fieldset disabled={pending} className="docket-tools" style={{border:0,padding:0,margin:0,minWidth:0}}>
      <Confirmation title={action + " for all teams?"} trigger={action}
        confirm={status.stopped ? "Resume" : "Stop execution"} onConfirm={onChange}>
        <p>{status.stopped
          ? "New runs can start after safety checks. Previously queued runs will not restart."
          : "Stop new Docket runs across this Jira site, including scheduled runs. Requests already sent may still incur charges."}</p>
      </Confirmation>
      <button type="button" onClick={onRefresh}>Refresh status</button>
    </fieldset>
    {!status.stopped && !pending && <StopImpact key={status.stopEpoch} epoch={status.stopEpoch}/>}
  </section>;
}

export function ExecutionControl() {
  const [status,setStatus] = useState<Status|null>(null);
  const [unknown,setUnknown] = useState(false);
  const [pending,setPending] = useState(false);
  const busy = useRef(false);

  useEffect(()=>{
    let active = true;
    request({action:"status"}).then(value=>{
      if (active) setStatus(value);
    }).catch(()=>{ if (active) setUnknown(true); });
    return ()=>{active=false;};
  },[]);

  async function update(change:boolean) {
    if (busy.current || (change && !status)) return;
    busy.current = true;
    setPending(true);
    try {
      const next = change && status ? await changeExecution(status) : await request({action:"status"});
      setStatus(next);
      setUnknown(change && !next);
    } catch {
      setStatus(null);
      setUnknown(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (unknown) return <div className="docket-tools">
    <p role="alert">Site execution status is unknown. Refresh before making changes.</p>
    <button type="button" disabled={pending} onClick={()=>update(false)}>Refresh status</button>
  </div>;
  return status && <ControlPanel status={status} pending={pending}
    onChange={()=>update(true)} onRefresh={()=>update(false)} />;
}
