import React,{useRef,useState} from "react";
import {z} from "zod";
import {GUARDIAN_MODES} from "../../src/domain/guardian/types";

const mode=z.enum(GUARDIAN_MODES);
const descriptions={
  off:"Off",observe:"Observe · record",alert:"Alert · warn",
  intervene:"Intervene · request a pause",protect:"Protect · request isolation"
};
const labels={
  maxCostPerReview:"Max cost per review (micro-units)",maxConcurrent:"Concurrent reviews",
  timeoutMs:"Timeout (ms)",isolateAfterFailures:"Isolate after consecutive failures",
  isolateAfterAlerts:"Isolate after alerts per hour"
};
const limitKeys=Object.keys(labels) as (keyof typeof labels)[];
const version=z.number().int().nonnegative();
const response=z.object({ok:z.literal(true),data:z.object({
  configured:mode,effective:mode,ceiling:mode,gated:z.boolean(),adjustable:z.boolean(),version,
  installationVersion:version,canManageSite:z.boolean(),installation:z.object({
    personal:z.boolean(),project:z.boolean(),limits:z.record(z.string(),version)
  }).optional()
})});

export function GuardianPreferences(){
  const [data,setData]=useState<z.infer<typeof response>["data"]>();
  const [failed,setFailed]=useState(false);
  const serial=useRef(0);
  async function load(payload:Record<string,unknown>={action:"status"}){
    const id=++serial.current;
    setData(undefined);
    setFailed(false);
    try{
      const {invoke}=await import("@forge/bridge");
      const raw=await invoke<unknown>("guardian.preferences",payload);
      const parsed=response.parse(raw && typeof raw==="object" && "body" in raw?raw.body:raw);
      if(serial.current===id) setData(parsed.data);
    }catch{if(serial.current===id) setFailed(true);}
  }
  const site=data?.canManageSite && data.installation;
  return <details onToggle={e=>{
    if(e.currentTarget.open) void load();
    else {serial.current++;setData(undefined);}
  }}>
    <summary>Guardian preferences</summary>
    {!data ? failed?<p role="alert">Preferences unavailable. Recheck permissions and refresh.
      <button type="button" onClick={()=>void load()}>Refresh preferences</button></p>:<p>Checking permissions…</p>:<>
      <p role="status">Configured: {data.configured} · Applied: {data.effective}</p>
      {data.gated && <p>Review is disabled for this release. Saving preferences will not start Guardian or incur charges.</p>}
      {data.adjustable ? <form className="docket-fields" onSubmit={event=>{
        event.preventDefault();
        void load({action:"area",expectedVersion:data.version,installationVersion:data.installationVersion,
          idempotencyKey:crypto.randomUUID(),mode:new FormData(event.currentTarget).get("mode")});
      }}>
        <label>Area review mode<select name="mode" defaultValue={data.configured}>
          {GUARDIAN_MODES.slice(0,GUARDIAN_MODES.indexOf(data.ceiling)+1).map(value=>
            <option key={value} value={value}>{descriptions[value]}</option>)}
        </select></label>
        <button type="submit">Save area mode</button>
      </form>:<p>The site policy sets the mode for this area.</p>}
      {site && <form onSubmit={event=>{
        event.preventDefault();
        const form=new FormData(event.currentTarget);
        void load({action:"installation",expectedVersion:data.installationVersion,idempotencyKey:crypto.randomUUID(),
          mode:form.get("mode"),personal:form.has("personal"),project:form.has("project"),
          limits:Object.fromEntries(limitKeys.map(key=>[key,Number(form.get(key))]))});
      }}>
        <h3>Site policy</h3>
        <p>Applies to existing and new teams. Allowed overrides can only lower the mode.</p>
        <div className="docket-fields">
          <label>Default and maximum mode<select name="mode" defaultValue={data.ceiling}>
            {GUARDIAN_MODES.map(value=><option key={value} value={value}>{descriptions[value]}</option>)}
          </select></label>
          <label><input type="checkbox" name="personal" defaultChecked={site.personal}/> Allow personal overrides</label>
          <label><input type="checkbox" name="project" defaultChecked={site.project}/> Allow project overrides</label>
        </div>
        <div className="docket-fields">{limitKeys.map(key=><label key={key}>{labels[key]}
          <input type="number" name={key} required min="1" step="1" defaultValue={site.limits[key]||""}/>
        </label>)}</div>
        <button type="submit">Save site policy</button>
      </form>}
    </>}
  </details>;
}
