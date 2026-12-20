import {z} from "zod";
import {initialLedger} from "../domain/runs";
import type {RevisionStore} from "./storage";

const projectId=z.string().regex(/^[1-9]\d{0,254}$/);
const page=z.object({startAt:z.literal(0),total:z.number().int().positive(),isLast:z.literal(true),
  values:z.array(z.object({id:projectId})).max(25)}).refine(p=>p.total===p.values.length && p.total===new Set(p.values.map(v=>v.id)).size);
const index=z.object({data:z.array(projectId).max(25)});
const tracking=z.object({data:z.object({parked:z.array(z.unknown()),runtime:z.object({
  issues:z.array(z.object({phase:z.enum(["pending","current","stale","held","failed","excluded"])}))
}).nullable()})});
const ledger=z.object({
  safety:z.object({stopEpoch:z.number().int().nonnegative(),stopped:z.literal(false),calls:z.array(z.object({
    status:z.enum(["queued","running","done","transient","permanent","cancelled","unknown"])}))}),
  jobs:z.array(z.object({phase:z.enum(["queued","running","waiting-input","waiting-approval","paused","cancelled","failed","completed"])})),
  budget:z.object({calls:z.array(z.object({status:z.enum(["reserved","unknown","settled"])}))})
});

// A point-in-time impact summary, never an authorization to stop. The automatic
// index excludes default manual projects. Include the admin's Jira directory too.
export async function stopImpact(store:RevisionStore,installationId:string,expectedEpoch:number,
  projects:()=>Promise<unknown>){
  const scope={area:"execution" as const,installationId};
  const row=await store.read(scope,"ledger");
  const {jobs,safety,budget}=ledger.parse(row===null?initialLedger():row.value);
  if(safety.stopEpoch!==expectedEpoch)return null;
  const result={
    running:jobs.some(j=>j.phase==="running") || safety.calls.some(c=>c.status==="running"),
    queued:jobs.some(j=>j.phase==="queued") || safety.calls.some(c=>c.status==="queued"),
    paused:jobs.some(j=>["paused","waiting-input","waiting-approval"].includes(j.phase)),
    uncertain:budget.calls.some(c=>c.status!=="settled") || safety.calls.some(c=>c.status==="unknown"),
    grants:false,incomplete:false
  };
  const directory=await store.read(scope,"project-automation-index-v1");
  const indexed=new Set(directory?index.parse(directory.value).data:[]);
  const ids=new Set(indexed);
  const available=page.safeParse(await projects().catch(()=>null));
  if(!available.success) result.incomplete=true;
  else for(const {id} of available.data.values)ids.add(id);
  if(ids.size>25) return {...result,incomplete:true};
  for(const id of ids){
    const target={area:"project" as const,installationId,projectId:id};
    const [grant,record]=await Promise.all([
      store.read(target,"project:offline-reader"),store.read(target,"project-tracking-v1")
    ]);
    // A marker can still be at risk even in manual mode. Do not test it by using it.
    if(grant && grant.value!==null) result.grants=true;
    if(!record){
      if(indexed.has(id))result.incomplete=true;
      continue;
    }
    const {data}=tracking.parse(record.value);
    if(indexed.has(id) && !data.runtime)result.incomplete=true;
    if(data.parked.length || data.runtime?.issues.some(i=>i.phase==="pending"))result.queued=true;
    if(data.runtime?.issues.some(i=>i.phase==="held"))result.paused=true;
  }
  if((await store.read(scope,"ledger"))?.version!==row?.version ||
    (await store.read(scope,"project-automation-index-v1"))?.version!==directory?.version)result.incomplete=true;
  return result;
}
