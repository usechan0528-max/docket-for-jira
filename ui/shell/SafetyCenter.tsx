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
  targets:z.array(z.object({
    ref:z.string(),kind:z.enum(["team","agent","task","root","area"]),version:count,
    state:z.enum(["active","paused","terminated"]),threshold:count.optional(),
    limit:z.object({period:z.string(),version:count,calls:count.optional(),cost:count.optional()}).optional(),
    used:z.object({calls:count,cost:count,unknown:count}).optional()
  })).default([]),
  periods:z.object({day:period,week:period,month:period})
})});
type Status=z.infer<typeof response>["data"];

export function SafetyCenter(){
  const [status,setStatus]=useState<Status>();
  const [failed,setFailed]=useState(false);
  const serial=useRef(0);
  async function load(current?:Status,command?:Record<string,unknown>){
    const id=++serial.current;
    setStatus(undefined);
    setFailed(false);
    try{
      const {invoke}=await import("@forge/bridge");
      const raw=await invoke<unknown>("safety.scope",command??(current?
        {action:current.paused?"resume":"pause",expectedVersion:current.version}:{action:"status"}));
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
      {status.targets.length>0 && <section>
        <h3>Work controls and spending limits</h3>
        <p>References identify work in this area. Resuming allows new submissions only. Termination is permanent.</p>
        {status.targets.map(t=>{
          const label=t.kind==="area"?"This area":({root:"Root task",task:"Task",team:"Team",agent:"Agent"}[t.kind]+" · "+t.ref.slice(0,10));
          const change=(action:string)=>void load(undefined,{action,ref:t.ref,expectedVersion:t.version});
          return <details key={t.ref}>
            <summary>{label}{!["root","area"].includes(t.kind) && " · "+t.state}
              {!!t.threshold && " · "+t.threshold+"% threshold reached"}</summary>
            {!["root","area"].includes(t.kind) && t.state!=="terminated" && <div className="docket-fields">
              {(!status.siteStopped || t.state==="active") && <button type="button"
                onClick={()=>change(t.state==="paused"?"resume":"pause")}>{t.state==="paused"?"Resume":"Pause"}</button>}
              <Confirmation title={"Terminate "+label+"?"} trigger="Terminate" confirm="Terminate permanently"
                onConfirm={()=>change("terminate")}><p>Future submissions for this reference will be blocked.</p></Confirmation>
            </div>}
            {t.used && <p>{t.used.calls} calls · {t.used.cost} micro-units including {t.used.unknown} unresolved.
              {t.threshold===100?" New paid calls held.":t.threshold===90?" Low-priority calls held.":""}</p>}
            {t.kind!=="task" && <form className="docket-fields" onSubmit={event=>{
              event.preventDefault();
              const data=new FormData(event.currentTarget);
              if(!data.get("calls") && !data.get("cost")) return;
              void load(undefined,{action:"limit",ref:t.ref,period:data.get("period"),expectedVersion:t.limit?.version??0,
                ...(data.get("calls")?{calls:Number(data.get("calls"))}:{}),
                ...(data.get("cost")?{cost:Number(data.get("cost"))}:{})});
            }}>
              <label>Period<select name="period" defaultValue={t.limit?.period??"month"}>
                <option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option>
              </select></label>
              <label>Calls<input type="number" min="0" name="calls" defaultValue={t.limit?.calls}/></label>
              <label>Cost in micro-units<input type="number" min="0" name="cost" defaultValue={t.limit?.cost}/></label>
              <button type="submit">Save limit</button>
            </form>}
          </details>;
        })}
      </section>}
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
      <p>Amounts are usage units, not prices{status.currency!=="unknown" && <> · Currency {status.currency}</>}</p>
      <p>Reviewer-trial calls started with “Analyze with…” on an issue have their own shared allowance and are not counted here.</p>
      <p>Estimated month-end cost · {status.monthEnd??"Unavailable"}</p>
    </>}
  </section>;
}
