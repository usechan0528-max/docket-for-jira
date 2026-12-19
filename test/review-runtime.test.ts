import {DatabaseSync} from "node:sqlite";
import {expect,test,vi} from "vitest";
import {RevisionStore,schema} from "../src/forge/storage";
import {ReleaseTeamStore} from "../src/forge/release-store";
import {releaseReviewHost} from "../src/forge/hosts/release-review";
import {reviewQueue,consumeReview,type ReviewGrant} from "../src/forge/review-runtime";
import {executionControl} from "../src/forge/execution";
import type {Ledger} from "../src/domain/runs";

const actor={installationId:"install",accountId:"owner",projectId:"123",cloudId:"cloud",moduleKey:"docket-project"};
const scope={installationId:"install",area:"execution" as const};
async function setup(){
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const release=new ReleaseTeamStore(store,actor);
  const at=new Date().toISOString();
  await release.putTeam({installationId:"install",ownerAccountId:"owner",projectId:"123",teamId:"team",
    templateId:"release-review-preset",name:"Review",normalizedName:"review",reportFormat:"brief",
    members:[{role:"pm",title:"PM",leader:true},{role:"qa",title:"QA",leader:false}],version:1,createdAt:at,updatedAt:at},null);
  const events:unknown[]=[];
  const queue=reviewQueue(store,actor,async ticket=>{events.push(ticket);});
  const qa=vi.fn(async()=>({candidates:[],claims:[]}));
  const pm=vi.fn(async()=>({summary:"Check",questions:[]}));
  const grant:ReviewGrant={
    reader:{
      canBrowseProject:async()=>true, canViewIssue:async()=>true,
      effectivePolicy:async()=>({version:"1"}),
      readIssue:async()=>({installationId:"install",projectId:"123",issueId:"22",issueKey:"PAY-22",
        status:{name:"Done",category:"done"},complete:true,sources:[{
          id:"ref",issueId:"22",kind:"comment",revision:"1",authorId:"owner",createdAt:at,
          visibility:"public",blocks:[{kind:"text",text:"Please share QA results."}],mentions:[],references:[]
        }]})
    },
    current:()=>true,unitCost:1,
    limits:[{scope:"installation",period:"day",cost:1000000},{scope:"root:task-id",period:"lifetime",calls:3}],
    model:{qaModelVersion:"fake-qa",pmModelVersion:"fake-pm",interpret:qa,synthesize:pm}
  };
  const result=await releaseReviewHost({store:()=>release,reader:()=>grant.reader,queue,
    ids:{next:prefix=>prefix+"-id"},clock:{now:()=>at}},actor,
    {action:"review.start",issueKey:"PAY-22",idempotencyKey:"review-test-1"});
  expect(result.ok).toBe(true);
  expect(events).toHaveLength(1);
  expect(JSON.stringify(events)).not.toMatch(/owner|PAY-22/);
  return {store,queue,qa,pm,grant,ticket:events[0],ledger:()=>store.read<Ledger>(scope,"ledger")};
}

test("review queue rejects forged, foreign and duplicate tickets and parks without a grant",async()=>{
  const {store,queue,qa,grant,ticket}=await setup();
  expect(await consumeReview(store,"install",{ownerAccountId:"owner"})).toBe("invalid");
  expect(await consumeReview(store,"other",ticket)).toBe("skipped");
  expect(await consumeReview(store,"install",ticket)).toBe("parked");
  expect(await queue.parked("install","task-id")).toBe(true);
  expect(await consumeReview(store,"install",ticket,async()=>grant)).toBe("skipped");
  expect(qa).not.toHaveBeenCalled();
});

test("review model stages share the installation budget and one root across duplicate deliveries",async()=>{
  const {store,grant,ticket,qa,pm,ledger}=await setup();
  const run=()=>consumeReview(store,"install",ticket,async()=>grant);
  expect((await Promise.all([run(),run()])).sort()).toEqual(["processed","skipped"]);
  expect(qa).toHaveBeenCalledTimes(1);
  expect(pm).toHaveBeenCalledTimes(1);
  const result=await ledger();
  expect(result?.value.budget.calls.map(c=>c.status)).toEqual(["settled","settled"]);
  expect(result?.value.jobs.map(j=>j.rootTaskId)).toEqual(["task-id","task-id"]);
});

test("review work queued before a stop cannot run after resume",async()=>{
  const {store,ticket,qa,grant}=await setup();
  await executionControl(store,"install",async()=>true,{action:"stop",expectedEpoch:0});
  await executionControl(store,"install",async()=>true,{action:"resume",expectedEpoch:1});
  expect(await consumeReview(store,"install",ticket,async()=>grant)).toBe("parked");
  expect(qa).not.toHaveBeenCalled();
});

test("a late QA response cannot create a report or start PM after emergency stop",async()=>{
  const {store,grant,qa,pm,ticket,ledger}=await setup();
  qa.mockImplementationOnce(async()=>{
    await executionControl(store,"install",async()=>true,{action:"stop",expectedEpoch:0});
    return {claims:[],candidates:[]};
  });
  expect(await consumeReview(store,"install",ticket,async()=>grant)).toBe("parked");
  expect(pm).not.toHaveBeenCalled();
  const task=await new ReleaseTeamStore(store,actor).getTask("install","task-id");
  expect(task?.reportId).toBeUndefined();
  expect((await ledger())?.value.budget.calls[0]?.status).toBe("unknown");
});

test("a metered review reserves token ceilings and bills usage rather than the domain estimate",async()=>{
  const {store,grant,ticket,ledger}=await setup();
  const measured={...grant,quote:12000,meter:()=>({model:"approved",inputTokens:21,outputTokens:8}),
    price:{inputRate:1,outputRate:2}};
  expect(await consumeReview(store,"install",ticket,async()=>measured)).toBe("processed");
  const row=await ledger();
  expect(row?.value.budget.calls).toHaveLength(2);
  for(const call of row!.value.budget.calls)
    expect(call).toMatchObject({status:"settled",actualCost:37,maxCost:12000,meter:measured.meter()});
});
test("missing provider usage never becomes a synthetic receipt",async()=>{
  const {store,grant,ticket,ledger}=await setup();
  const unknown={...grant,quote:12000,meter:()=>undefined,price:{inputRate:1,outputRate:2}};
  await consumeReview(store,"install",ticket,async()=>unknown);
  expect((await ledger())?.value.budget.calls[0]).toMatchObject({status:"unknown",maxCost:12000});
});

test("a delayed duplicate closes a lost QA attempt once, without a new call or settlement",async()=>{
  const {store,grant,ticket,qa,pm,ledger}=await setup();
  const release=new ReleaseTeamStore(store,actor);
  const delayed=vi.fn(async(_ticket:unknown,_delay:number)=>{});
  const run=()=>consumeReview(store,"install",ticket,async()=>grant,delayed);
  const old=await release.getTask("install","task-id");
  const now=Date.now();
  await store.transition<any,void>(scope,"review-ticket:"+(ticket as {key:string}).key,null,value=>({
    state:{...value,status:"claimed",claimedAt:now-240000},result:undefined
  }));
  expect(await release.putTask({...old!,updatedAt:new Date(now-1000).toISOString(),version:old!.version+1,
    stages:{...old!.stages,qa:{...old!.stages.qa,status:"running",attempts:1}}},old!.version)).toBe(true);
  expect(await run()).toBe("skipped");
  expect(delayed).toHaveBeenCalledWith(ticket,210);
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now+245000);
  try {
    expect((await Promise.all([run(),run()])).sort()).toEqual(["processed","skipped"]);
    expect(await run()).toBe("skipped");
    expect(await release.getTask("install","task-id")).toMatchObject({state:"partial",modelCalls:1,
      stages:{qa:{failure:"interrupted"}}});
    expect(qa).not.toHaveBeenCalled();
    expect(pm).not.toHaveBeenCalled();
    expect(await ledger()).toBeFalsy();
  } finally {vi.useRealTimers();}
});

test("a failed watchdog push leaves the initial ticket claimable by platform retry",async()=>{
  const {store,grant,ticket,qa}=await setup();
  await expect(consumeReview(store,"install",ticket,async()=>grant,async()=>{throw Error("transport");}))
    .rejects.toThrow("transport");
  expect(qa).not.toHaveBeenCalled();
  const delayed=vi.fn(async()=>{});
  expect(await consumeReview(store,"install",ticket,async()=>grant,delayed)).toBe("processed");
  expect(delayed).toHaveBeenCalledWith(ticket,210);
  expect(qa).toHaveBeenCalledTimes(1);
});

test("recovery cannot close or publish a stage after project access was withdrawn",async()=>{
  const {store,grant,ticket,qa,pm}=await setup();
  const release=new ReleaseTeamStore(store,actor);
  const old=await release.getTask("install","task-id");
  const stale=Date.now()-240000;
  await store.transition<any,void>(scope,"review-ticket:"+(ticket as {key:string}).key,null,value=>({
    state:{...value,status:"claimed",claimedAt:stale},result:undefined
  }));
  await release.putTask({...old!,updatedAt:new Date(stale).toISOString(),version:old!.version+1,
    stages:{...old!.stages,qa:{...old!.stages.qa,status:"running",attempts:1}}},old!.version);
  const denied={...grant,reader:{...grant.reader,canBrowseProject:async()=>false}};
  expect(await consumeReview(store,"install",ticket,async()=>denied)).toBe("parked");
  expect((await release.getTask("install","task-id"))?.state).toBe("working");
  expect(qa).not.toHaveBeenCalled();
  expect(pm).not.toHaveBeenCalled();
});

test("a parked review resumes once on request after model access is granted",async()=>{
  const {store,queue,qa,pm,grant,ticket}=await setup();
  expect(await consumeReview(store,"install",ticket)).toBe("parked");
  const pushed:unknown[]=[];
  const again=reviewQueue(store,actor,async(next,delay)=>{pushed.push([next,delay]);});
  const release=new ReleaseTeamStore(store,actor);
  const host=(payload:unknown)=>releaseReviewHost({store:()=>release,reader:()=>grant.reader,queue:again,
    ids:{next:prefix=>prefix+"-id"},clock:{now:()=>new Date().toISOString()}},actor,payload);
  expect(await host({action:"review.status",taskId:"task-id"})).toMatchObject({ok:true,data:{phase:"waiting",
    task:{modelCalls:0},authorization:{teamId:"team",projectId:"123",issueId:"22"}}});
  const [first,second]=await Promise.all([host({action:"review.resume",taskId:"task-id"}),
    host({action:"review.resume",taskId:"task-id"})]);
  expect(first).toMatchObject({ok:true,data:{phase:"working"}});
  expect(second.ok).toBe(true);
  expect(pushed).toEqual([[ticket,0]]);
  expect(await queue.parked("install","task-id")).toBe(false);
  expect(await consumeReview(store,"install",ticket,async()=>grant)).toBe("processed");
  expect(qa).toHaveBeenCalledTimes(1);
  expect(pm).toHaveBeenCalledTimes(1);
  const done=await host({action:"review.resume",taskId:"task-id"});
  expect(done).toMatchObject({ok:true,data:{phase:"done",task:{modelCalls:2}}});
  expect(JSON.stringify(done)).not.toContain("authorization");
  expect(pushed).toHaveLength(1);
});

test("a review parked in the middle of a stage is closed as interrupted after its lease, never re-run",async()=>{
  const {store,grant,ticket,qa,pm}=await setup();
  const release=new ReleaseTeamStore(store,actor);
  let live=true;
  qa.mockImplementationOnce(async()=>{live=false;throw Error("lost");});
  await consumeReview(store,"install",ticket,async()=>({...grant,current:()=>live}));
  expect(await release.getTask("install","task-id")).toMatchObject({state:"working",stages:{qa:{status:"running",attempts:1}}});
  const pushed:[unknown,number][]=[];
  const again=reviewQueue(store,actor,async(next,delay)=>{pushed.push([next,delay ?? 0]);});
  expect(await again.resume("install","task-id")).toBe(true);
  expect(await again.resume("install","task-id")).toBe(false);
  expect(pushed).toHaveLength(1);
  expect(pushed[0]![1]).toBeGreaterThan(0);
  expect(await consumeReview(store,"install",ticket,async()=>grant)).toBe("skipped");
  const now=Date.now();
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now+245000);
  try {
    expect(await consumeReview(store,"install",ticket,async()=>grant)).toBe("processed");
    expect(await release.getTask("install","task-id")).toMatchObject({state:"partial",
      stages:{qa:{status:"failed",failure:"interrupted",retryable:true},pm:{status:"blocked"}}});
    expect(qa).toHaveBeenCalledTimes(1);
    expect(pm).not.toHaveBeenCalled();
  } finally {vi.useRealTimers();}
});

test("a review parked before a stop stays parked when resumed",async()=>{
  const {store,ticket}=await setup();
  expect(await consumeReview(store,"install",ticket)).toBe("parked");
  await executionControl(store,"install",async()=>true,{action:"stop",expectedEpoch:0});
  await executionControl(store,"install",async()=>true,{action:"resume",expectedEpoch:1});
  const pushed:unknown[]=[];
  expect(await reviewQueue(store,actor,async next=>{pushed.push(next);}).resume("install","task-id")).toBe(false);
  expect(pushed).toEqual([]);
});
