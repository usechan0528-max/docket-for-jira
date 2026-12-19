import {expect,test} from "vitest";
import {approvalAuthority} from "../src/forge/rooms";
import type {TeamDeployment} from "../src/domain/deployments/types";

const dep={deploymentId:"assignment",deploymentVersion:3,status:"Active",leaderMode:"ai_leader",
  leaderAgentId:"lead",members:[{agentId:"lead"}]} as unknown as TeamDeployment;
test("approval authority binds assignment, deployment and leader revision",()=>{
  expect(approvalAuthority(dep,"dep-1",["lead"])).toMatchObject({
    deploymentId:"dep-1",assignmentId:"assignment",deploymentVersion:3,leaderAgentId:"lead"});
});
test.each([{leaderSuspended:true},{leaderMode:"other"},{deploymentVersion:0},
  {leaderAgentId:"missing"},{leaderChangedAt:"invalid"},{status:"Paused"}])(
  "reject uncertain approval authority %j",patch=>{
    expect(approvalAuthority({...dep,...patch} as TeamDeployment,"dep-1",["lead"])).toBeNull();
  });
