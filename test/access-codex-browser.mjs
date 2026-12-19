import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";

const browser = await chromium.launch({channel:"chrome"});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(2500);
  await page.clock.install();
  await page.route("**/*", async route=>{
    const url=new URL(route.request().url());
    if(url.origin!=="https://docket.test" || !/^\/(index\.html|assets\/[\w.-]+)$/.test(url.pathname)) return route.abort();
    return route.fulfill({body:await readFile("ui/dist"+url.pathname),
      contentType:url.pathname.endsWith(".js")?"text/javascript":url.pathname.endsWith(".css")?"text/css":"text/html"});
  });
  await page.addInitScript(()=>{
    window.calls=[];
    window.__bridge={callBridge:async(name,args)=>{
      if(name==="getContext") return {accountId:window.viewer??"one"};
      if(name==="on" && args.event==="JIRA_ISSUE_CHANGED") {
        window.changed=args.callback;
        return {unsubscribe(){window.changed=undefined;}};
      }
      if(name!=="invoke") return;
      const {functionKey:key,payload}=args;
      window.calls.push(payload.action??key);
      if(key==="resolveSurface"){
        if(window.pending) return new Promise(resolve=>window.release=resolve);
        if(window.denied) return {status:"unavailable"};
        return {status:"ready",surface:payload.issueKey?"issue":"project",projectKey:"PAY",canManage:false,...payload};
      }
      if(key==="project.call") return window.hiddenSource?{ok:false,code:"NOT_AVAILABLE"}:
        {ok:true,data:{label:"Private assessment",jiraStatus:{name:"Private state"}}};
      const item={id:"r",action:"update",reason:"Private reason",risk:"high",target:{projectId:"1",issueKey:"PAY-42"},
        expiresAt:Date.now()+600000,status:"pending",requirements:[],diff:[{field:"title",before:"Old",after:"Private change"}],
        canDecide:true,version:1,targetChanged:false};
      if(key==="approval.call") return payload.action==="get" ?
        window.hiddenSource?{ok:false}:{ok:true,data:item}:
        {ok:true,data:{items:window.hiddenSource?[]:[item],total:1}};
    }};
  });
  const open=()=>page.goto("https://docket.test/index.html");
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  const issue=async()=>{
    await page.getByLabel("Issue key").fill("PAY-42");
    await click("Open issue check");
    await page.getByText("Private assessment").waitFor();
  };
  const clean=async()=>{
    assert.doesNotMatch(await page.locator("body").innerText(),/PAY-42|Private |1 request\b|Analyze now/);
    assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>!["resolveSurface","completionCheck","list","get"].includes(c))),[]);
  };
  await open();
  await issue();
  await page.evaluate(()=>window.denied=true);
  await page.clock.fastForward(61000);
  await page.getByRole("button",{name:"Try again"}).waitFor();
  await clean();
  await page.evaluate(()=>window.denied=false);
  await click("Try again");
  await issue();
  await page.evaluate(()=>{window.hiddenSource=true;window.dispatchEvent(new Event("focus"));});
  await page.getByText("Try again",{exact:true}).waitFor();
  await clean();
  await open();
  await issue();
  await page.evaluate(()=>{window.pending=true;window.dispatchEvent(new Event("focus"));});
  await page.waitForFunction(()=>window.release!==undefined);
  await page.clock.fastForward(12000);
  await page.evaluate(()=>window.release({status:"ready",surface:"issue",projectKey:"PAY",issueKey:"PAY-42",canManage:false}));
  await page.getByText("Try again",{exact:true}).waitFor();
  await clean();
  await open();
  await issue();
  await page.evaluate(()=>{window.viewer="two";window.changed({});});
  await page.getByRole("button",{name:"Try again"}).waitFor();
  await clean();
  const count=await page.evaluate(()=>window.calls.length);
  await page.clock.fastForward(125000);
  assert.equal(await page.evaluate(()=>window.calls.length),count);
  for(const detail of [false,true]){
    await open();
    await click("Approval Inbox");
    await page.getByText("1 request",{exact:true}).waitFor();
    if(detail){
      await click("Review changes");
      await page.getByText("Private change",{exact:false}).first().waitFor();
      await click("Reject");
      await page.locator("textarea").fill("Private draft");
    }
    await page.evaluate(()=>{window.hiddenSource=true;window.dispatchEvent(new Event("focus"));});
    await page.getByText("Private reason").waitFor({state:"detached"});
    await clean();
    assert.equal(await page.locator("textarea").count(),0);
  }
  console.log("Visible revocation, recovery, timeout, evidence and approvals passed.");
} finally {await browser.close();}
