import {z} from "zod";
import type {ReleaseTask} from "../domain/release-team";
import type {ReviewGrant} from "./review-runtime";
import type {RevisionStore} from "./storage";

/**
 * QA test controls for a development installation (TC-A-T03, TC-A-T06, TC-B-M03, TC-B-M07).
 *
 * Off unless an operator sets DOCKET_TEST_CONTROLS for up to two named installations, projects and accounts,
 * in the Forge development environment, with an expiry at most 48 hours ahead. The controls
 * only withhold, repeat or reorder deliveries that Jira already sent, ask for a reconcile, or
 * make a QA attempt fail before the provider is called. They cannot read Jira content, write
 * to Jira, raise a budget, call a model or produce a result.
 */

const id=z.string().trim().min(1).max(255);
const config=z.strictObject({
  installationId:id,projectId:z.string().regex(/^[1-9]\d{0,17}$/),accountId:id,
  expiresAt:z.number().int().positive(),
  events:z.boolean().optional(),
  excludeCanary:z.string().regex(/^PRIVATE-[A-Z0-9-]{8,48}$/).optional(),
  review:z.strictObject({
    stage:z.literal("qa"),mode:z.enum(["error","stall"]),
    attempts:z.array(z.number().int().min(1).max(3)).min(1).max(3)
  }).optional()
});
export type TestControls=z.infer<typeof config>;
const MAX_WINDOW=48*3600000;

export function testControls(environment:string,raw=process.env.DOCKET_TEST_CONTROLS,now=Date.now(),site?:string):TestControls|null {
  if(!raw || environment.toLowerCase()!=="development") return null;
  let parsed:TestControls;
  try {
    const data=JSON.parse(raw);
    const candidates=Array.isArray(data)?z.array(config).min(1).max(2).parse(data):[config.parse(data)];
    const selected=site?candidates.filter(c=>c.installationId===site):candidates;
    if(selected.length!==1 || !selected[0]) return null;
    parsed=selected[0];
  } catch {return null;}
  return parsed.expiresAt>now && parsed.expiresAt<=now+MAX_WINDOW ? parsed : null;
}

/**
 * Makes the listed QA attempts fail without contacting the provider. "error" is an ordinary
 * model failure. "stall" also stops the worker's writes, as if it had died mid-stage, so the
 * stage is later closed as interrupted. The reservation made for the call is kept as unknown.
 */
export function withReviewFault(grant:ReviewGrant|null,task:ReleaseTask,controls:TestControls|null):ReviewGrant|null {
  const fault=controls?.review;
  if(!grant || !controls || !fault || task.installationId!==controls.installationId ||
     task.projectId!==controls.projectId || task.ownerAccountId!==controls.accountId) return grant;
  const qa=task.stages.qa;
  if(qa.status!=="pending" || !fault.attempts.includes(qa.attempts+1)) return grant;
  let stalled=false;
  return {...grant,current:()=>!stalled && grant.current(),model:{...grant.model,
    async interpret(){
      if(fault.mode==="stall") stalled=true;
      throw Error("TEST_FAULT");
    }}};
}

// --- Project event controls ---------------------------------------------------------------------

export const TEST_EVENTS_RESOURCE="project-test-events-v1";
const MAX_LOG=200;
const MAX_CAPTURED=20;

/** The queue body: ids and a digest only (see queuedProjectEvent). */
export interface QueuedEvent {
  eventType:string;
  issue:{id:string;fields?:{project:{id:string}}};
  timestamp:string;
}
export interface EventLogRow {
  at:string;
  eventType:string;
  issueId:string|null;
  eventId:string|null;
  outcome:string;
  attempts:number|null;
  retryLimit:number|null;
  /** Issues still queued when the invocation saved. */
  pending?:number|null;
}
interface EventState {holds:Record<string,number>;captured:QueuedEvent[];log:EventLogRow[]}
const empty=():EventState=>({holds:{},captured:[],log:[]});
const scopeOf=(installationId:string,projectId:string)=>({area:"project" as const,installationId,projectId});
const row=(at:string,event:QueuedEvent|null,outcome:string,attempts:number|null=null,retryLimit:number|null=null,
  pending:number|null=null):EventLogRow=>({
  at,eventType:event?.eventType ?? "reconcile",issueId:event?.issue.id ?? null,eventId:event?.timestamp ?? null,
  outcome,attempts,retryLimit,pending
});
const append=(state:EventState,rows:EventLogRow[]):EventState=>{
  const log=[...state.log,...rows];
  return {...state,log:log.slice(Math.max(0,log.length-MAX_LOG))};
};

export function eventControls(store:RevisionStore,installationId:string,projectId:string,clock=()=>new Date().toISOString()) {
  const scope=scopeOf(installationId,projectId);
  const change=<T>(reduce:(state:EventState)=>{state:EventState;result:T})=>
    store.transition<EventState,T>(scope,TEST_EVENTS_RESOURCE,empty(),reduce);
  return {
    /** Withholds the next `count` deliveries for one issue. Zero clears the hold. */
    hold:(issueId:string,count:number)=>change(state=>{
      const holds={...state.holds};
      if(count>0) holds[issueId]=count; else delete holds[issueId];
      return {state:append({...state,holds},[row(clock(),null,`hold:${issueId}:${count}`)]),result:undefined};
    }),
    /** True when the delivery was withheld; it is then neither processed nor acknowledged as seen. */
    intercept:(event:QueuedEvent)=>change(state=>{
      const left=state.holds[event.issue.id] ?? 0;
      if(left<=0 || state.captured.length>=MAX_CAPTURED) return {state,result:false};
      const holds={...state.holds};
      if(left>1) holds[event.issue.id]=left-1; else delete holds[event.issue.id];
      return {state:append({...state,holds,captured:[...state.captured,event]},[row(clock(),event,"held")]),result:true};
    }),
    record:(event:QueuedEvent|null,outcome:string,attempts:number|null,retryLimit:number|null,pending:number|null=null)=>
      change(state=>({state:append(state,[row(clock(),event,outcome,attempts,retryLimit,pending)]),result:undefined})),
    /**
     * Takes every withheld delivery. "discard" drops them (a missed event); otherwise they are
     * returned oldest or newest first, each repeated `copies` times, for the caller to queue.
     */
    release:(order:"fifo"|"lifo"|"discard",copies:number)=>change(state=>{
      const taken=order==="lifo" ? [...state.captured].reverse() : [...state.captured];
      const out=order==="discard" ? [] : taken.flatMap(event=>Array.from({length:copies},()=>event));
      const rows=order==="discard" ? taken.map(event=>row(clock(),event,"discarded"))
        : out.map(event=>row(clock(),event,"released"));
      return {state:append({...state,captured:[]},rows),result:out};
    }),
    async view(){
      const state=(await store.read<EventState>(scope,TEST_EVENTS_RESOURCE))?.value ?? empty();
      return {holds:state.holds,captured:state.captured.map(e=>({eventType:e.eventType,issueId:e.issue.id,eventId:e.timestamp})),
        log:state.log};
    }
  };
}

// --- Interactive entry (project settings page, the named admin only) ------------------------------

const eventAction=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("test.events.view")}),
  z.strictObject({action:z.literal("test.events.hold"),issueKey:z.string().regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/),
    count:z.number().int().min(0).max(5)}),
  z.strictObject({action:z.literal("test.events.release"),order:z.enum(["fifo","lifo","discard"]),
    copies:z.number().int().min(1).max(2)}),
  z.strictObject({action:z.literal("test.reconcile")})
]);

export interface TestEventPorts {
  projectId:string;
  /** Issue id for a key in this project as the caller can read it now, or null. */
  issueId(issueKey:string):Promise<string|null>;
  push(body:unknown):Promise<void>;
}

export async function testEventsHost(controls:ReturnType<typeof eventControls>,ports:TestEventPorts,input:unknown) {
  const parsed=eventAction.safeParse(input);
  if(!parsed.success) return null;
  const command=parsed.data;
  if(command.action==="test.events.hold") {
    const issueId=await ports.issueId(command.issueKey);
    if(!issueId) return null;
    await controls.hold(issueId,command.count);
  } else if(command.action==="test.events.release") {
    for(const event of await controls.release(command.order,command.copies)) await ports.push(event);
  } else if(command.action==="test.reconcile") {
    await ports.push({type:"reconcile",projectId:ports.projectId});
    await controls.record(null,"reconcile_requested",null,null);
  }
  return controls.view();
}

/** Reads the environment only when an operator has set the variable, so the product path never depends on it. */
export function activeTestControls(environment:()=>unknown,site?:string):TestControls|null {
  if(!process.env.DOCKET_TEST_CONTROLS) return null;
  const type=environment();
  return typeof type==="string" ? testControls(type,undefined,Date.now(),site) : null;
}
