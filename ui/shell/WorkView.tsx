import React from "react";
import {z} from "zod";
import "./work-view.css";

const id=z.string().min(1);
const date=z.iso.date();
const status=z.enum(["todo","in_progress","done"]);
const row=z.object({
  itemId:id,kind:z.enum(["jira","personal"]),taskId:id.nullable(),title:z.string(),
  issueKey:id.nullable(),jiraStatus:z.object({name:z.string()}).nullable(),status,
  dueDate:date.nullable(),due:z.string(),relations:z.array(z.object({type:id})),
  priority:z.object({score:z.number(),factors:z.array(z.object({
    factor:id,value:z.number().nullable(),contribution:z.number(),weight:z.number().optional()
  }))})
});
const shared={
  sort:z.enum(["manual","recommended"]).default("recommended"),
  defaultTeamId:id.nullable(),
  today:date,timeZone:id,assumedUtc:z.boolean(),versions:z.object({
    settings:z.number().int().nonnegative(), candidates:z.number().int().nonnegative().default(0)
  }),
  projects:z.array(z.object({
    id,key:id,included:z.boolean(),importance:z.number().min(0).max(1).nullable()
  })).default([]),
  candidates:z.array(z.object({
    id,title:id,suggestedDueDate:date.optional(),sourceIssueKey:id.optional(),
    evidence:z.array(z.object({issueId:id,quote:z.string()})).min(1)
  })).default([]),
  coverage:z.object({jiraComplete:z.boolean()}),myDay:z.array(id),total:z.number().int().nonnegative(),
  smartLists:z.array(z.object({id,name:id,filters:z.record(z.string(),z.array(id))})),
  list:z.object({rows:z.array(row)}),
  dayPreview:z.object({
    date,capacityMinutes:z.number(),totalMinutes:z.number(),defer:z.array(id),
    suggestions:z.array(z.object({itemId:id,estimateMinutes:z.number().nullable()})),
    conflicts:z.array(z.object({type:id}))
  }),
  conflicts:z.array(z.object({type:id,date:date.optional(),itemId:id.optional(),itemIds:z.array(id).optional(),
    start:z.string().optional(),minutes:z.number().optional(),capacityMinutes:z.number().optional(),
    dependsOn:id.optional(),dueDate:date.optional(),dependencyDueDate:date.optional()}))
};
export const workSnapshot=z.discriminatedUnion("view",[
  z.object({...shared,view:z.literal("list")}),
  z.object({...shared,view:z.literal("board"),board:z.object({
    columns:z.array(z.object({id:status,itemIds:z.array(id)}))
  })}),
  z.object({...shared,view:z.literal("calendar"),calendar:z.object({
    days:z.array(z.object({date,entries:z.array(z.object({itemId:id}))})),
    outside:z.array(id),unscheduled:z.array(id)
  })}),
  z.object({...shared,view:z.literal("timeline"),timeline:z.object({
    bars:z.array(z.object({itemId:id,start:date,end:date})),unscheduled:z.array(id)
  })})
]).refine(work=>{
  const ids=new Set(work.list.rows.map(r=>r.itemId));
  if(work.today!==work.dayPreview.date || work.dayPreview.suggestions.some(s=>!ids.has(s.itemId))
    || work.dayPreview.defer.some(key=>!ids.has(key)) || work.myDay.some(key=>!ids.has(key))) return false;
  if(ids.size!==work.total || ids.size!==work.list.rows.length) return false;
  if(work.view==="list") return true;
  const projected=work.view==="board" ? work.board.columns.flatMap(c=>c.itemIds)
    : work.view==="calendar" ? [...work.calendar.days.flatMap(d=>d.entries.map(e=>e.itemId)),
      ...work.calendar.outside,...work.calendar.unscheduled]
    : [...work.timeline.bars.map(b=>b.itemId),...work.timeline.unscheduled];
  return new Set(projected).size===ids.size && projected.every(key=>ids.has(key))
    && (work.view==="calendar" || projected.length===ids.size);
});

type Snapshot=z.infer<typeof workSnapshot>;
export type TaskLayout=Snapshot["view"];
const labels={todo:"To do",in_progress:"In progress",done:"Done"};
const words=(s:string)=>s.replaceAll("_"," ").replace(/([A-Z])/g," $1").toLowerCase();
const dayNumber=(s:string)=>Date.parse(s)/86400000;

function DayPlanner({work,onPlan}:{work:Snapshot;onPlan:(ids:string[])=>void}) {
  const preview=work.dayPreview;
  const available=new Map(work.list.rows.filter(r=>r.status!=="done").map(r=>[r.itemId,r]));
  const planned=work.myDay.filter(key=>available.has(key));
  const recommended=preview.suggestions.map(s=>s.itemId);
  const [selection,setSelection]=React.useState(planned.length ? planned : recommended);
  const estimates=new Map(preview.suggestions.map(s=>[s.itemId,s.estimateMinutes]));
  const order=new Set([...recommended,...preview.defer,...available.keys()]);
  return <details className="work-planner">
    <summary>Plan My Day</summary>
    <p>Suggested plan · {preview.totalMinutes} min of {preview.capacityMinutes} min · {preview.conflicts.length} schedule conflicts</p>
    <p>Choose from all open tasks. Saving replaces today’s plan without changing Jira.</p>
    {[...order].map(key=>{
      const item=available.get(key);
      if(!item) return null;
      const estimate=estimates.get(key);
      return <label key={key}>
        <input type="checkbox" checked={selection.includes(key)} onChange={event=>
          setSelection(event.target.checked ? [...selection,key] : selection.filter(id=>id!==key))}/>
        <span>{item.issueKey && item.issueKey+" · "}{item.title}
          {estimates.has(key) && (estimate===null?" · Estimate missing":" · "+estimate+" min")}
          {preview.defer.includes(key) && " · Suggested for later"}
          {work.conflicts.some(c=>c.date===work.today && (c.itemId===key || c.itemIds?.includes(key))) && " · Schedule conflict"}
        </span>
      </label>;
    })}
    <div className="docket-fields">
      <button type="button" onClick={()=>setSelection(recommended)}>Use suggestions</button>
      <button type="button" disabled={selection.length>100 || !work.coverage.jiraComplete}
        onClick={()=>onPlan(selection)}>{selection.length ? "Save My Day ("+selection.length+")" : "Clear My Day"}</button>
    </div>
    {!work.coverage.jiraComplete && <p>Refresh Jira results before replacing your plan.</p>}
    {selection.length>100 && <p>Choose up to 100 tasks.</p>}
  </details>;
}

export type OrderChange={sort:"manual";manualOrder:string[]}|{sort:"recommended"};
function TaskOrder({work,save}:{work:Snapshot;save:(change:OrderChange)=>void}) {
  const [items,setItems]=React.useState(work.list.rows);
  function move(index:number,offset:number){
    const next=[...items];
    const [moved]=next.splice(index,1);
    next.splice(index+offset,0,moved!);
    setItems(next);
  }
  return <>
    <div className="docket-fields">
      <span>{work.sort==="manual"?"Manual order":"Recommended order"}</span>
      {work.sort==="manual" && <button type="button" onClick={()=>save({sort:"recommended"})}>
        Use recommended order</button>}
    </div>
    {items.length>1 && items.length<=500 && <details>
      <summary>Edit task order</summary>
      <ol>{items.map((item,index)=><li key={item.itemId}>
        <div className="docket-fields">
          <span>{item.issueKey && item.issueKey+" · "}{item.title}</span>
          <button type="button" disabled={index===0} aria-label={"Move up "+item.title}
            onClick={()=>move(index,-1)}>Move up</button>
          <button type="button" disabled={index===items.length-1} aria-label={"Move down "+item.title}
            onClick={()=>move(index,1)}>Move down</button>
        </div>
      </li>)}</ol>
      <button type="button" onClick={()=>save({sort:"manual",manualOrder:items.map(item=>item.itemId)})}>Save order</button>
      <button type="button" onClick={()=>setItems(work.list.rows)}>Reset changes</button>
    </details>}
  </>;
}

export function WorkView({work,filter,onView,onPlan,onSort,personal,filtered=false}:{
  onSort?:(change:OrderChange)=>void;
  filtered?:boolean;
  onPlan:(ids:string[])=>void;
  work:Snapshot;filter:string;onView:(layout:TaskLayout)=>void;personal:(taskId:string,date?:string|undefined)=>React.ReactNode
}) {
  const rows=work.list.rows.filter(r=>filter==="all" || (filter==="done" ? r.status==="done" : r.status!=="done"));
  const byId=new Map(rows.map(r=>[r.itemId,r]));
  const card=(key:string,date?:string)=>{
    const item=byId.get(key);
    if(!item) return null;
    const conflicts=work.conflicts.filter(c=>c.itemId===key || c.itemIds?.includes(key));
    const controls=item.kind==="personal" && item.taskId ? personal(item.taskId,date) : null;
    return <article className="work-card" key={key}>
      {controls || <>
        <strong>{item.issueKey && <span>{item.issueKey} · </span>}{item.title}</strong>
        <div>{item.jiraStatus?.name || labels[item.status]}{item.dueDate && " · Due "+item.dueDate}</div>
      </>}
      <div className="docket-fields">
        {work.myDay.includes(key) && <span className="docket-scope">My Day</span>}
        {item.due==="today" && <span>Due today</span>}
        {item.due==="overdue" && <strong>Overdue</strong>}
        {[...new Set(item.relations.map(r=>r.type))].map(type=>
          <span key={type} className="docket-scope">{words(type)}</span>)}
      </div>
      {conflicts.map((c,i)=>{
        const dependency=c.dependsOn && byId.get(c.dependsOn);
        if(c.type==="dependency_order" && !dependency) return null;
        return <div key={i}>Schedule conflict · {words(c.type)} {c.date} {c.start}
          {c.type==="overload" && c.minutes!==undefined && c.capacityMinutes!==undefined &&
            <span> · {c.minutes-c.capacityMinutes} min over capacity ({c.minutes} of {c.capacityMinutes} min)</span>}
          {dependency && <span> · Due {c.dueDate}, before {dependency.issueKey??dependency.title} on {c.dependencyDueDate}</span>}
        </div>;
      })}
      <details><summary>Priority · {item.priority.score} / 100</summary>
        <ul>{item.priority.factors.map(f=><li key={f.factor}>{words(f.factor)} · {f.value===null?"Missing data":f.weight===undefined?f.contribution:f.contribution+" of "+f.weight+" points"}</li>)}</ul>
      </details>
    </article>;
  };
  const group=(title:string,ids:string[],always=false,date?:string)=>{
    const visible=ids.filter(key=>byId.has(key));
    if(!always && !visible.length) return null;
    return <section key={title}><h3>{title} · {visible.length}</h3>{visible.map(key=>card(key,date))}</section>;
  };
  function layout(){
    if(!rows.length) return <p role="status">{work.total?"No tasks match this filter.":"No tasks yet."}</p>;
    if(work.view==="board") return <div className="work-columns">
      {work.board.columns.map(c=>group(labels[c.id],c.itemIds,true))}
    </div>;
    if(work.view==="calendar") return <>
      <div className="work-columns">{work.calendar.days.map(d=>group(d.date,d.entries.map(e=>e.itemId),true,d.date))}</div>
      {group("Outside this week",work.calendar.outside)}
      {group("Unscheduled",work.calendar.unscheduled)}
    </>;
    if(work.view==="timeline"){
      const bars=work.timeline.bars.filter(b=>byId.has(b.itemId)).sort((a,b)=>a.start.localeCompare(b.start));
      const start=dayNumber(bars[0]?.start ?? work.today);
      const span=bars.reduce((max,b)=>Math.max(max,dayNumber(b.end)-start+1),1);
      return <>{bars.map(b=><section key={b.itemId}>
        <strong>{b.start} – {b.end}</strong>
        <div className="work-track" aria-hidden="true"><div style={{
          marginInlineStart:100*(dayNumber(b.start)-start)/span+"%",
          width:100*(dayNumber(b.end)-dayNumber(b.start)+1)/span+"%"
        }}/></div>{card(b.itemId)}
      </section>)}{group("Unscheduled",work.timeline.unscheduled)}</>;
    }
    return rows.map(r=>card(r.itemId));
  }
  return <div className="work-view">
    <div className="docket-fields" role="group" aria-label="Task view">
      {(["list","board","calendar","timeline"] as const).map(v=>
        <button type="button" key={v} aria-pressed={v===work.view} onClick={()=>{if(v!==work.view) onView(v);}}>
          {v[0]!.toUpperCase()+v.slice(1)}
        </button>)}
      <span role="status">{rows.length} of {work.total}</span>
    </div>
    <div>Today · {work.today} · {work.assumedUtc?"UTC (fallback)":work.timeZone} · My Day {work.myDay.filter(id=>byId.has(id)).length}
      {" · Due today "}{rows.filter(r=>r.due==="today").length}
      {" · Overdue "}{rows.filter(r=>r.due==="overdue").length}
      {" · Waiting on others "}{rows.filter(r=>r.relations.some(rel=>rel.type==="waiting")).length}
      {" · Needs review "}{rows.filter(r=>r.relations.some(rel=>rel.type==="needs_review")).length}</div>
    {!work.coverage.jiraComplete && <p role="status">Jira results may be incomplete. Refresh tasks to check again.</p>}
    {!filtered && <DayPlanner work={work} onPlan={onPlan}/>}
    {onSort && work.view==="list" && !filtered && filter==="all" && work.coverage.jiraComplete &&
      <TaskOrder work={work} save={onSort}/>}
    {layout()}
  </div>;
}
