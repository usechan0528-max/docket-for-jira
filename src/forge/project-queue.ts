import {z} from "zod";
import {queuedProjectEvent,type ProjectEventDeps,type ProjectEventOutcome} from "./hosts/project-events";
import {eventControls,type QueuedEvent,type TestControls} from "./test-controls";
import type {RevisionStore} from "./storage";

export const PROJECT_QUEUE="docket-projects";

export async function pushProject(body:unknown) {
  const {Queue}=await import("@forge/events");
  await new Queue({key:PROJECT_QUEUE}).push({body:body as Record<string,unknown>,
    concurrency:{key:"project-analysis",limit:1}});
}

type Process=(event:unknown,observe:NonNullable<ProjectEventDeps["observe"]>)=>Promise<ProjectEventOutcome[]>;
const reconcile=z.strictObject({type:z.literal("reconcile"),projectId:z.string().regex(/^[1-9]\d{0,17}$/)});

/**
 * One queue delivery. Without active test controls this is the product path only: a validated
 * event is processed and anything else is dropped. With controls for the event's project, a
 * delivery can be withheld, a queued reconcile is accepted for that project, and the outcome
 * and attempt count of each delivery are logged (ids and counts, never content).
 */
export async function consumeProject(deps:{store:RevisionStore;installationId:string;controls:TestControls|null;
  process:Process;clock?:()=>string},body:unknown):Promise<ProjectEventOutcome[]|null> {
  const controls=deps.controls?.events && deps.controls.installationId===deps.installationId ? deps.controls : null;
  const event=queuedProjectEvent(body) as QueuedEvent|null;
  const manual=event || !controls ? null : reconcile.safeParse(body);
  if(!event && !(manual?.success && manual.data.projectId===controls!.projectId)) return null;
  const projectId=event ? event.issue.fields?.project.id : controls!.projectId;
  const log=controls && projectId===controls.projectId
    ? eventControls(deps.store,deps.installationId,controls.projectId,deps.clock) : null;
  if(log && event && await log.intercept(event)) return [];
  let run:{attempts:number;retryLimit:number}|null=null;
  const outcomes=await deps.process(body,info=>{if(info.projectId===projectId) run=info;});
  if(log) await log.record(event,outcomes.map(o=>o.outcome).join(",") || "untracked",
    (run as {attempts:number}|null)?.attempts ?? null,(run as {retryLimit:number}|null)?.retryLimit ?? null);
  return outcomes;
}
