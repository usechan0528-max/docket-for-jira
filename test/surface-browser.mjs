import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { resolveSurface } from "../dist/surface.js";

import { buildOverview, DEFAULT_PERSONAL_WIDGET_ORDER } from "../dist/domain/overview/index.js";
import { StudioResolverService } from "../dist/forge/studio-resolvers.js";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const project = { id: "10", key: "PAY" };
  const issue = { id: "15", key: "PAY-42" };
  let admin = true;
  let moduleKey = "docket-project";
  await page.exposeFunction("lookup", payload => resolveSurface({
    moduleKey, accountId: "viewer", cloudId: "site", installContext: "ari:cloud:jira::site/site",
    extension: { project, issue }
  }, payload, {
    project: async () => ({ ...project, canManage: admin }),
    issue: async () => ({ ...issue, projectId: project.id })
  }));
  let release = {team:{teamId:null,name:"Release Review Team",reportFormat:"brief",version:null},messages:[]};
  await page.exposeFunction("release", payload => {
    if (payload.action==="save") {
      assert.equal(payload.name,"Release Review Team");
      assert.equal(payload.expectedVersion,null);
      release.team={...release.team,teamId:"private-team",version:1};
    }
    if (payload.action==="send") {
      assert.equal(payload.teamId,"private-team");
      release.messages.push({id:"msg",text:payload.text,sender:"user"});
    }
    return {body:{ok:true,data:release}};
  });
  let projectPreferenceWrites = 0;
  let coachAllowed = true;
  const studio = new StudioResolverService();
  await page.exposeFunction("studio", ({name,payload}) => {
    if (name==="insights.get" && !coachAllowed) return {ok:false,requestId:payload.requestId};
    if (name==="insights.get") return {ok:true,requestId:payload.requestId,data:{
      consentActive:false,insights:{status:"consent_required",metrics:null,consentVersion:0},goals:[],coachingPlan:null
    }};
    if (["studio.deployments","knowledge.list","skills.list"].includes(name))
      return {ok:true,requestId:payload.requestId,data:[]};
    if (moduleKey==="docket-project" && name==="overview.save") {
      projectPreferenceWrites++;
      return {ok:false,requestId:payload.requestId};
    }
    if (name==="overview.get") return {ok:true,requestId:payload.requestId,data:buildOverview(
      {hasResourceAccess:id=>id!=="HIDDEN-9"},
      moduleKey==="docket-project" ? {scopeType:"shared",installationId:"install",projectId:"22"} :
        {scopeType:"personal",installationId:"install",ownerAccountId:"viewer"},
      {density:"Comfortable",widgetOrder:DEFAULT_PERSONAL_WIDGET_ORDER,hiddenWidgetIds:[]},
      {myDayTasks:[{id:"t1",title:"Check release plan"},{id:"t2",title:"Prepare QA handoff"}],
       aiTeams:[{name:"Release Review Team",status:"Active"}],
       waitingOn:[{issueKey:"PAY-42"},{issueKey:"HIDDEN-9"}],
       risks:[{issueKey:"PAY-42",severity:"High"}]}
    )};
    if (name==="memory.list") return {ok:true,requestId:payload.requestId,data:{proposals:[],memories:[]}};
    return studio.invoke(name,{
    accountId:"viewer",cloudId:"site",installContext:"ari:cloud:jira::site/site",
    installation:{ari:{installationId:"install"}}
  },payload);
  });
  let rooms = null;
  let verifyRoom;
  const messages = [];
  await page.exposeFunction("chat", (operation, payload) => {
    if (operation === "messenger.rooms") return verifyRoom ? verifyRoom.promise.then(()=>rooms) : rooms;
    if (operation === "messenger.apply") {
      messages.push(payload);
      if (!rooms) return { ok: false };
      if (payload.action.type==="workflow") return {ok:true,workflow:{taskId:"T1",status:"paused",pending:[],proposals:[{conclusion:"Review the build",uncertainty:"No QA evidence",nextAction:"Ask QA"}]}};
      if (payload.action.message.text==="/skill") return {ok:true,intent:"/skill",page:"Skills"};
      rooms.rooms[0].messages.push({
        command:payload.action.message.text.startsWith("/task")?"/task":undefined, id: payload.requestId, text: payload.action.message.text, level: "Progress",
        ai: false, author: "Sender"
      });
      return { ok: true };
    }
    throw new Error("Unknown operation");
  });
  await page.addInitScript(() => {
    window.__bridge = {
      callBridge: async (name, args) => {
        if (name === "invoke" && args.functionKey.startsWith("messenger.")) {
          return window.chat(args.functionKey, args.payload);
        }
        if (name==="invoke" && args.functionKey==="project.call") {
          const {action}=args.payload;
          if(action==="settings.view") return {ok:true,data:{enabled:true,paused:false,version:1,mode:"manual",canEdit:true,policyVersion:window.ruleVersion??1}};
          if(action==="policy.history") return {ok:true,data:[{number:1,draft:{text:"Keep existing instructions",rules:{requireLinkFor:["Security"]}}},
            ...(window.ruleVersion===2?[{number:2,draft:window.lastDraft}]:[])]};
          if(action==="policy.restore")return {ok:true,data:{draft:{text:"Keep existing instructions",rules:{requireLinkFor:["Security"]}}}};
          if(action==="policy.preview"){
            window.lastDraft=args.payload.draft;
            return {ok:true,data:{previewToken:"token",issues:[{issueId:"31",changes:[{requestId:"31/C1#1",from:"fulfilled",to:"waiting"}]}]}};
          }
          if(action==="policy.publish"){
            if(args.payload.previewToken!=="token" || args.payload.baseVersion!==1)return {ok:false};
            window.ruleVersion=2;
            return {ok:true,data:{version:2}};
          }
          if(action==="activity")return {ok:true,data:{items:[{change:"approval_withdrawn",requestId:"31/C1#2",from:"fulfilled",
            to:"needs_review",policyVersion:"policy-2",resultVersion:2,at:"2026-12-19T05:00:00Z"}]}};
          if(action==="followUp.preview")return {ok:true,data:{text:"Please review PAY-42.",resultVersion:2,posting:{actionId:"act-test",payloadHash:"payload"}}};
          if(action==="followUp.post"){window.posts=(window.posts??0)+1;return {ok:false,code:"TIMEOUT"};}
          if(action==="followUp.status")return {ok:true,data:{status:"succeeded"}};
          if(action==="followUp.copy")return window.freshCopy?{ok:true,data:{text:"Please review PAY-42.",resultVersion:2}}:{ok:false,code:"STALE_DRAFT"};
          if(action==="needsReview") return {ok:true,data:{requests:[{id:"Q2",issueKey:"PAY-43",kind:"approval",deliverable:"Release",
            due:{kind:"explicit",date:"2026-12-17"},bucket:args.payload.timeZone?"today":"overdue",assumedUtc:!args.payload.timeZone,
            responderIds:["QA"],state:"needs_review",reasons:["conditional"],replyLinked:true}],reports:[]}};
          if(action==="waitingOn") return {ok:true,data:[{requests:[{id:"Q1",kind:"approval",deliverable:"Review package",due:{kind:"explicit",date:"2026-12-17"},bucket:"overdue",assumedUtc:true,responderIds:["QA"],state:"waiting",reasons:["promised"],replyLinked:true}]}]};
          if(action==="analysis.analyzeNow") return {ok:false,code:"DISABLED"};
          if(action==="completionCheck") return {ok:true,data:{label:"0/1 fulfilled",jiraStatus:{name:"Done"},sections:{waiting:[]}}};
          return {ok:false};
        }
        if(name==="invoke" && args.functionKey==="release.review") {
          if(window.revoked) return {ok:false,code:"NOT_AVAILABLE"};
          if(args.payload.action==="report.open") return {ok:true,data:{reportId:"r",issueKey:"PAY-42",
            issueLink:"/browse/PAY-42",readiness:"blocked",reasons:[],summary:"Private evidence",qa:null,
            unresolved:[],createdAt:"2026-12-19",freshness:{status:"current",label:null}}};
          return {ok:true,data:{phase:"waiting",task:{taskId:"task-1",state:"working",issueKey:"PAY-42",reportId:"r"}}};
        }
        if(name==="invoke" && args.functionKey==="workspace.call")
          return {ok:true,data:{items:args.payload.action==="teams"?[]:[{id:"t1",title:"Check release plan",version:1,status:"open",dueDate:null,access:{mode:"none",teamIds:[]},trackedMinutes:0,checklist:[],timeEntries:[],timer:null}]}};
        if(name==="invoke" && args.functionKey==="approval.call") return {ok:true,data:{items:[],total:0}};
        if (name === "invoke" && args.functionKey === "studio.call") return window.studio(args.payload);
        if (name === "invoke" && args.functionKey === "release.room") return window.release(args.payload);
        if (name === "invoke" && args.functionKey === "resolveSurface") return window.lookup(args.payload);
      }
    };
  });
  // Serve the production build entirely in memory, without a Forge session.
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://docket.test" || !/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname))
      return route.abort();
    const body = await readFile("ui/dist" + url.pathname);
    const contentType = url.pathname.endsWith(".js") ? "text/javascript" :
      url.pathname.endsWith(".css") ? "text/css" : "text/html";
    return route.fulfill({ body, contentType });
  });
  const open = () => page.goto("https://docket.test/index.html");
  const button = name => page.getByRole("button", { name });
  const heading = name => page.getByRole("heading", { name }).waitFor();
  const fits = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth));
  const responsive = async name => {
    for (const width of [1280, 1200, 960, 768, 480, 320]) {
      await page.setViewportSize({width,height:800});
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 0, `${name} overflows at ${width}px by ${overflow}px`);
    }
    await page.setViewportSize({width:1280,height:800});
  };
  await open();
  await heading("Project AI Team");
  await responsive("project");
  await button("Overview").click();
  await heading("Project AI Team Overview");
  await button("Compact view").click();
  await page.locator(".overview-layout, [role=alert]").first().waitFor();
  assert.equal(projectPreferenceWrites,0);
  await button("Comfortable view").waitFor();
  await responsive("project overview");
  await button("Back to project").click();
  await button("Waiting On").click();
  await page.getByText("Review package",{exact:true}).waitFor();
  assert.equal(await page.getByText("Overdue · 2026-12-17 (UTC)",{exact:true}).count(),1);
  assert.equal(await page.getByText("Reason · promised",{exact:true}).count(),1);
  await button("Preview follow-up").click();
  await page.getByRole("blockquote").filter({hasText:"Please review PAY-42."}).waitFor();
  await button("Review posting").click();
  await button("Post comment").click();
  await page.getByText("Follow-up posted to Jira.").waitFor({timeout:5000});
  assert.equal(await page.evaluate(()=>window.posts),1);
  await button("Preview follow-up").click();
  await button("Copy draft").click();
  await page.getByText(/Draft unavailable/).waitFor();
  assert.equal(await page.getByText("Please review PAY-42.").count(),0);
  await page.evaluate(()=>{
    window.freshCopy=true;
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async()=>{throw Error("Denied");}}});
  });
  await button("Preview follow-up").click();
  await button("Copy draft").click();
  const manual=page.getByRole("textbox",{name:"Verified draft"});
  await manual.waitFor({timeout:2000});
  assert.equal(await manual.inputValue(),"Please review PAY-42.");
  assert.equal(await page.evaluate(()=>window.posts),1);
  await button("Dismiss draft").click();
  assert.equal(await manual.count(),0);
  await button("Needs my reply").click();
  await page.getByText("Review package",{exact:true}).waitFor();
  assert.equal(await page.getByText("Overdue · 2026-12-17 (UTC)",{exact:true}).count(),1);
  assert.equal(await page.getByText("Reason · promised",{exact:true}).count(),1);
  assert.equal(await button("Preview follow-up").count(),0);
  await responsive("waiting");
  await button("Back to project").click();
  await button("Risks").click();
  await page.getByText(/PAY-43 .* Release/).waitFor();
  const zone = page.getByRole("combobox",{name:"Deadline time zone"});
  await zone.selectOption("utc");
  await page.getByText(/Overdue .*2026-12-17 .*UTC/).waitFor();
  await zone.selectOption("Asia/Seoul");
  await page.getByText(/Due today .*2026-12-17/).waitFor();
  await page.getByText(/Reason .* conditional/).waitFor();
  await responsive("risks");
  await button("Back to project").click();
  await button("Agent Activity").click();
  await page.getByText(/fulfilled → needs review/).waitFor();
  await page.getByText(/policy-2/).waitFor();
  await page.getByText(/Result v2/).waitFor();
  const activityResult = page.locator('[data-page="Agent Activity"] .docket-reveal');
  await page.emulateMedia({reducedMotion:"no-preference"});
  assert.equal(await activityResult.evaluate(el=>getComputedStyle(el).animationDuration),"0.18s");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await activityResult.evaluate(el=>getComputedStyle(el).animationName),"none");
  await page.emulateMedia({reducedMotion:"no-preference"});
  await button("Back to project").click();
  await button("Private release team").click();
  await button("Create team").click();
  await page.getByLabel("Release issue key").fill("PAY-42");
  await responsive("release");
  await button("Start review").click();
  await page.getByText(/Waiting for model access/).waitFor();
  await page.getByLabel("Private team message").fill("Review this release");
  await button("Send message").click();
  await page.getByText("Review this release",{exact:true}).first().waitFor();
  await button("Open report").click();
  await page.getByText(/Private evidence/).waitFor();
  await page.evaluate(()=>{window.revoked=true;});
  await button("Open report").click();
  await page.getByRole("alert").first().waitFor();
  assert.doesNotMatch(await page.locator("body").textContent(),/Private evidence|Review this release|Open report/);
  await button("Reload private team").waitFor();
  await button("Back to project").click();
  await button("Open Messenger").click();
  await page.getByText("No conversations available").waitFor();
  await button("Back to project").click();
  await heading("Project AI Team");
  const shell = page.getByRole("main");
  assert.equal(await shell.getAttribute("data-density"), "comfortable");
  await button("Compact view").click();
  assert.equal(await shell.getAttribute("data-density"), "compact");
  await page.evaluate(() => {
    const style = document.documentElement.style;
    style.setProperty("--ds-surface", "#191a20");
    style.setProperty("--ds-text", "#f1f2f4");
  });
  assert.equal(await shell.evaluate(node => getComputedStyle(node).color), "rgb(241, 242, 244)");
  const details = button("About this view");
  await details.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.ok(await details.evaluate(node => document.activeElement === node));
  await button("Agent Settings").click();
  await heading("Agent Settings");
  await button("Review rules").click();
  await page.getByLabel("Require a report link for QA results").check();
  assert.equal(await button("Apply rule").count(),0);
  await button("Preview changes").click();
  await page.getByText(/fulfilled → waiting/).waitFor();
  await responsive("rule preview");
  assert.deepEqual(await page.evaluate(()=>window.lastDraft),{text:"Keep existing instructions",rules:{requireLinkFor:["Security","QA"]}});
  await button("Apply rule").click();
  await page.getByText(/Project rules · v2/).waitFor();
  await button("Review rules").click();
  await button("Preview restore").click();
  await page.getByText(/fulfilled → waiting/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.lastDraft.rules.requireLinkFor),["Security"]);
  assert.equal(await page.evaluate(()=>window.ruleVersion),2);
  admin = false;
  await button("Back to project").click();
  await heading("Project AI Team");
  assert.equal(await button("Agent Settings").count(), 0);
  await page.setViewportSize({ width: 320, height: 480 });
  await fits();
  await page.getByLabel("Issue key").fill("pay-42");
  await button("Open issue check").click();
  await heading("Completion Check");
  await page.getByText("0/1 fulfilled",{exact:true}).waitFor();
  await page.getByText("Docket assessment",{exact:true}).waitFor();
  const contrast = await page.locator(".check-summary strong").first().evaluate(node => {
    const luminance = rgb => rgb.match(/[0-9.]+/g).slice(0,3).reduce((sum,n,i)=>{
      const c=Number(n)/255;
      return sum + [0.2126,0.7152,0.0722][i]*(c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4);
    },0);
    const a=luminance(getComputedStyle(node).color);
    const b=luminance(getComputedStyle(node.closest(".check-summary")).backgroundColor);
    return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
  });
  assert.ok(contrast >= 4.5, `Issue summary contrast: ${contrast}`);
  const fallback = await page.getByRole("region").innerText();
  await fits();
  // A revalidated context cannot inherit an open issue from the previous context.
  moduleKey = "docket-global";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await heading("My Workspace");
  assert.equal(await page.getByText("PAY-42").count(), 0);
  moduleKey = "docket-issue";
  await open();
  await heading("Completion Check");
  await page.getByText("0/1 fulfilled",{exact:true}).waitFor();
  assert.equal(await page.getByRole("region").innerText(), fallback);
  await button("Analyze now").click();
  await page.getByText("Project analysis is off.",{exact:true}).waitFor({timeout:3000});
  moduleKey = "docket-settings";
  await open();
  await page.getByRole("alert").waitFor();
  admin = true;
  await button("Try again").click();
  await heading("Agent Settings");
  moduleKey = "docket-global";
  await open();
  await heading("My Workspace");
  await responsive("workspace");
  await button("Overview").click();
  await heading("My Workspace Overview");
  await responsive("overview");
  await page.getByText("2 today · 1 waiting").waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /HIDDEN-9/);
  assert.equal(await page.getByText(/myDayCount/).count(),0);
  assert.equal(await button("Move up").count(),0);
  await button("Customize").click();
  await button("Move up").first().waitFor();
  await button("Done customizing").click();
  await page.getByRole("button",{name:"My Tasks",exact:true}).click();
  await heading("My Tasks");
  await button("Back to workspace").click();
  await button("Coach").click();
  await button("Opt in to Work Insights").waitFor();
  await responsive("coach");
  await button("Back to workspace").click();
  coachAllowed = false;
  await button("Coach").click();
  await page.getByRole("alert").waitFor();
  assert.equal(await button("Opt in to Work Insights").count(),0);
  await button("Back to workspace").click();
  await button("Approval Inbox").click();
  await heading("Approval Inbox");
  await responsive("approvals");
  await button("Back to workspace").click();
  await button("My Tasks").click();
  await page.getByText("Check release plan",{exact:true}).first().waitFor();
  await responsive("tasks");
  await page.getByLabel("Filter tasks").selectOption("done");
  await page.getByText("No tasks match this filter.").waitFor();
  await page.getByLabel("Filter tasks").selectOption("all");
  await button("Back to workspace").click();
  await button("Studio").click();
  const search = page.getByRole("searchbox");
  await search.fill("zzz-no-template");
  await page.getByText("No matching templates.").waitFor();
  await search.clear();
  await responsive("studio");
  await page.setViewportSize({width:1200,height:800});
  const columns = () => page.locator(".studio-grid").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  assert.equal(await columns(),3);
  await page.setViewportSize({width:960,height:800});
  assert.equal(await columns(),2);
  await page.setViewportSize({width:480,height:800});
  assert.equal(await columns(),1);
  await page.locator("#studio-name").fill("Release coordinator");
  await button("Save draft").click();
  await page.getByText(/Saved draft "Release coordinator"/).waitFor();
  await button("Publish version").click();
  await page.getByText(/Published "Release coordinator"/).waitFor();
  await button("Back to workspace").click();
  await button("Knowledge").click();
  await button("Preview memory").waitFor();
  await responsive("knowledge");
  assert.equal(await page.locator(".km-grid").evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(" ").length),2);
  await button("Back to workspace").click();
  await heading("My Workspace");
  rooms = { scopeKey: "current", rooms: [{
    scopeKey: "current", title: "My room", id: "team", messages: [],
    canSend: true, kind: "team", references: [], mentions: [], commands: ["/task","/skill"]
  }] };
  await button("Open Messenger").click();
  await heading("My room");
  const draft = page.getByLabel("Message", { exact: true });
  await draft.fill("Check pending approvals");
  await button("Send").click();
  await page.getByText("Check pending approvals").waitFor();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].roomId, "team");
  assert.equal(messages[0].scopeKey, "current");
  assert.ok(messages[0].requestId);
  await draft.fill("/task Check release");
  await button("Send").click();
  await page.getByRole("listitem").filter({hasText:"/task Check release"}).getByRole("button",{name:"View thread"}).click();
  // Force a real render while access is checked instead of depending on React batching.
  verifyRoom=Promise.withResolvers();
  await button("Check status").click();
  await page.getByText("Checking conversations…").waitFor();
  assert.doesNotMatch(await page.locator("body").textContent(), /Check release|Check pending approvals/);
  const placeholder = page.locator('[data-skeleton="Messenger"] .skeleton-content');
  await placeholder.waitFor();
  await placeholder.locator(".skeleton-composer").waitFor();
  await responsive("messenger loading");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await placeholder.evaluate(el=>getComputedStyle(el).animationName),"none");
  await page.emulateMedia({reducedMotion:"no-preference"});
  assert.equal(await placeholder.evaluate(el=>getComputedStyle(el).animationName),"docket-pulse");
  verifyRoom.resolve();
  verifyRoom=undefined;
  await page.getByText(/T1.*paused/).waitFor();
  await page.getByText("Review the build",{exact:true}).waitFor();
  assert.equal(await placeholder.count(),0);
  const reveal = page.locator(".docket-reveal").filter({has:page.locator(".messenger-grid")});
  assert.equal(await reveal.evaluate(el=>getComputedStyle(el).animationName),"docket-reveal");
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(await reveal.evaluate(el=>getComputedStyle(el).animationName),"none");
  await page.emulateMedia({reducedMotion:"no-preference"});
  await responsive("messenger");
  await button("Close").focus();
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),"View thread");
  await page.getByRole("listitem").filter({hasText:"/task Check release"}).getByRole("button",{name:"View thread"}).click();
  verifyRoom=Promise.withResolvers();
  await button("Check status").click();
  await page.getByText("Checking conversations…").waitFor();
  rooms.rooms[0].messages=rooms.rooms[0].messages.filter(m=>m.command!=="/task");
  verifyRoom.resolve();
  verifyRoom=undefined;
  await heading("My room");
  assert.doesNotMatch(await page.locator("body").textContent(), /Check release|Review the build|T1.*paused/);
  assert.equal(await button("Close").count(),0);
  await draft.fill("/skill");
  await button("Send").click();
  await button("Save draft").waitFor();
  await search.fill("zzz-no-skill");
  await page.getByText(/No matching skills/).waitFor();
  await search.clear();
  await responsive("skills");
  await button("Back to workspace").click();
  await button("Open Messenger").click();
  await heading("My room");
  rooms = null;
  await draft.fill("Hidden text");
  await button("Send").click();
  await page.getByRole("alert").waitFor();
  assert.doesNotMatch(await page.locator("body").textContent(), /My room|Check pending approvals|Hidden text/);
  await button("Back to workspace").click();
  await heading("My Workspace");
  assert.deepEqual(errors, []);
  console.log("Four entry points, permission changes and narrow panel fallback passed.");
} finally {
  await browser.close();
}
