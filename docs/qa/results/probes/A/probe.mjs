// Run from built Track A checkout: node ../.../probe.mjs
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const created=[],specs=[];
function add(path,body){writeFileSync(path,body,{flag:"wx"});created.push(path);return path}
function extra(name,text,edit=s=>s){
 const base=readFileSync("test/"+name+".test.ts","utf8");
 specs.push(add("test/qa-a-"+name+".test.ts",edit(base)+"\n"+text))
}
function run(args){const r=spawnSync(process.execPath,args,{stdio:"inherit"});if(r.status!==0)process.exitCode=1}
try {
extra("messenger",`
test("001 002 008",()=>{
 const first=sendMessage(room,ctx,{text:"@QA Engineer @QA Engineer"});
 expect(first.messages[0].targets).toEqual(["qa"]);
 expect(sendMessage(first,{...ctx,messageId:"second"},{text:"@everyone"}).messages[1].targets.sort()).toEqual(["pm","qa"]);
 const dm=sendMessage({...room,kind:"dm",members:room.members.slice(0,2)},ctx,{text:"PRIVATE-77"});
 const other={...room,id:"other"};
 const denied=forwardMessage(dm,other,ctx,{messageId:"first",excerpt:"PRIVATE-77",destinationId:"other",recipients:[]});
 expect(denied.messages).toHaveLength(0);
 let s=sendMessage(room,{...ctx,now:35900000},{...message,sendAt:36000000});
 for(let i=0;i<2;i++)s=deliverScheduled(s,{...ctx,now:36000000+i,canRead:()=>false},"first");
 expect(readMessages(s,{...ctx,now:36000100})).toHaveLength(0);
});`);
extra("meetings",`
test("004 005",()=>{
 expect(createMeeting({...req,members:["qa","pm","dev"]},policy).plans).toHaveLength(3);
 const old=createMeeting(req,policy);
 const stop=advanceMeeting(old.state,{type:"pause"},policy);
 expect(stop.plans).toHaveLength(0);
 const edited=advanceMeeting(stop.state,{type:"agenda",agenda:"Rollback"},policy);
 const resumed=advanceMeeting(edited.state,{type:"resume"},policy);
 expect(JSON.stringify(resumed.state)).toContain("Rollback");
 expect(resumed.plans.map(p=>p.sourceRefs)).toEqual([["issue"],["issue"]]);
});`);
extra("messenger-workflow",`
test("007 weekly recurrence",async()=>{
 const {workflow,db,input}=await setup("/assign @qa PAY-142 every Monday 10 KST verify report link");
 await workflow.apply(actor,input);
 await workflow.advance(actor,input,{type:"pause"});
 const result=await workflow.advance(actor,input,{type:"resume"});
 expect(result.pending).toHaveLength(1);
 expect(JSON.stringify(db.prepare("select body from docket_state").all()).includes("weekly")).toBe(true);
});`,s=>s.replace('return { workflow, grant, store, clock','return { db, workflow, grant, store, clock'));
extra("review-runtime","",s=>s.replace("now-240000","now-179000").replace("now-1000).toISOString(),version:old","now-179000).toISOString(),version:old").replace('expect(delayed).toHaveBeenCalledWith(ticket,210);','expect(delayed).not.toHaveBeenCalled();').replace('vi.setSystemTime(now+245000)','vi.setSystemTime(now+31000)'));
extra("reports",`
test("012 013 014 015",()=>{
 const start=10*3600000,day={...policy,now:start,routes:{Normal:"leader"}};
 const fire=(severity,patch={})=>routeReport(initialReports(),{...event,severity},{...day,...patch});
 expect(fire("Critical").plans.map(p=>p.target)).toEqual(["me"]);
 expect(routeReport(fire("Normal").state,null,{...day,now:start+900000}).plans.map(p=>p.target)).toEqual(["lead"]);
 expect(fire("Info").status).toBe("logged");
 expect(fire("High",{leader:"absent",fallback:"backup"}).plans.map(p=>p.target)).toEqual(["backup"]);
 expect(fire("High",{leader:"absent",fallback:"intruder"}).plans).toHaveLength(0);
 for(const [min,n] of [[1319,1],[1320,0],[419,0],[420,1]])expect(fire("High",{now:min*60000}).plans).toHaveLength(n);
 expect(fire("Critical",{now:23*3600000,urgentOverride:true}).plans).toHaveLength(1);
 const p={...day,watched:["issue"],reminderMs:1800000,escalateAfterMs:1800000};
 let s=initialReports(),count=0;
 for(let i=0;i<3;i++){const a=routeReport(s,event,p);s=a.state;count+=a.plans.length}
 expect(count).toBe(1);
 const held=routeReport(s,null,{...p,now:start+1800000,snoozeUntil:start+2400000});
 expect(held.plans).toHaveLength(0);
 expect(routeReport(held.state,null,{...p,now:start+2400000,permitted:()=>false}).plans).toHaveLength(0);
 expect(routeReport(held.state,null,{...p,now:start+2400000}).plans.length).toBeLessThanOrEqual(1);
});`);
extra("budget",`
test("023 024 025 027",()=>{
 expect([quoteCost(100,50,2,4),quoteCost(100,25,2,4)]).toEqual([400,300]);
 const reserved=reserveCall(empty,{...req,maxCost:400,limits:[{...global,cost:400},root]});expect(usageFor(reserved.state,global,0).reserved).toBe(400);expect(usageFor(settleCall(reserved.state,"first",300).state,global,0)).toMatchObject({charged:300,reserved:0});\n for(const n of [69,70,89,90,99,100,101]){
  const a=reserveCall(empty,{...req,maxCost:n});
  expect(a.ok).toBe(n<=100);
  if(n>100)continue;
  expect(a.threshold).toBe(n===100?100:n>=90?90:n>=70?70:0);
  expect(reserveCall(a.state,{...req,callId:"low",maxCost:1,lowPriority:true}).ok).toBe(n+1<90);
 }
 const now=Date.parse("2027-01-31T23:59Z"),next=now+60000;
 const limits=[...["day","week","month"].map(period=>({scope:"installation",period,cost:100})),root,{scope:"guardian",period:"lifetime",calls:1}];
 const a=reserveCall(empty,{...req,now,guardian:true,limits});
 expect(a.ok).toBe(true);
 const b=settleCall(a.state,"first",100);
 for(const q of limits.slice(0,3)){
  expect(usageFor(b.state,q,now).calls).toBe(1);
  expect(usageFor(b.state,q,next).calls).toBe(0);
 }
 expect(usageFor(b.state,root,next).calls).toBe(1);
 expect(reserveCall(b.state,{...req,callId:"again",now:next,guardian:true,limits}).ok).toBe(false);
});`);
extra("anthropic",`
test("037",async()=>{
 vi.stubEnv("ANTHROPIC_API_KEY","CANARY-KEY");
 const log=vi.spyOn(console,"log"),warn=vi.spyOn(console,"warn"),err=vi.spyOn(console,"error");
 vi.useFakeTimers();
 http.mockResolvedValueOnce(new Response("CANARY-PRIVATE",{status:429}));
 http.mockImplementationOnce((_,init)=>new Promise((_,reject)=>init.signal.addEventListener("abort",()=>reject(Error()))));
 const first=await callModel(policy,facts),second=callModel(policy,facts);
 await vi.advanceTimersByTimeAsync(30000);
 expect(JSON.stringify([first,await second,...[log,warn,err].map(x=>x.mock.calls)])).not.toContain("CANARY");
 for(const [url,init] of http.mock.calls){expect(url).toBe("https://api.anthropic.com/v1/messages");expect(init.body).not.toContain("CANARY")}
 expect(http).toHaveBeenCalledTimes(2);
 vi.restoreAllMocks();
});`);
extra("project-runtime-integration",`test("031 037",async()=>{
 const {runtime,flags,interpret}=setup();
 await runtime.reconcile();await runtime.runPending();
 expect(JSON.stringify(interpret.mock.calls)).not.toContain("CANARY");
 expect(interpret).toHaveBeenCalledTimes(1);
 flags.revoked=true;
 expect(await runtime.results()).toEqual([]);expect(await runtime.activity()).toEqual([]);
});`,s=>s.replace("total:1,comments:[comment]","total:2,comments:[comment,{...comment,id:'15',visibility:{type:'role'},body:{...comment.body,content:[{type:'paragraph',content:[{type:'text',text:'CANARY-PRIVATE'}]}]}}]"));
extra("billing-evidence",`
import {reserveCall,settleCall,usageFor,initialBudget} from "../src/domain/budget";
test("024",async()=>{
 const db=new DatabaseSync(":memory:");db.exec(schema);
 const store=new RevisionStore({read:async(sql,args)=>db.prepare(sql).get(...args) as any,write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)});
 const limits=[{scope:"installation",period:"day",cost:500},{scope:"root:r",period:"lifetime",calls:4},{scope:"team",period:"day",cost:100}];
 const run=callId=>store.transition(scope,"balance",initialBudget(),s=>{const r=reserveCall(s,{callId,rootTaskId:"r",maxCost:100,now:10,limits});return {state:r.state,result:r.ok}});
 expect((await Promise.all([run("a"),run("b")])).sort()).toEqual([false,true]);
 const s=(await store.read(scope,"balance")).value;
 expect(s.calls).toHaveLength(1);const id=s.calls[0].id;
 const t=settleCall(settleCall(s,id,100).state,id,100).state;
 for(const l of limits)expect(usageFor(t,l,10)).toMatchObject({calls:1,charged:100,reserved:0});
});
test("023",async()=>{
 const {apply,read}=await fixture();
 expect(await apply(receipt())).toBe("applied");
 const s=(await read()).value.budget,call=s.calls[0];
 expect(usageFor({calls:[{...call,actualCost:300}]},{scope:"installation",period:"day"},10)).toMatchObject({charged:300,reserved:0});
});`,s=>s.replaceAll("amount:12","amount:300").replaceAll("maxCost:100","maxCost:400").replaceAll("confirmedCost:12","confirmedCost:300"));
extra("facts",`
test("029 030 031",async()=>{
 const {engine,preprocess,infer,decide}=fixture();
 const issues=Array.from({length:1000},(_,i)=>({...base,issueId:String(i)}));
 for(const n of [0,1,2]){
  await Promise.all(issues.map(s=>engine.evaluate(n===2&&s.issueId==="7"?{...s,revision:"2"}:s,roles,0)));
  expect(preprocess).toHaveBeenCalledTimes(n===2?1001:1000);
 }
 expect(infer).not.toHaveBeenCalled();
 decide.mockReturnValue(null);
 const x={...base,issueId:"another"};
 const selected=roles.slice(0,2);
 await engine.evaluate(x,selected,0);
 const changed=[{...selected[0],instructions:"new"},selected[1]];
 await engine.evaluate(x,changed,0);await engine.evaluate(x,changed,0);
 expect(infer).toHaveBeenCalledTimes(3);
 await engine.evaluate({...x,installationId:"b"},changed,0);
 expect(infer).toHaveBeenCalledTimes(5);
});`);

extra("runs",`
test("009",()=>{const first={...job,taskId:'a',parentTaskId:'r',callId:'1',action:'brief',agentRunId:'b',deadline:10000};let s=send(send(initialLedger(),job,{...gate,safetyLimits:{maxDelegationDepth:2}}),first);const second={...first,taskId:'b',parentTaskId:'a',callId:'2',action:'follow',agentRunId:'c'}; s=send(s,second); expect(()=>send(s,{...second,taskId:'c',parentTaskId:'b',callId:'3',action:'check',agentRunId:'d'})).toThrow();});
test("017",()=>{let s=initialLedger();for(const id of ["user","schedule","event"]){const root={...job,rootTaskId:id,taskId:id,callId:id};s=send(s,root);s=send(s,{...root,taskId:id+"1",agentRunId:id+"a",callId:id+"1",parentTaskId:id,action:"check",deadline:10000});expect(s.jobs.at(-1)).toMatchObject({rootTaskId:id,parentTaskId:id,deadline:10000})}expect(new Set(s.jobs.map(j=>j.rootTaskId)).size).toBe(3)});
test("018",()=>{let late=commit(advanceRun(start(send(initialLedger())),{type:"stop"},gate));try{late=commit(late)}catch{}expect(late.budget.calls).toHaveLength(1);expect(late.jobs[0].result).toBeUndefined()})
`);
extra("safety",`test("020",()=>{const extra={...input,callId:'extra',rootTaskId:'extra',target:'other',userId:'u',projectId:'p',limits:{concurrentModels:2,perUser:1}};const one={...extra,callId:'one',rootTaskId:'one',target:'first'};const active=checkExecution(checkExecution(initialSafety(),one).state,{...one,checkpoint:'start'}).state;expect(checkExecution(checkExecution(active,extra).state,{...extra,checkpoint:'start'}).ok).toBe(false)})`);
let base=readFileSync('test/project-runtime.test.mjs','utf8').split("test('A27")[0]; run([add("test/qa-a-pages.mjs",base+`test('032', async()=>{const {jira,runtime,model}=setup({pageSize:25});for(let i=1;i<=26;i++){let id='OPS-'+i;jira.add(id,{category:'indeterminate',sources:[comment('N'+i,id,'09:00',JIN,'Build note '+i)]})}const list=jira.listIssues.bind(jira);let fail=true;jira.listIssues=async(p,c)=>{if(c&&fail){fail=false;throw Error('transient')}return list(p,c)};runtime.enable();try{await runtime.reconcile()}catch{}assert.equal(fail,false);assert.equal(runtime.status().complete,false);await runtime.reconcile();await runtime.runPending();assert.equal(runtime.status().counts.current,26);assert.equal(model.calls.length,26);});`)]);
add('test/fixtures/qa-a-fixture.tsx',readFileSync('test/fixtures/messenger.tsx','utf8').replace('label: "Internal report" }','label: "Internal report" },{id:"PAY-142",kind:"issue",label:"PAY-142"}'));
run([add("test/qa-a-browser.mjs",readFileSync('test/messenger-browser.mjs','utf8').replace('fixtures/messenger.tsx','fixtures/qa-a-fixture.tsx').replace('await draft.fill("Draft secret");','await draft.fill("DRAFT-ONLY");await field("Attach reference").selectOption("a1");await field("Attach reference").selectOption("PAY-142");').replace('await draft.fill("Project draft");','assert.doesNotMatch(await page.locator("body").textContent(),/DRAFT-ONLY|PAY-142/);await draft.fill("Clean");await button("Send").click();await page.waitForFunction(() => !document.querySelector("fieldset[disabled]"));assert.equal(actions.length,3);assert.doesNotMatch(JSON.stringify(actions.at(-1)),/a1|DRAFT-ONLY|PAY-142/);await draft.fill("Project draft");'))]);
run(['node_modules/vitest/vitest.mjs','run','--config','vitest.config.mts',...specs]);
} finally {for(const p of created)unlinkSync(p)}
