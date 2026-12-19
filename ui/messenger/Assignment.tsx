import { LoadingSkeleton } from "../components/Skeleton";
import React,{useRef,useState} from "react";
import {z} from "zod";
import {Confirmation} from "../components/Workspace";

const assignment=z.object({
  target:z.string(),members:z.array(z.string()),recurrence:z.string(),schedule:z.string(),
  deadline:z.number().int(),completion:z.string(),threadId:z.string()
});
export type Assignment=z.infer<typeof assignment>;
export function assignmentText(task:Assignment) {
  return [task.target,task.members.join(", "),task.recurrence+" on "+task.schedule,
    "Due "+new Date(task.deadline).toISOString(),task.completion,"Report to thread "+task.threadId].join(" · ");
}
async function request(route:string,payload:Record<string,unknown>) {
  const {invoke}=await import("@forge/bridge");
  const result=await invoke<unknown>(route,payload);
  return result && typeof result==="object" && "body" in result?result.body:result;
}
type Location={roomId:string;scopeKey:string;messageId:string};
export async function readAssignment({roomId,scopeKey,messageId}:Location) {
  const {workflow}=z.object({ok:z.literal(true),workflow:z.object({
    taskId:z.string(),status:z.string(),assignment
  })}).parse(await request("messenger.apply",{roomId,scopeKey,requestId:crypto.randomUUID(),
    action:{type:"workflow",event:"details",messageId}}));
  return "Task "+workflow.taskId+" · "+workflow.status+" · "+assignmentText(workflow.assignment);
}

const detail=z.object({
  taskId:z.string().min(1),version:z.number().int().positive(),status:z.string(),
  assignment:assignment.optional(),reportThreadId:z.string().min(1).optional(),
  proposals:z.array(z.object({conclusion:z.string(),uncertainty:z.string(),nextAction:z.string()})).optional(),
  delegation:z.object({members:z.array(z.string()),deadline:z.number().int().min(0).max(8640000000000000),
    recurrence:z.string(),completion:z.string(),mode:z.string(),strategy:z.string()})
});
type Selected={location:Location;flow:z.infer<typeof detail>};
type Operation="pause"|"resume"|"stop";

async function inspect(location:Location,change?:{operation:Operation;flow:Selected["flow"]}) {
  const {roomId,scopeKey,messageId}=location;
  const apply=(event:unknown)=>request("messenger.apply",{roomId,scopeKey,requestId:crypto.randomUUID(),
    action:{type:"workflow",event,messageId}});
  if(change){
    const {operation,flow}=change;
    z.object({ok:z.literal(true),workflow:z.object({taskId:z.literal(flow.taskId)})}).parse(
      await apply({type:"assignment-control",operation,taskId:flow.taskId,expectedVersion:flow.version}));
  }
  const {workflow}=z.object({ok:z.literal(true),workflow:detail}).parse(await apply("details"));
  if(change && workflow.taskId!==change.flow.taskId) throw Error("NOT_AVAILABLE");
  return workflow;
}

export function MessengerAssignments() {
  const [items,setItems]=useState<(Location & {title:string})[]>([]);
  const [notice,setNotice]=useState("");
  const [selected,setSelected]=useState<Selected>();
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  async function load(item?:Location,operation?:Operation) {
    if(running.current) return;
    running.current=true;
    setBusy(true);
    setSelected(undefined);
    setNotice("Checking access…");
    try {
      if(item) {
        const flow=await inspect(item,operation && selected ? {operation,flow:selected.flow} : undefined);
        setSelected({location:item,flow});
        setNotice("");
        return;
      }
      setItems([]);
      const {scopeKey,rooms}=z.object({scopeKey:z.string(),rooms:z.array(z.object({
        id:z.string(),title:z.string(),scopeKey:z.string(),canSend:z.boolean(),commands:z.array(z.string()),messages:z.array(z.object({
          command:z.string().optional(),id:z.string(),text:z.string()
        }))
      }))}).parse(await request("messenger.rooms",{}));
      const next=rooms.filter(r=>r.scopeKey===scopeKey && r.canSend).flatMap(r=>r.messages
        .filter(m=>m.command && r.commands.includes(m.command) && ["/task","/assign","/review"].includes(m.command))
        .map(m=>({roomId:r.id,scopeKey,messageId:m.id,title:r.title+" · "+m.text.slice(0,100)})));
      setItems(next);
      setNotice(next.length?"Select an assignment to check its current status.":"No assignments found.");
    } catch {
      setItems([]);
      setNotice(operation ? "Change not confirmed. Check assignments before trying again." :
        "Assignment unavailable. Refresh to check access.");
    } finally {
      running.current=false;
      setBusy(false);
    }
  }
  const flow=selected?.flow;
  return <section aria-label="Messenger assignments" style={{overflowWrap:"anywhere"}}>
    <h3>Messenger assignments</h3>
    <button type="button" disabled={busy} onClick={()=>void load()}>Check assignments</button>
    {items.length>0 && <ul>{items.map(item=><li key={item.roomId+":"+item.messageId}>
      <button type="button" disabled={busy} onClick={()=>void load(item)}>{item.title}</button>
    </li>)}</ul>}
    {selected && flow && <article>
      <strong>Task {flow.taskId} · {flow.status}</strong>
      <p>{flow.assignment ? assignmentText(flow.assignment) :
        [flow.delegation.members.join(", "),flow.delegation.mode,flow.delegation.strategy,flow.delegation.recurrence,
          "Due "+new Date(flow.delegation.deadline).toISOString(),flow.delegation.completion].join(" · ")}</p>
      {!flow.assignment && flow.reportThreadId && <p>Report to thread {flow.reportThreadId}</p>}
      {flow.proposals?.map((proposal,index)=><section key={index}>
        <h4>AI draft for review</h4>
        <p>{proposal.conclusion}</p>
        <p>Uncertainty · {proposal.uncertainty}</p>
        <p>Next action · {proposal.nextAction}</p>
      </section>)}
      <div className="docket-fields">
        {flow.status==="running" && <button type="button" onClick={()=>void load(selected.location,"pause")}>
          Pause assignment</button>}
        {flow.status==="paused" && <Confirmation title="Resume this assignment?" trigger="Resume assignment"
          confirm="Resume work" onConfirm={()=>void load(selected.location,"resume")}>
          <p>Remaining steps may use the original task budget.</p>
        </Confirmation>}
        {!["cancelled","accepted"].includes(flow.status) && <Confirmation title="Cancel this assignment?"
          trigger="Cancel assignment" confirm="Cancel work" onConfirm={()=>void load(selected.location,"stop")}>
          <p>This ends the Messenger assignment. Jira status and personal task completion stay unchanged.</p>
        </Confirmation>}
      </div>
    </article>}
    {busy ? <LoadingSkeleton layout="inline">{notice}</LoadingSkeleton> : notice && <p role="status">{notice}</p>}
  </section>;
}
