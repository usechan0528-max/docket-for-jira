import {z} from "zod";
import {readQueuedEvent,queuedProjectEvent,type ProjectEventDeps,type ProjectEventOutcome} from "./hosts/project-events";
import {eventControls,type QueuedEvent,type TestControls} from "./test-controls";
import type {RevisionStore} from "./storage";

export const PROJECT_QUEUE="docket-projects";

export async function pushProject(body:unknown) {
  const {Queue}=await import("@forge/events");
  try {
    await new Queue({key:PROJECT_QUEUE}).push({body:body as Record<string,unknown>,
      concurrency:{key:"project-analysis",limit:1}});
  } catch(error) {
    console.warn("Docket project push failed",pushFailure(error,body));
    throw error;
  }
}

/** What a rejected push may log: the platform's own code and detail, and the body's shape. Never ids or text. */
export function pushFailure(error:unknown,body:unknown) {
  const e=(error ?? {}) as {name?:unknown;message?:unknown;code?:unknown;details?:unknown};
  const text=(value:unknown)=>typeof value==="string" || typeof value==="number" ? String(value).slice(0,200) : null;
  const shape=body && typeof body==="object" && !Array.isArray(body) ? Object.keys(body).sort().join(",") : typeof body;
  return JSON.stringify({name:text(e.name),message:text(e.message),code:text(e.code),
    details:text(typeof e.details==="object" && e.details ? JSON.stringify(e.details) : e.details),
    shape:shape.slice(0,120),bytes:Buffer.byteLength(JSON.stringify(body ?? null))});
}

type Run=Parameters<NonNullable<ProjectEventDeps["observe"]>>[0];
type Process=(event:unknown,observe:NonNullable<ProjectEventDeps["observe"]>)=>Promise<ProjectEventOutcome[]>;
const projectId=z.string().regex(/^[1-9]\d{0,17}$/);
/** A full check. Without a project it fans out to one message per enabled project. */
const check=z.strictObject({type:z.literal("reconcile"),projectId:projectId.optional(),
  hop:z.number().int().min(0).max(64).optional()});
/**
 * One invocation saves its progress before the platform limit and leaves the rest queued.
 * It then queues itself again, at most this many times and only after analysis or a listing checkpoint advanced,
 * so a project converges without waiting for the hourly check and cannot loop.
 */
export const MAX_HOPS=8;

export interface ProjectQueueDeps {
  store:RevisionStore;
  installationId:string;
  controls:TestControls|null;
  process:Process;
  push(body:unknown):Promise<void>;
  /** Projects with analysis records in this installation. */
  projects():Promise<string[]>;
  clock?:()=>string;
}

/**
 * One queue delivery: a product event or a full check. Bodies carry ids and counts only.
 * With active test controls for the project, a delivery can also be withheld and the outcome
 * and attempt count of each delivery are logged.
 */
export async function consumeProject(deps:ProjectQueueDeps,body:unknown):Promise<ProjectEventOutcome[]|null> {
  const event=(readQueuedEvent(body)??queuedProjectEvent(body)) as QueuedEvent|null;
  const full=event ? null : check.safeParse(body);
  if(!event && !full?.success) return null;
  if(full?.success && !full.data.projectId) {
    for(const id of await deps.projects()) await deps.push({type:"reconcile",projectId:id,hop:0});
    return [];
  }
  const target=event ? event.issue.fields?.project.id : full!.data!.projectId;
  const hop=full?.success ? full.data.hop ?? 0 : 0;
  const controls=deps.controls?.events && deps.controls.installationId===deps.installationId &&
    target===deps.controls.projectId ? deps.controls : null;
  const log=controls ? eventControls(deps.store,deps.installationId,controls.projectId,deps.clock) : null;
  if(log && event && await log.intercept(event)) return [];
  const runs:Run[]=[];
  const outcomes=await deps.process(event ?? {type:"reconcile",projectId:target},run=>{runs.push(run);});
  const run=runs.find(item=>item.projectId===target) ?? runs[0];
  if(log) await log.record(event,outcomes.map(o=>o.outcome).join(",") || "untracked",
    run?.attempts ?? null,run?.retryLimit ?? null,run?.pending ?? null);
  if(run && hop<MAX_HOPS && (run.listingAdvanced || (run.pending>0 && run.attempts>0)))
    await deps.push({type:"reconcile",projectId:run.projectId,hop:hop+1});
  return outcomes;
}
