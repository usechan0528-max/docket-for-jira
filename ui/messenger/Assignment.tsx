import React,{useRef,useState} from "react";
import {z} from "zod";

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

export function WeeklyAssignments() {
  const [items,setItems]=useState<(Location & {title:string})[]>([]);
  const [notice,setNotice]=useState("");
  const ticket=useRef(0);
  async function load(item?:Location) {
    const current=++ticket.current;
    setNotice("Checking access…");
    try {
      if(item) {
        const detail=await readAssignment(item);
        if(current===ticket.current) setNotice(detail);
        return;
      }
      setItems([]);
      const {scopeKey,rooms}=z.object({scopeKey:z.string(),rooms:z.array(z.object({
        id:z.string(),title:z.string(),scopeKey:z.string(),messages:z.array(z.object({
          command:z.string().optional(),id:z.string(),text:z.string()
        }))
      }))}).parse(await request("messenger.rooms",{}));
      if(current!==ticket.current) return;
      const next=rooms.filter(r=>r.scopeKey===scopeKey).flatMap(r=>r.messages
        .filter(m=>m.command==="/assign" && /\severy\s/i.test(m.text))
        .map(m=>({roomId:r.id,scopeKey,messageId:m.id,title:r.title+" · "+m.text.slice(0,100)})));
      setItems(next);
      setNotice(next.length?"Select an assignment to check its current schedule.":"No weekly assignments found.");
    } catch {
      if(current===ticket.current) {setItems([]);setNotice("Assignment unavailable. Refresh to check access.");}
    }
  }
  return <section aria-label="Messenger assignments" style={{overflowWrap:"anywhere"}}>
    <button type="button" onClick={()=>void load()}>Check weekly assignments</button>
    {items.length>0 && <ul>{items.map(item=><li key={item.roomId+":"+item.messageId}>
      <button type="button" onClick={()=>void load(item)}>{item.title}</button>
    </li>)}</ul>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
