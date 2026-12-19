import {expect,test,vi} from "vitest";
import {projectEvidence} from "../src/forge/project-evidence";
import {liveApprovals} from "../src/forge/action-policy";
import {collectEvidence} from "../src/forge/evidence";
import type {RevisionStore} from "../src/forge/storage";

const request=vi.hoisted(()=>vi.fn());
vi.mock("@forge/api",()=>({
  default:{asUser:()=>({requestJira:request})},
  route:(parts:TemplateStringsArray,...args:string[])=>String.raw(parts,...args)
}));
const scope={installationId:"site",projectId:"22"};
const date="2026-11-20T12:00:00Z";
const author={accountId:"owner"};
const issue={id:"31",key:"TEST-1",fields:{project:{id:"22"},created:date,updated:date,creator:author,
  status:{name:"Open",statusCategory:{key:"new"}},labels:[],description:null}};
const page={startAt:0,total:1,comments:[{id:"41",author,created:date,updated:date,
  body:{type:"doc",version:1,content:[{type:"paragraph",content:[{type:"text",text:"Test"}]}]}}]};
const ok=(body:unknown)=>({ok:true,status:200,json:async()=>body});
test.each([0,1,2])("a background 401 at step %i never authorizes deleting a shared result",async index=>{
  const responses=[ok(issue),ok(page),ok(issue)];
  responses[index]={...ok(null),ok:false,status:401};
  const user=()=>({requestJira:async()=>responses.shift()}) as never;
  const result=await projectEvidence(scope,undefined,user).getIssue("31").catch(()=>null);
  expect(responses).toHaveLength(2-index);
  expect(result===null || (result.kind==="facts" && !result.facts.complete)).toBe(true);
});

test("approval evidence is bracketed by independent issue reads",async()=>{
  const snapshot=await collectEvidence({projectId:"22",issueId:"31"},{issue:async()=>issue,comments:async()=>page});
  if(!snapshot.ok) throw Error("Invalid fixture");
  const caller={...scope,cloudId:"cloud",accountId:"owner",moduleKey:"docket-project"};
  const check=liveApprovals({} as RevisionStore,caller).access(caller,{...scope,area:"project"}).revalidate!;
  const input={links:{},target:{issueKey:"TEST-1",projectId:"22"},evidence:snapshot.sources} as never;
  for(const changed of [false,true]){
    request.mockReset().mockResolvedValueOnce(ok(issue)).mockResolvedValueOnce(ok(page))
      .mockResolvedValueOnce(changed?{ok:false,status:403}:ok(issue));
    expect(await check(input,"read")).toBe(!changed);
    expect(request).toHaveBeenCalledTimes(3);
  }
});

test.each([false,true])("an approval checks comment visibility after the target grant (restricted=%s)",async restricted=>{
  const snapshot=await collectEvidence({projectId:"22",issueId:"31"},{issue:async()=>issue,comments:async()=>page});
  if(!snapshot.ok) throw Error("Invalid fixture");
  const caller={...scope,cloudId:"cloud",accountId:"owner",moduleKey:"docket-project"};
  const check=liveApprovals({} as RevisionStore,caller).access(caller,{...scope,area:"project"}).revalidate!;
  let targetChecked=false;
  request.mockReset().mockImplementation(async(path:string)=>{
    if(path.includes("fields=updated,project")) targetChecked=true;
    if(path.includes("/comment?")) return ok(restricted && targetChecked
      ? {...page,comments:[{...page.comments[0],visibility:{type:"role",value:"private"}}]} : page);
    return ok(issue);
  });
  const input={links:{},history:[{kind:"approved"}],executor:{kind:"user",userId:"owner"},
    visibility:"private",action:"save_memory",target:{issueKey:"TEST-1",projectId:"22",sourceVersion:date},
    evidence:snapshot.sources} as never;
  expect(await check(input,"write")).toBe(!restricted);
  expect(targetChecked).toBe(true);
});
