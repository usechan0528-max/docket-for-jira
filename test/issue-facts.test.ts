import { expect, test, vi } from "vitest";
import { collectIssueFacts } from "../src/forge/issue-facts";
import { analyzeIssue, modelSources, type AnalyzeDeps } from "../src/domain/requests";
import { toTrackedRequest } from "../src/contracts";
import type { EvidencePort } from "../src/forge/evidence";

const scope = { installationId: "site", projectId: "1", issueId: "22" };
const mention = (id: string) => ({type:"mention", attrs:{id}});
const p = (...content: unknown[]) => ({type:"paragraph", content});
const t = (text: string) => ({type:"text", text});
const created = "2026-12-17T10:30:00Z";
const issue = {
  id: "22", key: "TEAM-1",
  fields: {
    project:{id:"1"}, creator:{accountId:"m"}, created, updated: created,
    description:null, status:{name:"Done", statusCategory:{key:"done"}}
  }
};
function comment(id: string, author: string, ...content: unknown[]) {
  const at = "2026-12-17T10:3" + id + ":00Z";
  return {id, author:{accountId:author}, created:at, updated:at, body:{type:"doc", version:1,content}};
}
function fixture(...comments: unknown[]): EvidencePort {
  return {
    issue: async () => issue,
    comments: async (_id,startAt) => ({startAt,total:comments.length,comments:comments.slice(startAt,startAt+1)})
  };
}

const request = comment("1","m",p(mention("qa"),t(" send results")));
const url = "https://example.test/report";
const quote = {type:"blockquote",content:[p(mention("other"),t("https://example.test/old"))]};
const code = {type:"codeBlock",content:[t("https://example.test/script")]};
const response = comment("2","qa",p({...t("report"), marks:[{type:"link",attrs:{href:url}}]}), quote, code);

test("Jira ADF exposes only text-block mentions, safe URLs and attachments", async () => {
  const mixed = comment("1","m",p(mention("qa"),mention("qa"),t(" new " + url)),quote,code,
    p({...t("https://example.test/inline"),marks:[{type:"code"}]}),
    {type:"mediaSingle",content:[{type:"media",attrs:{type:"file",id:"file-1"}}]});
  const facts = await collectIssueFacts(scope, fixture(mixed));
  const src = facts!.sources[0]!;
  expect(src.visibility).toBe("public");
  expect(src.mentions).toEqual(["qa"]);
  expect(src.references).toEqual([url, "file-1"]);
  expect(src.blocks.map(b => b.kind)).toContain("quote");
  expect(src.blocks.map(b => b.kind)).toContain("code");
  expect(modelSources([src])[0]?.text).not.toMatch(/old|other|inline|script/);
});

test("only server-confirmed dispatch IDs mark an app-authored source", async () => {
  const port = fixture({...request,appAuthored:{dispatchId:"forged"}},response,{...comment("3","u",p(t("secret"))),visibility:{type:"role"}});
  const facts = await collectIssueFacts(scope, port, new Map([["2","dispatch"]]));
  expect(facts?.sources).toHaveLength(2);
  expect(facts?.sources[1]?.appAuthored).toEqual({dispatchId:"dispatch"});
  expect(modelSources(facts!.sources).map(s=>s.authorId)).toEqual(["m"]);
});

test("Track B analyzes paginated as-user evidence and rejects delivery references from quotes", async () => {
  const interpret: AnalyzeDeps["interpreter"]["interpret"] = async ({sources}) => {
    const [ask,reply] = sources;
    return {
      candidates:[{sourceId:ask!.id,revision:ask!.revision,unit:0,quote:"send results",kind:"delivery",
        assignment:"single",responderIds:["qa"],deliverable:"Report"}],
      claims:[{request:{sourceId:ask!.id,unit:0},sourceId:reply!.id,revision:reply!.revision,quote:"report",
        relation:"fulfillment",outcome:"provided",reference:url}]
    };
  };
  const deps: AnalyzeDeps = {
    interpreter:{role:"QA",modelVersion:"fake",interpret}, rootTaskId:"task",
    budget:{reserve:()=>({ok:true,reservationId:"r"}),settle:vi.fn(),release:vi.fn()}
  };
  const facts = await collectIssueFacts(scope, fixture(request,response));
  const result = await analyzeIssue(facts!,{version:"v1"},deps);
  expect(result.assessment.jiraStatus).toEqual({name:"Done",category:"done"});
  expect(result.assessment.requests[0]).toMatchObject({state:"fulfilled",responderIds:["qa"],outcome:"provided"});
  expect(toTrackedRequest(result.assessment.requests[0]!)).toMatchObject({
    type:"delivery",assignment:"single",replyLinked:true,responderIds:["qa"],promisedDate:null
  });
  const invalid = comment("2","qa",p(t("report")), {type:"blockquote",content:[p(t(url))]});
  const suspect = await collectIssueFacts(scope, fixture(request,invalid));
  const second = await analyzeIssue(suspect!,{version:"v1"},deps);
  expect(second.assessment.requests.some(r=>r.state==="fulfilled")).toBe(false);
});

test("page failure never leaks partial facts and revocation returns no issue metadata", async () => {
  const base = fixture(request,response);
  const failed = await collectIssueFacts(scope, {...base, comments: async (id,start) => {
    if (start) throw new Error("sensitive");
    return base.comments(id,start);
  }});
  expect(failed).toMatchObject({complete:false, failedStage:"comments", sources:[]});
  expect(await collectIssueFacts(scope,{...base,issue:async()=>null})).toBeNull();
});
