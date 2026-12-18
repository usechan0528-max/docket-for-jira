import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { resolveSurface } from "../dist/surface.js";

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
  const studio = new StudioResolverService();
  await page.exposeFunction("studio", ({name,payload}) => {
    if (["studio.deployments","knowledge.list","skills.list"].includes(name))
      return {ok:true,requestId:payload.requestId,data:[]};
    if (name==="memory.list") return {ok:true,requestId:payload.requestId,data:{proposals:[],memories:[]}};
    return studio.invoke(name,{
    accountId:"viewer",cloudId:"site",installContext:"ari:cloud:jira::site/site",
    installation:{ari:{installationId:"install"}}
  },payload);
  });
  let rooms = null;
  const messages = [];
  await page.exposeFunction("chat", (operation, payload) => {
    if (operation === "messenger.rooms") return rooms;
    if (operation === "messenger.apply") {
      messages.push(payload);
      if (!rooms) return { ok: false };
      if (payload.action.type==="workflow") return {ok:true,workflow:{taskId:"T1",status:"paused",pending:[]}};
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
          if(action==="settings.view") return {ok:true,data:{enabled:false,paused:false,version:1,mode:"manual",canEdit:true}};
          if(action==="waitingOn") return {ok:true,data:[{requests:[{id:"Q1",kind:"approval",deliverable:"Review package",responderIds:["QA"],state:"waiting",replyLinked:true}]}]};
          if(action==="completionCheck") return {ok:true,data:{label:"0/1 fulfilled",jiraStatus:{name:"Done"},sections:{waiting:[]}}};
          return {ok:false};
        }
        if(name==="invoke" && args.functionKey==="release.review")
          return {ok:true,data:{phase:"waiting",task:{taskId:"task-1",state:"working",issueKey:"PAY-42"}}};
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
  await open();
  await heading("Project AI Team");
  await button("Waiting On").click();
  await page.getByText("Review package",{exact:true}).waitFor();
  await button("Back to project").click();
  await button("Private release team").click();
  await button("Create team").click();
  await page.getByLabel("Release issue key").fill("PAY-42");
  await button("Start review").click();
  await page.getByText(/Waiting for model access/).waitFor();
  await page.getByLabel("Private team message").fill("Review this release");
  await button("Send message").click();
  await page.getByText("Review this release",{exact:true}).first().waitFor();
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
  moduleKey = "docket-settings";
  await open();
  await page.getByRole("alert").waitFor();
  admin = true;
  await button("Try again").click();
  await heading("Agent Settings");
  moduleKey = "docket-global";
  await open();
  await heading("My Workspace");
  await button("My Tasks").click();
  await page.getByText("Check release plan",{exact:true}).first().waitFor();
  await button("Back to workspace").click();
  await button("Studio").click();
  await page.locator("#studio-name").fill("Release coordinator");
  await button("Save draft").click();
  await page.getByText(/Saved draft "Release coordinator"/).waitFor();
  await button("Publish version").click();
  await page.getByText(/Published "Release coordinator"/).waitFor();
  await button("Back to workspace").click();
  await button("Knowledge").click();
  await button("Preview memory").waitFor();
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
  await button("Check status").click();
  await page.getByText(/T1.*paused/).waitFor();
  await draft.fill("/skill");
  await button("Send").click();
  await button("Save draft").waitFor();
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
