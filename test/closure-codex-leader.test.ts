import {expect,test,vi} from "vitest";
import type {ApprovalRecord} from "../src/domain/approvals";
import type {RevisionStore} from "../src/forge/storage";
import {liveApprovals} from "../src/forge/action-policy";

vi.mock("@forge/api",()=>({default:{}}));
vi.mock("../src/forge/conversation-evidence",()=>({
  conversationEvidence:async()=>({sourceId:"message:m",revision:"v"})
}));
vi.mock("../src/forge/hosts/jira-write-forge",()=>({forgeTargetVersion:async()=>"1"}));
const caller={installationId:"i",accountId:"u",cloudId:"c",moduleKey:"docket-project",projectId:"1"};
const scope={area:"project" as const,installationId:"i",projectId:"1"};
const record={createdAt:1000,links:{conversationId:"room"},target:{projectId:"1",sourceVersion:"1"},
  executor:{kind:"user",userId:"u"},visibility:"project",action:"save_memory",
  evidence:[{sourceId:"message:m",revision:"v"}],history:[{kind:"claimed"}]} as unknown as ApprovalRecord;

function access(patch:object){
  const deployment={deploymentId:"a",status:"Active",leaderMode:"ai_leader",leaderAgentId:"lead",...patch};
  const store={read:async()=>({version:2,value:{version:2,rooms:[{id:"room",deploymentId:"a"}],
    deployments:[deployment]}})} as unknown as RevisionStore;
  return liveApprovals(store,caller).access(caller,scope);
}
test.each([{leaderSuspended:true},{status:"Paused"},{leaderChangedAt:"bad"},
  {leaderChangedAt:new Date(1000).toISOString()},{leaderChangedAt:new Date(1001).toISOString(),leaderAgentId:"next"}])(
  "leader changes invalidate even matching evidence at claim %j",async patch=>{
    expect(await access(patch).revalidate!(record,"write")).toBe(false);
  });
test("a new team request requires a bound room and explicit user approval",async()=>{
  const grant=access({leaderChangedAt:new Date(999).toISOString()});
  const team={...record,visibility:"team" as const,history:[{at:1001,actorId:"u",kind:"approved" as const,revision:1}]};
  expect(grant.current(team,"read")).toBe(true);
  expect(grant.current({...team,links:{taskId:null,conversationId:null}},"read")).toBe(false);
  expect(await grant.revalidate!(team,"write")).toBe(true);
});
