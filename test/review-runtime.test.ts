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
