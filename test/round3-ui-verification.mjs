import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { resolveSurface } from "../dist/surface.js";
import { buildOverview, DEFAULT_PERSONAL_WIDGET_ORDER } from "../dist/domain/overview/index.js";
import { computeInsights } from "../dist/domain/insights/index.js";
import { planCoaching } from "../dist/domain/coach/index.js";
import { StudioResolverService } from "../dist/forge/studio-resolvers.js";
import { setup, fakeJira, scopeOf, minaCtx, mutation, ok, TEAMS } from "./fixtures/workspace-scenario.mjs";
import { JIRA_ITEMS, REQUESTS } from "./fixtures/my-work-scenario.mjs";

const LONG_BILINGUAL_QUOTE =
  "결제 배포(PAY-42) 전 QA 회귀 검증 및 롤백 시나리오 확인 완료했습니다 — Verified checkout billing idempotency, webhook retry backoff, and database rollback safety across staging clusters before Friday 09:00 KST cutoff.";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const project = { id: "10", key: "PAY" };
  const issue = { id: "15", key: "PAY-42" };
  let admin = true;
  let moduleKey = "docket-global";
  let coachConsent = false;
  let coachAllowed = true;
  const studio = new StudioResolverService();
  const connectedSources = [
    {
      sourceId: "doc-bilingual-1",
      scope: { installationId: "install", scopeType: "personal", ownerAccountId: "viewer" },
      sourceType: "jira_comment",
      title: "PAY-42 QA Sign-Off (Bilingual)",
      referenceMode: "Pinned",
      revision: "rev-2",
      syncStatus: "synced",
      connectedAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z"
    }
  ];

  await page.exposeFunction("lookup", (payload) =>
    resolveSurface(
      {
        moduleKey,
        accountId: "viewer",
        cloudId: "site",
        installContext: "ari:cloud:jira::site/site",
        extension: { project, issue }
      },
      payload,
      {
        project: async () => ({ ...project, canManage: admin }),
        issue: async () => ({ ...issue, projectId: project.id })
      }
    )
  );

  await page.exposeFunction("studio", ({ name, payload }) => {
    const reqId = payload.requestId;
    if (name === "insights.get") {
      if (!coachAllowed) return { ok: false, requestId: reqId };
      const nowMs = Date.parse("2026-12-19T02:00:00.000Z");
      const consent = { ownerAccountId: "viewer", active: coachConsent, consentVersion: coachConsent ? 1 : 0 };
      const samples = coachConsent
        ? [
            {
              taskId: "t1",
              ownerAccountId: "viewer",
              createdAtMs: nowMs - 2 * 86400000,
              completedAtMs: nowMs - 86400000,
              planned: true,
              initialDueMs: nowMs,
              currentDueMs: nowMs,
              aiAssisted: true,
              loggedIntervals: [{ startMs: nowMs - 7200000, endMs: nowMs - 3600000 }]
            }
          ]
        : [];
      const insights = computeInsights(
        { ...consent, viewerAccountId: "viewer" },
        { startMs: nowMs - 30 * 86400000, endMs: nowMs },
        samples
      );
      const coachingPlan = planCoaching(consent, { sampleIds: ["t1"], overdueCount: 0 }, []);
      return {
        ok: true,
        requestId: reqId,
        data: { consentActive: coachConsent, insights, coachingPlan, goals: [] }
      };
    }
    if (name === "insights.consent") {
      coachConsent = Boolean(payload.active);
      return { ok: true, requestId: reqId, data: { active: coachConsent, version: coachConsent ? 1 : 2 } };
    }
    if (name === "studio.deployments" || name === "skills.list") {
      return { ok: true, requestId: reqId, data: [] };
    }
    if (name === "knowledge.list") {
      return { ok: true, requestId: reqId, data: connectedSources };
    }
    if (name === "knowledge.search") {
      return {
        ok: true,
        requestId: reqId,
        data: {
          chunks: [
            {
              chunkId: "doc-bilingual-1@rev-2#1",
              sourceId: "doc-bilingual-1",
              sourceTitle: "PAY-42 QA Sign-Off (Bilingual)",
              sourceType: "jira_comment",
              referenceMode: "Pinned",
              revision: "rev-2",
              locator: { commentId: "c-pub" },
              quote: LONG_BILINGUAL_QUOTE,
              claimType: "fact",
              untrustedData: true,
              executableInstruction: false,
              containsDirectivePattern: false
            }
          ],
          conflicts: [],
          excludedUnauthorizedCount: 0
        }
      };
    }
    if (name === "memory.list") {
      return { ok: true, requestId: reqId, data: { proposals: [], memories: [] } };
    }
    if (name === "overview.get") {
      return {
        ok: true,
        requestId: reqId,
        data: buildOverview(
          { hasResourceAccess: (id) => id !== "HIDDEN-99" },
          moduleKey === "docket-project"
            ? { scopeType: "shared", installationId: "install", projectId: "10" }
            : { scopeType: "personal", installationId: "install", ownerAccountId: "viewer" },
          { density: "Comfortable", widgetOrder: DEFAULT_PERSONAL_WIDGET_ORDER, hiddenWidgetIds: [] },
          {
            myDayTasks: [{ id: "t1", title: LONG_BILINGUAL_QUOTE,route:"/tasks/t1" }],
            approvals:[{approvalId:"apr-1",issueKey:"PAY-142",route:"/approvals/apr-1"}],
            aiTeams: [{ name: "Release Review Team", status: "Active" }],
            waitingOn: [{ issueKey: "PAY-42",requestId:"45/C1#0",route:"/project/22/waiting/45%2FC1%230" }, { issueKey: "HIDDEN-99" }],
            risks: [{ issueKey: "PAY-42", severity: "High" }]
          }
        )
      };
    }
    if (name === "overview.save") {
      return { ok: true, requestId: reqId, data: { density: payload.density ?? "Comfortable" } };
    }
    return studio.invoke(
      name,
      {
        accountId: "viewer",
        cloudId: "site",
        installContext: "ari:cloud:jira::site/site",
        installation: { ari: { installationId: "install" } }
      },
      payload
    );
  });

  let canReadTask = true;
  let delegationVersion=1;
  let delegationStatus="running";
  let mayReadAssignment=true;
  await page.exposeFunction("assignmentCall",({functionKey,payload})=>{
    if(functionKey==="messenger.rooms") return {scopeKey:"scope",rooms:[{
      scopeKey:"scope",id:"team",title:"Release",canSend:true,commands:["/task","/assign","/review"],
      messages:[{id:"msg",command:"/task",text:"/task Check readiness"},
        {id:"unowned",text:"/task Another user's work"}]
    }]};
    if(!mayReadAssignment || payload.action.messageId!=="msg" || payload.roomId!=="team") return {ok:false};
    const event=payload.action.event;
    if(event!=="details"){
      assert.equal(event.type,"assignment-control");
      assert.equal(event.taskId,"original-task");
      assert.equal(event.expectedVersion,delegationVersion++);
      delegationStatus={pause:"paused",resume:"running",stop:"cancelled"}[event.operation];
    }
    return {ok:true,workflow:{taskId:"original-task",reportThreadId:"msg",status:delegationStatus,version:delegationVersion,
      delegation:{members:["qa"],deadline:Date.parse("2026-12-20T12:00:00Z"),recurrence:"once",
        completion:"Return findings",mode:"assist",strategy:"sequential"}}};
  });
  let discover=false;
  const incoming={...REQUESTS[0],evidence:[{relation:"request",sourceId:"C1",revision:"1",
    quote:"배포 검토를 부탁합니다."}]};
  const {ws} = setup({jira:fakeJira(JIRA_ITEMS.slice(0,1),()=>canReadTask),
    requests:{requestsFor:async()=>discover?{items:[incoming],complete:true,verifiedOrigins:[incoming.id]}:[]}});
  ok(await ws.createTask(minaCtx,mutation({title:"Prepare handoff",dueDate:"2026-12-18",estimateMinutes:45})));
  await page.exposeFunction("workspaceCall",async payload=>{
    const request={...payload,requestId:"browser"};
    if(payload.action==="decideCandidate") return ws.decideCandidate(minaCtx,request);
    if(payload.action==="command") return ws.taskCommand(minaCtx,{...request,input:{
      taskId:payload.taskId,command:payload.command
    }});
    if(payload.action==="myTasks") return ws.listMyTasks(minaCtx,request);
    if(payload.action==="list") return ws.listTasks(minaCtx,request);
    if(payload.action==="savePreferences") return ws.savePreferences(minaCtx,request);
    if(payload.action==="applyMyDay") return ws.applyMyDay(minaCtx,request);
    if(payload.action==="saveSmartList") return ws.saveSmartList(minaCtx,request);
    if(payload.action==="deleteSmartList") return ws.deleteSmartList(minaCtx,request);
    if(payload.action==="teams") return {ok:true,data:{items:[{...TEAMS[0],name:"Release"}]}};
    if(payload.action==="setDefaultTeam") return ws.setDefaultTeam(minaCtx,{...request,input:{teamId:payload.teamId}});
    if(payload.action==="quickAdd") return ws.quickAdd(minaCtx,request);
    if(payload.action==="setAccess") return ws.setTaskAccess(minaCtx,request);
    return {ok:true,data:{items:[]}};
  });
  let readApproval=true;
  let approvalDeadline=0, freshReview=false;
  const approvalCalls=[];
  await page.exposeFunction("readInbox",payload=>{
    approvalCalls.push(payload);
    if(!readApproval) return {ok:false,code:"NOT_AVAILABLE"};
    const item={id:"apr-1",status:"pending",action:"post_comment",risk:"medium",reason:"Review release",
      target:{projectId:"10",issueKey:"PAY-142"},expiresAt:Date.now()+600000,requesterId:"Mina",
      executor:{kind:"ai",userId:"Mina",agentId:"Reviewer"},visibility:"private",costEstimate:2,
      revision:2,version:3,createdAt:Date.now()-1000,evidence:[],claimed:false,
      history:[{kind:"revised",at:Date.now()-500,revision:2,actorId:"Mina",note:"Verify QA first"}],
      requirements:[{id:"default",mode:"single",awaiting:["Mina"],approvedBy:[],satisfied:false}],
      diff:[{field:"comment",before:null,after:"<script>untrusted</script>"}]};
    if(payload.action==="get") {
      if(freshReview) return {ok:true,data:{...item,targetChanged:false,canDecide:true,canCancel:true}};
      approvalDeadline ||= Date.now()+1500;
      const status=Date.now()>=approvalDeadline?"expired":"pending";
      return {ok:true,data:{...item,expiresAt:approvalDeadline,status,targetChanged:true}};
    }
    return {ok:true,data:{items:[item],total:1}};
  });
  await page.addInitScript(() => {
    window.__bridge = {
      callBridge: async (name, args) => {
        if(name==="invoke" && ["messenger.rooms","messenger.apply"].includes(args.functionKey))
          return window.assignmentCall(args);
        if (name === "invoke" && args.functionKey === "resolveSurface") return window.lookup(args.payload);
        if (name === "invoke" && args.functionKey === "studio.call") return window.studio(args.payload);
        if (name === "invoke" && args.functionKey === "project.call") {
          const { action } = args.payload;
          if (action === "settings.view") {
            return { ok: true, data: { enabled: false, paused: false, version: 1, mode: "manual", canEdit: true } };
          }
          if (action === "completionCheck") {
            return { ok: true, data: { label: "0/1 fulfilled", jiraStatus: { name: "In Review" }, sections: { waiting: [] } } };
          }
          return { ok: true, data: [] };
        }
        if(name==="invoke" && args.functionKey==="guardian.preferences"){
          const updated=args.payload.action==="area";
          if(updated && (args.payload.installationVersion!==1 || args.payload.expectedVersion!==0 ||
            args.payload.mode!=="observe" || !args.payload.idempotencyKey)) return {ok:false};
          return {ok:true,data:{effective:"off",configured:updated?"observe":"alert",gated:true,adjustable:true,
            version:updated?1:0,installationVersion:1,ceiling:"alert",canManageSite:false}};
        }
        if(name==="invoke" && args.functionKey==="safety.scope"){
          const period={calls:{total:1,guardian:1},tokens:{input:10,output:5,unmeasuredCalls:0},
            durationMs:25,peakConcurrency:1,held:20,unresolved:1,guardian:{estimated:0,reserved:20},cost:{reserved:20,estimated:0,confirmed:0,unmeasuredCalls:1,unconfirmedCalls:1}};
          return {ok:true,data:{paused:args.payload.action==="pause",version:1,siteStopped:false,
            guardian:"off",currency:"USD",monthEnd:null,periods:{day:period,week:period,month:period}}};
        }
        if(name==="invoke" && args.functionKey==="jira.actions"){
          const {action,taskId,projectId,issueTypeId,mapping}=args.payload;
          const draft={actionId:"act-local",draftVersion:1,payloadHash:"hash",payload:{kind:"comment",issueId:"45",body:"Review build"}};
          if(action==="draft" && JSON.stringify(args.payload.payload)===JSON.stringify(draft.payload)) return {ok:true,data:draft};
          if(action==="preview") return {ok:true,data:{draft,before:{comment:null},after:{comment:"Review build"},
            stale:false,permitted:true,canConfirm:true,writesEnabled:true,approvalRequired:false}};
          if(action==="confirm"){
            window.confirmedChange=args.payload;
            return {ok:false,code:"RESULT_UNKNOWN"};
          }
          if(action==="reconcile") return {ok:true,data:{status:"succeeded"}};
          if(action!=="convertPreview" || Object.keys(mapping).join()!=="summary") return {ok:false};
          return {ok:true,data:{taskId,projectId,issueTypeId,taskVersion:1,writesEnabled:false,
            diff:[{name:"Summary",publicValue:"Selected title"}],missingRequired:["assignee"],
            visibility:{message:"Visible to project members."},notIncluded:{notes:1,attachments:2}}};
        }
        if (name === "invoke" && args.functionKey === "workspace.call") {
          if(args.payload.action==="waitingOn.detail"){
            window.lastWaitingQuery=args.payload;
            return {ok:false,code:"NOT_AVAILABLE"};
          }
          return window.workspaceCall(args.payload);
        }
        if (name === "invoke" && args.functionKey === "approval.call") {
          return window.readInbox(args.payload);
        }
        return { ok: false };
      }
    };
  });

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://docket.test" || !/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname)) {
      return route.abort();
    }
    const body = await readFile("ui/dist" + url.pathname);
    const contentType = url.pathname.endsWith(".js")
      ? "text/javascript"
      : url.pathname.endsWith(".css")
        ? "text/css"
        : "text/html";
    return route.fulfill({ body, contentType });
  });

  const open = () => page.goto("https://docket.test/index.html");
  const button = (name) => page.getByRole("button", { name });
  const checkViewports = async (label) => {
    for (const width of [1200, 960, 768, 480, 320]) {
      await page.setViewportSize({ width, height: 850 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${label} overflowed horizontally by ${overflow}px at ${width}px`);
    }
    await page.setViewportSize({ width: 1200, height: 850 });
  };
  const checkLightAndDark = async (label) => {
    // Light theme default check
    await page.evaluate(() => {
      document.documentElement.style.removeProperty("--ds-surface");
      document.documentElement.style.removeProperty("--ds-text");
    });
    const lightText = await page.locator("body").evaluate((el) => getComputedStyle(el).color);
    assert.ok(lightText.startsWith("rgb"), `${label} light theme missing color`);

    // Dark theme ADS token swap check
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--ds-surface", "#191a20");
      document.documentElement.style.setProperty("--ds-text", "#f1f2f4");
    });
    const darkText = await page.locator(".docket").first().evaluate((el) => getComputedStyle(el).color);
    assert.equal(darkText, "rgb(241, 242, 244)", `${label} dark theme token not applied`);
    await page.evaluate(() => {
      document.documentElement.style.removeProperty("--ds-surface");
      document.documentElement.style.removeProperty("--ds-text");
    });
  };

  // 1. Global Page (Personal Workspace + Overview + Studio + Skills + Knowledge + Coach chart table)
  moduleKey = "docket-global";
  await open();
  await page.getByRole("heading", { name: "My Workspace" }).waitFor();
  await checkViewports("jira:globalPage");
  await checkLightAndDark("jira:globalPage");

  await button("Safety Center").click();
  await page.getByText("Guardian · off").waitFor();
  await button("Pause area").click();
  await button("Confirm pause").click();
  await button("Resume area").waitFor();
  await page.getByText("Guardian preferences",{exact:true}).click();
  const mode=page.getByLabel("Area review mode");
  await mode.waitFor();
  assert.equal(await mode.locator("option").count(),3);
  await mode.selectOption("observe");
  await button("Save area mode").click();
  await page.getByText(/Configured: observe/).waitFor();
  await page.getByText(/Applied: off/).waitFor();
  assert.equal(await page.getByText(/20 held within reservations/).count(),3);
  await page.getByText(/Estimated month-end cost · Unavailable/).waitFor();
  await checkViewports("Safety Center");
  await button("Back to workspace").click();
  await page.getByRole("button",{name:"My Tasks",exact:true}).click();
  const tasks=page.locator(".work-view");
  const conversion=tasks.getByText("Convert to Jira",{exact:true});
  await conversion.click();
  await tasks.getByLabel("Project ID",{exact:true}).fill("22");
  await tasks.getByLabel("Issue type ID").fill("101");
  await button("Preview public fields").click();
  await tasks.getByText(/Selected title/).waitFor();
  await tasks.getByText(/Required fields: assignee/).waitFor();
  await tasks.getByLabel("Project ID",{exact:true}).fill("23");
  assert.doesNotMatch(await tasks.innerText(),/Selected title/);
  await conversion.click();
  const planning=page.getByText("Planning preferences",{exact:true});
  await planning.click();
  await page.getByLabel("Include PAY").uncheck();
  await page.getByLabel("Importance for PAY").fill("80");
  await page.getByLabel("Daily capacity (minutes)").fill("120");
  await button("Save planning preferences").click();
  await tasks.getByText("1 of 1").waitFor();
  assert.equal((await tasks.textContent()).includes("PAY-142"),false);
  await planning.click();
  assert.equal(await page.getByLabel("Importance for PAY").inputValue(),"80");
  assert.equal(await page.getByLabel("Daily capacity (minutes)").inputValue(),"120");
  await page.getByLabel("Include PAY").check();
  await button("Save planning preferences").click();
  await tasks.getByText("2 of 2").waitFor();
  await tasks.getByText("Edit task order").click();
  const original=await tasks.locator("article").first().textContent();
  await tasks.getByRole("button",{name:/Move down/}).first().click();
  await tasks.getByRole("button",{name:"Save order"}).click();
  await tasks.getByText("Manual order",{exact:true}).waitFor();
  assert.notEqual(await tasks.locator("article").first().textContent(),original);
  await button("Refresh tasks").click();
  await tasks.getByText("Manual order",{exact:true}).waitFor();
  assert.notEqual(await tasks.locator("article").first().textContent(),original);
  await tasks.getByRole("button",{name:"Use recommended order"}).click();
  await tasks.getByText("Recommended order",{exact:true}).waitFor();
  assert.equal(await tasks.locator("article").first().textContent(),original);
  for(const view of ["List","Board","Calendar","Timeline"]){
    const choice=tasks.getByRole("button",{name:view,exact:true});
    if(view!=="List") await choice.click();
    await tasks.locator('button[aria-pressed="true"]').filter({hasText:view}).waitFor();
    await tasks.getByText("2 of 2").waitFor();
    await tasks.locator("article").filter({hasText:"PAY-142"}).waitFor();
    await tasks.getByRole("button",{name:"Mark done"}).waitFor();
    await checkViewports("My Tasks "+view);
  }
  await tasks.getByText("Plan My Day").click();
  await checkViewports("My Day");
  await tasks.getByRole("checkbox",{name:/PAY-142/}).uncheck();
  await tasks.getByRole("button",{name:"Save My Day (1)"}).click();
  await tasks.locator("article").getByText("My Day",{exact:true}).waitFor();
  await page.getByText("Create Smart List",{exact:true}).click();
  await checkViewports("Smart List");
  await page.getByLabel("List name").fill("Assigned today");
  await page.getByLabel("Work source").selectOption("jira");
  await page.getByLabel("Due window").selectOption("today");
  await page.getByRole("button",{name:"Save Smart List"}).click();
  await page.getByLabel("Saved list").selectOption({label:"Assigned today"});
  await tasks.getByText("1 of 1").waitFor();
  assert.equal((await tasks.textContent()).includes("Prepare handoff"),false);
  assert.equal(await tasks.getByText("Plan My Day").count(),0);
  await page.getByText("Edit Smart List",{exact:true}).click();
  assert.equal(await page.getByLabel("Due window").inputValue(),"today");
  await page.getByLabel("List name").fill("Personal today");
  await page.getByLabel("Work source").selectOption("personal");
  await page.getByRole("button",{name:"Update Smart List"}).click();
  await tasks.locator("article").filter({hasText:"Prepare handoff"}).waitFor();
  assert.equal(await page.getByLabel("Saved list").locator("option:checked").textContent(),"Personal today");
  await page.getByRole("button",{name:"Delete Smart List"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Delete list"}).click();
  await tasks.getByText("2 of 2").waitFor();
  await ws.ai.proposeCandidates(scopeOf(minaCtx),["Merge review","Ignore review","Accept review"].map(title=>({
    id:title,title,evidence:[{issueId:"10142",quote:JIRA_ITEMS[0].summary}]
  })));
  await button("Refresh tasks").click();
  const suggestions=page.getByRole("region",{name:"Suggested tasks"});
  await suggestions.getByLabel("Merge review into").selectOption({label:"Prepare handoff"});
  await tasks.getByText("2 of 2").waitFor();
  await suggestions.getByRole("button",{name:"Merge",exact:true}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Link evidence"}).click();
  await suggestions.getByRole("strong").filter({hasText:"Ignore review"}).waitFor();
  await suggestions.getByRole("button",{name:"Ignore",exact:true}).first().click();
  await page.getByRole("dialog").getByRole("button",{name:"Ignore suggestion"}).click();
  await suggestions.getByRole("strong").filter({hasText:"Accept review"}).waitFor();
  assert.equal(await suggestions.getByRole("button",{name:"Accept",exact:true}).count(),1);
  canReadTask=false;
  await button("Refresh tasks").click();
  await tasks.getByText("1 of 1").waitFor();
  assert.equal((await tasks.textContent()).includes("PAY-142"),false);
  assert.equal(await page.getByLabel("Include PAY").count(),0);
  assert.equal(await tasks.getByRole("button",{name:"Timeline"}).getAttribute("aria-pressed"),"true");
  await page.getByText("Default AI access for new tasks").click();
  await button("Use Release by default").click();
  await page.getByRole("dialog").getByRole("button",{name:"Set default team"}).click();
  await page.getByText("New tasks · Release").waitFor();
  await tasks.getByText("AI access off").waitFor();
  await page.getByLabel("New task",{exact:true}).fill("Prepare notes");
  await button("Quick add").click();
  const notes=tasks.locator("article").filter({hasText:"Prepare notes"});
  await notes.getByText("Default team · Release").waitFor();
  await notes.getByText("Edit task and access").click();
  await notes.getByLabel("agent-qa",{exact:false}).check();
  await notes.getByRole("button",{name:"Review agent access"}).click();
  const confirm=page.getByRole("dialog");
  assert.match(await confirm.textContent(),/agent-qa/);
  await confirm.getByRole("button",{name:"Share with selected agents"}).click();
  await notes.getByText("Selected agents · agent-qa").waitFor();
  await notes.getByRole("button",{name:"Revoke AI access"}).click();
  await notes.getByText("AI access off").waitFor();
  await page.getByText("Default AI access for new tasks").click();
  await button("Remove default team").click();
  await page.getByText("New tasks · AI access off").waitFor();
  assert.equal(await suggestions.count(),0);
  canReadTask=true;
  await button("Refresh tasks").click();
  await suggestions.getByRole("button",{name:"Accept",exact:true}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Create task"}).click();
  await tasks.getByText("4 of 4").waitFor();
  assert.equal(await suggestions.count(),0);
  await notes.getByText("Checklist · 0 of 0").click();
  await notes.getByLabel("New checklist item").fill("Check delivery");
  await notes.getByRole("button",{name:"Add item"}).click();
  await notes.getByText("Checklist · 0 of 1").click();
  await notes.getByLabel("Check delivery").check();
  await notes.getByText("Checklist · 1 of 1").click();
  await notes.getByRole("button",{name:"Remove item"}).click();
  await confirm.getByRole("button",{name:"Remove item"}).click();
  await notes.getByText("Checklist · 0 of 0").waitFor();
  await notes.getByText("Time log · 0").click();
  await notes.getByLabel("Start time").fill("2026-12-17T14:00");
  await notes.getByLabel("Duration (minutes)").fill("45");
  await checkViewports("Manual time entry");
  await notes.getByRole("button",{name:"Log time"}).click();
  await notes.getByText("45 min tracked").waitFor();
  await notes.getByText("Time log · 1").click();
  await notes.getByText("Manual · 45 min",{exact:true}).waitFor();
  await notes.getByRole("button",{name:"Remove entry"}).click();
  await confirm.getByRole("button",{name:"Remove entry"}).click();
  await notes.getByText("0 min tracked").waitFor();
  await page.getByLabel("New task",{exact:true}).fill("Daily follow-up daily");
  await button("Quick add").click();
  await tasks.getByText("5 of 5").waitFor();
  await tasks.getByRole("button",{name:"Calendar",exact:true}).click();
  const series=tasks.locator("article").filter({hasText:"Daily follow-up"});
  await series.first().getByRole("button",{name:"Complete occurrence"}).click();
  await series.first().getByText("Occurrence history · 1").click();
  assert.equal(await series.count(),6);
  await series.first().getByRole("button",{name:"Reopen occurrence"}).click();
  await series.first().getByText("Occurrence history · 0").waitFor();
  assert.equal(await series.count(),7);
  await series.first().getByRole("button",{name:"Skip occurrence"}).click();
  await series.first().getByText("Occurrence history · 1").click();
  await series.first().getByText("2026-12-18 · skipped").waitFor();
  assert.equal(await series.count(),6);
  await tasks.getByRole("button",{name:"Timeline",exact:true}).click();
  await tasks.getByRole("button",{name:"Timeline",pressed:true}).waitFor();
  await series.getByText("Edit task and access").click();
  await series.getByRole("button",{name:"Delete task"}).click();
  assert.match(await confirm.textContent(),/Daily follow-up/);
  await confirm.getByRole("button",{name:"Cancel"}).click();
  await series.getByRole("button",{name:"Delete task"}).click();
  await confirm.getByRole("button",{name:"Confirm deletion"}).click();
  await tasks.getByText("4 of 4").waitFor();
  assert.equal(await series.count(),0);
  discover=true;
  await button("Refresh tasks").click();
  await suggestions.getByText("PAY-142 · 배포 검토를 부탁합니다.",{exact:true}).first().waitFor();
  await tasks.getByText("4 of 4").waitFor();
  await suggestions.getByRole("button",{name:"Accept",exact:true}).click();
  assert.match(await confirm.textContent(),/PAY-142 · 배포 검토를 부탁합니다/);
  await confirm.getByRole("button",{name:"Create task"}).click();
  await tasks.getByText("5 of 5").waitFor();
  assert.equal(await suggestions.count(),0);
  assert.equal((await tasks.textContent()).includes("배포 검토를 부탁합니다."),false);
  const panel=page.getByRole("region",{name:"Messenger assignments"});
  await panel.getByRole("button",{name:"Check assignments"}).click();
  const selectTask=panel.getByRole("button",{name:/Check readiness/});
  await selectTask.click();
  assert.equal(await panel.getByText(/Another user's work/).count(),0);
  await panel.getByText("Task original-task · running").waitFor();
  await panel.getByText(/Report to thread msg/).waitFor();
  await panel.getByRole("button",{name:"Pause assignment"}).click();
  await panel.getByText("Task original-task · paused").waitFor();
  await panel.getByRole("button",{name:"Resume assignment"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Resume work"}).click();
  await panel.getByText("Task original-task · running").waitFor();
  await checkViewports("Messenger assignments");
  await panel.getByRole("button",{name:"Cancel assignment"}).click();
  await page.getByRole("dialog").getByRole("button",{name:"Cancel work"}).click();
  await panel.getByText("Task original-task · cancelled").waitFor();
  mayReadAssignment=false;
  await selectTask.click();
  await panel.getByText(/Assignment unavailable/).waitFor();
  assert.doesNotMatch(await panel.textContent(),/original-task|Check readiness/);
  await button("Back to workspace").click();
  await page.getByRole("heading", { name: "My Workspace" }).waitFor();

  await button("Approval Inbox").click();
  await page.getByText("Prepare a Jira change",{exact:true}).click({timeout:2000});
  await page.getByLabel("Jira issue ID",{exact:true}).fill("45");
  await page.getByLabel("Comment text",{exact:true}).fill("Review build");
  await button("Preview change").click();
  await button("Review posting").click();
  assert.equal(await page.evaluate(()=>window.confirmedChange),undefined);
  await page.getByRole("dialog").getByRole("button",{name:"Confirm Jira change"}).click();
  await button("Check posting result").click();
  await page.getByText("Jira change verified.",{exact:true}).waitFor();
  const sent=await page.evaluate(()=>window.confirmedChange);
  assert.equal(sent.confirmed,true);
  assert.equal(sent.payloadHash,"hash");
  assert.equal(sent.draftVersion,1);
  await page.getByLabel("Show requests").selectOption("awaiting_me");
  await button("Review changes").click();
  await page.getByText(/Jira target has changed/).waitFor();
  assert.deepEqual(approvalCalls.at(-1),{action:"get",requestId:"apr-1"});
  assert.ok(approvalCalls.some(c=>c.filter==="awaiting_me"));
  assert.doesNotMatch(await page.locator("body").innerText(),/Waiting on Mina/);
  await page.getByText("Verify QA first").waitFor();
  await page.getByText("<script>untrusted</script>",{exact:true}).waitFor();
  await checkViewports("Approval details");
  await page.getByText("expired",{exact:true}).waitFor();
  assert.equal(await button("Reject").count(),0);
  freshReview=true;
  await button("Refresh approvals").click();
  await button("Reject").click();
  assert.equal(approvalCalls.at(-1).action,"get");
  await button("Confirm rejection").click();
  await page.getByText("Review release").waitFor();
  const decision=approvalCalls.find(c=>c.action==="decide");
  assert.deepEqual(decision,{action:"decide",decision:"reject",requestId:"apr-1",expectedVersion:3,
    confirmed:true,idempotencyKey:decision.idempotencyKey});
  readApproval=false;
  await button("Refresh approvals").click();
  await page.getByRole("alert").waitFor();
  assert.doesNotMatch(await page.locator("body").textContent(),/Verify QA first|untrusted|Review release/);
  await button("Back to workspace").click();

  // Density Compact/Comfortable + Keyboard dialog Escape focus restoration
  const mainShell = page.getByRole("main");
  assert.equal(await mainShell.getAttribute("data-density"), "comfortable");
  await button("Compact view").click();
  assert.equal(await mainShell.getAttribute("data-density"), "compact");
  await button("Compact view").click();
  assert.equal(await mainShell.getAttribute("data-density"), "comfortable");

  const detailsBtn = button("About this view");
  await detailsBtn.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await detailsBtn.evaluate((el) => document.activeElement === el), true, "Dialog Escape did not restore focus");

  // Overview: long bilingual text + inaccessible HIDDEN-99 excluded
  await button("Overview").click();
  await page.getByRole("heading", { name: "My Workspace Overview" }).waitFor();
  await checkViewports("globalPage/Overview");
  const overviewText = await page.locator("body").innerText();
  assert.ok(overviewText.includes("결제 배포(PAY-42)"), "Long Korean quote missing in Overview");
  assert.doesNotMatch(overviewText, /HIDDEN-99/, "Inaccessible issue leaked in Overview");
  await button("Open waiting request").click();
  await page.getByRole("alert").waitFor();
  const waitingQuery=await page.evaluate(()=>window.lastWaitingQuery);
  assert.equal(waitingQuery.requestId,"45/C1#0");
  assert.equal(waitingQuery.detailProjectId,"22");
  assert.doesNotMatch(await page.locator("body").innerText(),/PAY-42/);
  await button("Back to overview").click();
  await button("Open approval").click();
  await page.getByRole("alert").waitFor();
  assert.deepEqual(approvalCalls.at(-1),{action:"get",requestId:"apr-1"});
  assert.doesNotMatch(await page.locator("body").innerText(),/Review release|PAY-142/);
  await button("Back to workspace").click();
  await button("Overview").click();
  await button("Open task").click();
  await page.getByRole("alert").waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(),/PAY-42/);
  await button("Back to workspace").click();

  // Knowledge: search long bilingual quote verbatim across all viewports
  await button("Knowledge").click();
  await page.locator("#km-search").fill("QA");
  await button("Search").click();
  await page.getByText(/결제 배포\(PAY-42\)/).waitFor();
  await checkViewports("globalPage/Knowledge (bilingual quote)");
  await button("Back to workspace").click();

  // Studio & Skills empty states
  await button("Studio").click();
  await page.getByText("No teams deployed").waitFor();
  await checkViewports("globalPage/Studio (empty deployments)");
  await button("Back to workspace").click();

  await button("Skills").click();
  await page.getByText("No custom skills saved").waitFor();
  await checkViewports("globalPage/Skills (empty saved skills)");
  await button("Back to workspace").click();

  // Coach: Opt-in -> accessible chart table (<table class="coach-table"> with th scope="col"/"row") -> Error state on denial
  await button("Coach").click();
  await button("Opt in to Work Insights").click();
  const coachTable = page.locator("table.coach-table");
  await coachTable.waitFor();
  assert.ok((await coachTable.locator('thead th[scope="col"]').count()) >= 2, "Accessible table missing col headers");
  assert.ok((await coachTable.locator('tbody th[scope="row"]').count()) >= 1, "Accessible table missing row headers");
  await checkViewports("globalPage/Coach (accessible table)");
  await button("Back to workspace").click();

  coachAllowed = false;
  await button("Coach").click();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.locator("table.coach-table").count(), 0, "Denied Coach leaked previous chart table");
  await button("Back to workspace").click();

  // 2. Project Page (Shared AI Team + Overview)
  moduleKey = "docket-project";
  await open();
  await page.getByRole("heading", { name: "Project AI Team" }).waitFor();
  await checkViewports("jira:projectPage");
  await checkLightAndDark("jira:projectPage");

  // 3. Project Settings Page (Admin vs denied AccessError)
  moduleKey = "docket-settings";
  admin = false;
  await open();
  await page.getByRole("alert").waitFor();
  admin = true;
  await button("Try again").click();
  await page.getByRole("heading", { name: "Agent Settings" }).waitFor();
  await checkViewports("jira:projectSettingsPage");
  await checkLightAndDark("jira:projectSettingsPage");

  // 4. Issue Panel (including 320px narrow width)
  moduleKey = "docket-issue";
  await open();
  await page.getByRole("heading", { name: "Completion Check" }).waitFor();
  await checkViewports("jira:issuePanel");
  await checkLightAndDark("jira:issuePanel");

  assert.deepEqual(pageErrors, []);
  const evidence = {
    environment: "local_browser_harness_fake_bridge",
    liveJiraSiteVerified: false,
    t09Status: "excluded_codegeist_2026",
    t09FabricatedParticipants: 0,
    entryPointsVerified: ["jira:globalPage", "jira:projectPage", "jira:projectSettingsPage", "jira:issuePanel"],
    viewportsVerified: [1200, 960, 768, 480, 320],
    themesVerified: ["light", "dark"],
    densitiesVerified: ["comfortable", "compact"],
    checksPassed: [
      "approval_filters_detail_target_change_and_revocation",
      "personal_checklist_manual_time_and_occurrence_history",
      "my_tasks_project_inclusion_importance_and_capacity",
      "verified_request_follow_up_preview_and_accept",
      "my_tasks_candidate_merge_ignore_accept_and_revocation",
      "my_tasks_four_views_my_day_smart_list_revocation",
      "manual_order_and_smart_list_update_delete",
      "personal_task_default_team_agent_selection_and_revocation",
      "my_tasks_delegation_control_and_revocation",
      "keyboard_dialog_escape_focus_restore",
      "long_bilingual_korean_english_quote_no_overflow",
      "empty_states_studio_skills",
      "error_states_access_denied_clears_stale_ui",
      "accessible_chart_table_col_row_headers"
    ]
  };
  console.log(JSON.stringify(evidence));
} finally {
  await browser.close();
}
