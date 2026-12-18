import { expect, test, vi } from "vitest";
import { backgroundEvidence, backgroundProjectAccess } from "../src/forge/jira-evidence";

const { request, asUser } = vi.hoisted(() => ({request: vi.fn(), asUser: vi.fn()}));
vi.mock("@forge/api", () => ({
  default:{ asUser },
  getAppContext:()=>({installationAri:{installationId:"site"}}),
  route:(parts:TemplateStringsArray,...args:unknown[])=>String.raw(parts,...args)
}));
const target={accountId:"actor",installationId:"site",projectId:"3",issueId:"99"};
const response=(body:unknown)=>({ok:true,status:200,json:async()=>body});
const forbidden={ok:false,status:403};

test("background project reads cannot borrow the invocation user or another installation",async()=>{
  asUser.mockReturnValue({requestJira:request});
  for(const invalid of [{accountId:""},{installationId:"different"},{projectId:"../4"}])
    expect(await backgroundProjectAccess({...target,...invalid})).toBe(false);
  expect(asUser).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(response({id:"3"})).mockResolvedValueOnce(forbidden);
  expect(await backgroundProjectAccess(target)).toBe(true);
  expect(await backgroundProjectAccess(target)).toBe(false);
  expect(asUser.mock.calls).toEqual([["actor"],["actor"]]);
  asUser.mockImplementationOnce(()=>{throw Error("offline unavailable");});
  expect(await backgroundProjectAccess(target)).toBe(false);
});

test("background evidence hides restricted comments and rejects revoked sources at each refresh",async()=>{
  asUser.mockReturnValue({requestJira:request});
  const time="2026-12-01";
  const issue=response({id:"99",key:"TEST-1",fields:{created:time,updated:time,
    project:{id:"3"},creator:{accountId:"author"},description:null}});
  const page=response({total:1,startAt:0,comments:[{id:"2",visibility:{type:"role"}}]});
  request.mockResolvedValueOnce(issue).mockResolvedValueOnce(page).mockResolvedValueOnce(issue)
    .mockResolvedValueOnce(issue).mockResolvedValueOnce(forbidden)
    .mockResolvedValueOnce(issue).mockResolvedValueOnce(page).mockResolvedValueOnce(forbidden);
  expect(await backgroundEvidence(target)).toMatchObject({ok:true,sources:[]});
  for(let i=0;i<2;i++)
    expect(await backgroundEvidence(target)).toEqual({ok:false,code:"NOT_AVAILABLE"});
  expect(asUser.mock.calls.every(([id])=>id==="actor")).toBe(true);
});

test("personal delivery must establish an active offline user in the installation",async()=>{
  const { backgroundAccountAccess }=await import("../src/forge/jira-evidence");
  asUser.mockReturnValue({requestJira:request});
  request.mockResolvedValueOnce(response({permissions:{}})).mockResolvedValueOnce(forbidden);
  expect(await backgroundAccountAccess(target)).toBe(true);
  expect(await backgroundAccountAccess(target)).toBe(false);
  expect(await backgroundAccountAccess({...target,installationId:"another"})).toBe(false);
});
