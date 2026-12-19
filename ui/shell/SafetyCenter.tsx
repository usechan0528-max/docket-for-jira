import {GuardianPreferences} from "./GuardianPreferences";
import React,{useEffect,useRef,useState} from "react";
import {z} from "zod";
import {Confirmation} from "../components/Workspace";

const count=z.number().nonnegative();
const period=z.object({
  calls:z.object({total:count,guardian:count}),
  tokens:z.object({input:count,output:count,unmeasuredCalls:count}),
  durationMs:count,peakConcurrency:count,held:count,unresolved:count,
  guardian:z.object({estimated:count,reserved:count}),
  cost:z.object({reserved:count,estimated:count,confirmed:count,unmeasuredCalls:count,unconfirmedCalls:count})
});
const response=z.object({ok:z.literal(true),data:z.object({
  currency:z.string(),monthEnd:count.nullable(),version:count,paused:z.boolean(),siteStopped:z.boolean(),guardian:z.enum(["off","unknown"]),
  periods:z.object({day:period,week:period,month:period})
})});
type Status=z.infer<typeof response>["data"];

export function SafetyCenter(){
  const [status,setStatus]=useState<Status>();
  const [failed,setFailed]=useState(false);
  const serial=useRef(0);
  async function load(current?:Status){
    const id=++serial.current;
    setStatus(undefined);
    setFailed(false);
    try{
      const {invoke}=await import("@forge/bridge");
      const raw=await invoke<unknown>("safety.scope",current?
        {action:current.paused?"resume":"pause",expectedVersion:current.version}:{action:"status"});
      const result=response.parse(raw && typeof raw==="object" && "body" in raw?raw.body:raw);
      if(id===serial.current) setStatus(result.data);
    }catch{if(id===serial.current) setFailed(true);}
  }
  useEffect(()=>{void load();return ()=>{serial.current++;};},[]);
  return <section>
    <header><h2>Safety Center</h2>
      <button type="button" disabled={!status&&!failed} onClick={()=>void load()}>Refresh controls</button>
    </header>
    {failed?<p role="alert">Unable to verify access or the current state. Refresh before trying again.</p>:
      !status?<p role="status">Checking access…</p>:<>
      <div className="docket-fields">
        <strong role="status">{status.siteStopped?"Site stopped":status.paused?"Area paused":"Area active"}</strong>
        <span>Guardian · {status.guardian}</span>
        {!status.siteStopped && <Confirmation title={status.paused?"Resume this area?":"Pause this area?"}
          trigger={status.paused?"Resume area":"Pause area"} confirm={status.paused?"Confirm resume":"Confirm pause"}
          onConfirm={()=>void load(status)}>
          <p>{status.paused?"New work must pass safety checks. Earlier queued work will not restart.":
            "Block new runs in this area. Calls already sent may still incur charges."}</p>
        </Confirmation>}
      </div>
      <GuardianPreferences/>
      <h3>Usage by period</h3>
      <p>Only ledger calls linked to this area are included. Periods start at midnight UTC. Weeks start on Monday.</p>
      {(["day","week","month"] as const).map(key=>{
        const {calls,tokens,durationMs,peakConcurrency,cost,held,unresolved,guardian}=status.periods[key];
        return <section key={key}>
          <h4>{{day:"Today",week:"This week",month:"This month"}[key]}</h4>
          <p>{calls.total} calls including {calls.guardian} Guardian · Peak concurrency {peakConcurrency} · Recorded duration {durationMs} ms</p>
          <p>{tokens.input} input and {tokens.output} output tokens · {tokens.unmeasuredCalls} unmeasured calls</p>
          <p>Reserved {cost.reserved} · Estimated {cost.estimated}{cost.unmeasuredCalls>0 && " (partial)"}
            {" · "}Confirmed charges {cost.confirmed}{(cost.unconfirmedCalls>0 || unresolved>0) && " (partial)"}</p>
          {unresolved>0 && <p>Awaiting reconciliation · {unresolved} calls · {held} held within reservations</p>}
          {calls.guardian>0 && <p>Guardian share included above · {guardian.estimated} estimated · {guardian.reserved} reserved</p>}
        </section>;
      })}
      <p>Amounts in ledger micro-units · Currency {status.currency} · Unit prices unavailable</p>
      <p>Estimated month-end cost · {status.monthEnd??"Unavailable"}</p>
    </>}
  </section>;
}
