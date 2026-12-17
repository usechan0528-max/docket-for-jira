import {beforeEach,expect,test,vi} from "vitest";
import {releaseJira} from "../src/forge/release-jira";

const request = vi.hoisted(()=>vi.fn());
vi.mock("@forge/api",()=>({
  default:{asUser:()=>({requestJira:request})},
  route:(strings:TemplateStringsArray,...args:string[])=>String.raw(strings,...args.map(encodeURIComponent))
}));
const updated="2026-12-18T00:00:00.000Z";
const doc=(text:string)=>({type:"doc",version:1,content:[
  {type:"paragraph",content:[{type:"text",text}]}
]});
const issue={id:"31",key:"PAY-31",fields:{
  project:{id:"12"},updated,created:updated,creator:{accountId:"owner"},description:null,
  status:{name:"Open",statusCategory:{key:"new"}},labels:[]
}};
const comment={id:"41",created:updated,updated,author:{accountId:"reviewer"},body:doc("Public text")};
const comments={startAt:0,total:2,comments:[comment,
  {...comment,id:"42",body:doc("Restricted"),visibility:{type:"role",value:"Managers"}}]};
const ref={installationId:"site",issueKey:"PAY-31"};
const response=(body:unknown,status=200)=>({ok:status===200,status,json:async()=>body});
const options={installationId:"site",accountId:"owner",projectId:"12",policy:async()=>({version:"v1"})};
const permission=(allow:boolean)=>response({permissions:{BROWSE_PROJECTS:{havePermission:allow}}});
beforeEach(()=>{
  request.mockReset();
  request.mockImplementation(async(url:string)=>{
    if(url.includes("mypermissions?projectId=12&permissions=BROWSE_PROJECTS")) return permission(true);
    if(url.includes("/issue/31/comment?")) return response(comments);
    if(url.includes("/issue/31?") || url.includes("/issue/PAY-31?")) return response(issue);
    throw Error("Unexpected route");
  });
});

test("bound installation, caller, numeric identifiers and issue key are checked before Jira",async()=>{
  const reader=releaseJira(options);
  expect(await reader.canBrowseProject("other","site","12")).toBe(false);
  expect(await reader.canBrowseProject("owner","site","13")).toBe(false);
  expect(await reader.canViewIssue("owner","other","31")).toBe(false);
  expect(await reader.canViewIssue("owner","site","31?fields=*")).toBe(false);
  expect(await reader.readIssue("other",ref)).toBeNull();
  expect(await reader.readIssue("owner",{...ref,issueKey:"PAY-1/../../"})).toBeNull();
  await expect(reader.effectivePolicy("other","12")).rejects.toThrow("NOT_AVAILABLE");
  expect(request).not.toHaveBeenCalled();
});

test("real project evidence projection excludes restricted comments and tags known app dispatches",async()=>{
  const reader=releaseJira({...options,dispatches:id=>new Map([["41","d-"+id]])});
  expect(await reader.canBrowseProject("owner","site","12")).toBe(true);
  expect(await reader.canViewIssue("owner","site","31")).toBe(true);
  const facts=await reader.readIssue("owner",ref);
  expect(facts).toMatchObject({complete:true,issueId:"31",projectId:"12",installationId:"site",
    sources:[{id:"comment:41",appAuthored:{dispatchId:"d-31"}}]});
  expect(JSON.stringify(facts)).not.toContain("Restricted");
  expect(request.mock.calls.every(args=>args.length===1)).toBe(true);
});

test("moved issues, remapped keys, access revocation and failed reads never expose old content",async()=>{
  const reader=releaseJira(options);
  const delegate=request.getMockImplementation()!;
  for(const change of ["moved","alias","revoked","transient","id"]){
    let checks=0;
    request.mockImplementation(async(url:string)=>{
      if(url.includes("mypermissions") && ++checks>1 && change==="revoked") return permission(false);
      if(url.includes("/issue/PAY-31?")){
        if(change==="moved") return response({...issue,fields:{...issue.fields,project:{id:"91"}}});
        if(change==="alias") return response({...issue,key:"OTHER-1"});
        if(change==="transient") throw Error("Private upstream failure");
        if(change==="id") return response({...issue,id:"21"});
      }
      return delegate(url);
    });
    expect(await reader.readIssue("owner",ref)).toBeNull();
  }
});

test("collection failure is held and permission error is indistinguishable from absence",async()=>{
  const delegate=request.getMockImplementation()!;
  const reader=releaseJira(options);
  request.mockImplementation(async(url:string)=>url.includes("/comment?")?response(null,429):delegate(url));
  expect(await reader.readIssue("owner",ref)).toMatchObject({complete:false,sources:[]});
  request.mockResolvedValue(response(null,403));
  expect(await reader.canViewIssue("owner","site","31")).toBe(false);
  expect(await reader.readIssue("owner",ref)).toBeNull();
});

test("policy reads are current, detached and fail closed when access changes during the lookup",async()=>{
  let active=true;
  const provider=vi.fn(async()=>({version:"v1"}));
  const reader=releaseJira({...options,policy:provider,current:()=>active});
  expect((await reader.effectivePolicy("site","12")).version).toBe("v1");
  provider.mockResolvedValueOnce({version:"v2"});
  expect((await reader.effectivePolicy("site","12")).version).toBe("v2");
  provider.mockImplementationOnce(async()=>{active=false;return {version:"v3"}});
  await expect(reader.effectivePolicy("site","12")).rejects.toThrow("NOT_AVAILABLE");
  expect(await reader.canBrowseProject("owner","site","12")).toBe(false);
  await expect(releaseJira({...options,policy:async()=>null}).effectivePolicy("site","12"))
    .rejects.toThrow("NOT_AVAILABLE");
});
