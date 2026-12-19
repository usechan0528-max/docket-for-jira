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

  await page.setViewportSize({width:320,height:800});
  await page.addInitScript(()=>{
    window.acks=[];
    window.__bridge={callBridge:async(name,args)=>{
      if(name==="getContext") return {accountId:"one"};
      if(name!=="invoke") return;
      if(args.functionKey==="resolveSurface") return {status:"ready",surface:"global",canManage:false};
      if(args.functionKey!=="studio.call") return;
      const {name:op,payload}=args.payload;
      const {requestId,...fields}=payload;
      if(op==="reports.acknowledge") window.acks.push(fields);
      return {ok:true,requestId,data:op==="reports.acknowledge"?{acknowledged:true}:window.lost?[]:[
        {incidentId:"i:1",version:2,summary:"Private report "+"x".repeat(140),severity:"Critical",at:1700000000000,acknowledged:!!window.acks.length}]};
    }};
  });
  await page.goto("https://docket.test/index.html");
  const button=name=>page.getByRole("button",{name,exact:true});
  await button("Report inbox").click();
  await page.getByText(/Private report/).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await button("Acknowledge").click();
  await page.getByText("Acknowledged",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.acks),[{incidentId:"i:1",expectedVersion:2}]);
  await page.evaluate(()=>{window.lost=true;window.dispatchEvent(new Event("focus"));});
  await page.getByText("No reports available.").waitFor();
  assert.equal(await page.getByText(/Private report/).count(),0);
  console.log("Personal inbox, narrow layout, scoped acknowledgement and revocation passed.");
} finally {await browser.close();}
