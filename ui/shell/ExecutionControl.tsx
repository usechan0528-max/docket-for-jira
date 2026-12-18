import React, { useEffect, useRef, useState } from "react";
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
