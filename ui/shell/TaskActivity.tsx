import React from "react";
import {z} from "zod";
import {Confirmation} from "../components/Workspace";

const id=z.string().min(1);
const instant=z.iso.datetime({offset:true});
export const activityFields={
  checklist:z.array(z.object({id,text:id,done:z.boolean()})).default([]),
  timeEntries:z.array(z.object({id,source:z.enum(["manual","timer"]),start:instant,end:instant})).default([]),
  recurrence:z.object({freq:z.enum(["daily","weekly","monthly"]),interval:z.number().int().positive()}).nullable().default(null),
  occurrences:z.record(z.iso.date(),z.enum(["open","done","skipped"])).default({})
};
type Activity={ [K in keyof typeof activityFields]:z.infer<(typeof activityFields)[K]> };
type Command=(type:string,fields:Record<string,unknown>)=>void;

function TimeLog({entries,command}:{entries:Activity["timeEntries"];command:Command}) {
  const format=new Intl.DateTimeFormat("en",{dateStyle:"medium",timeStyle:"short"});
  return <details>
    <summary>Time log · {entries.length}</summary>
    <p>Device time · {format.resolvedOptions().timeZone}. Overlaps count once.</p>
    <form className="docket-fields" onSubmit={event=>{
      event.preventDefault();
      const form=event.currentTarget;
      const input=form.elements.namedItem("start") as HTMLInputElement;
      const local=input.value.replace(" ","T");
      const start=new Date(local);
      const minutes=Number(new FormData(form).get("minutes"));
      // Reject local times normalized across a daylight-saving gap.
      if(!Number.isFinite(start.getTime()) || local > "9999-12-30T23:59" || !z.iso.date().safeParse(local.slice(0,10)).success ||
          new Date(start.getTime()-start.getTimezoneOffset()*60000).toISOString().slice(0,16)!==local){
        input.setCustomValidity("Choose a valid local time.");
        input.reportValidity();
        return;
      }
      command("time.add",{start:start.toISOString(),end:new Date(start.getTime()+minutes*60000).toISOString()});
    }}>
      <label>Start time<input type="text" required name="start" placeholder="YYYY-MM-DD HH:MM" maxLength={16}
        onInput={e=>e.currentTarget.setCustomValidity("")}/></label>
      <label>Duration (minutes)<input type="number" required name="minutes" min="1" max="1440"/></label>
      <button type="submit">Log time</button>
    </form>
    {entries.map(entry=>{
      const start=Date.parse(entry.start),end=Date.parse(entry.end);
      const range=format.format(start)+" – "+format.format(end);
      return <div className="docket-fields" key={entry.id}>
        <strong>{entry.source==="manual"?"Manual":"Timer"} · {Math.round((end-start)/60000)} min</strong>
        <span>{range}</span>
        <Confirmation title="Remove this time entry?" trigger="Remove entry" confirm="Remove entry"
          onConfirm={()=>command("time.remove",{entryId:entry.id})}><p>{range}</p></Confirmation>
      </div>;
    })}
  </details>;
}

export function TaskActivity({item,command,date}:{
  item:Activity & {status:string};command:Command;date:string|undefined
}) {
  const {checklist,occurrences,recurrence}=item;
  const history=Object.entries(occurrences).filter(([,status])=>status!=="open").sort().reverse();
  return <>
    {recurrence && item.status==="open" && <>
      {date && !occurrences[date] ? <div className="docket-fields">
        <span>{date}</span>
        <button type="button" onClick={()=>command("occurrence.set",{date,status:"done"})}>Complete occurrence</button>
        <button type="button" onClick={()=>command("occurrence.set",{date,status:"skipped"})}>Skip occurrence</button>
      </div> : <p>Open Calendar to manage individual occurrences.</p>}
      <details>
        <summary>Occurrence history · {history.length}</summary>
        {history.map(([day,status])=><div key={day} className="docket-fields">
          <span>{day} · {status}</span>
          <button type="button" onClick={()=>command("occurrence.set",{date:day,status:"open"})}>Reopen occurrence</button>
        </div>)}
      </details>
    </>}
    <details>
      <summary>Checklist · {checklist.filter(c=>c.done).length} of {checklist.length}</summary>
      {checklist.map(c=><div className="docket-fields" key={c.id}>
        <label><input type="checkbox" checked={c.done}
          onChange={e=>command("checklist.toggle",{itemId:c.id,done:e.target.checked})}/> {c.text}</label>
        <Confirmation trigger="Remove item" title="Remove this checklist item?" confirm="Remove item"
          onConfirm={()=>command("checklist.remove",{itemId:c.id})}><p>{c.text}</p></Confirmation>
      </div>)}
      {checklist.length<100 && <form className="docket-fields" onSubmit={event=>{
        event.preventDefault();
        const text=String(new FormData(event.currentTarget).get("text")).trim();
        if(text) command("checklist.add",{text});
      }}>
        <label>New checklist item<input name="text" required maxLength={500}/></label>
        <button type="submit">Add item</button>
      </form>}
    </details>
    <TimeLog entries={item.timeEntries} command={command}/>
  </>;
}
