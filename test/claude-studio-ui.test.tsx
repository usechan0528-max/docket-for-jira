import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { TeamDeployment } from "../src/domain/deployments/types";
import type { AgentDefinition, TeamDefinition } from "../src/domain/library/types";
import { DefinitionImport, DefinitionJourneys } from "../ui/studio/DefinitionJourneys";
import { DeploymentControls, leaderSummary } from "../ui/studio/DeploymentControls";
import { failureText } from "../ui/studio/errors";
import type { TrackCBridgeClient } from "../ui/studio/trackCClient";

// Synthetic definitions only.
const scope = { scopeType: "personal" as const, ownerAccountId: "mina", installationId: "inst" };
const agent: AgentDefinition = { definitionId: "agent-1", kind: "agent", scope, version: 2, publishedVersion: 1, status: "Draft",
  createdVia: "template", name: "Release PM", normalizedName: "release pm", roleId: "PM", goal: "Ship", instructions: "Be brief",
  modelTier: "Auto", skills: [], permissionPreset: "Assistant", autonomyLevel: "B", reportTarget: "team_leader", reportFormat: "Brief",
  createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" };
const team: TeamDefinition = { definitionId: "team-2", kind: "team", scope, version: 1, publishedVersion: 1, status: "Active",
  createdVia: "template", name: "Release", normalizedName: "release", templateId: "TEAM-02", purpose: "Ship", leaderMode: "ai_leader",
  leaderAgentId: "tpl-1", leaderPreset: "Manager",
  members: [{ agentId: "tpl-1", roleId: "PM", groups: ["group-1"] }, { agentId: "tpl-2", roleId: "QA Engineer", groups: [] }],
  groups: [{ groupId: "group-1", name: "Planning", roleDescription: "Plans the release" }], extraProcedures: [],
  createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" };
const never = async (): Promise<never> => { throw Error("unused"); };
const client = { updateDefinition: never, setTeamMembers: never, setTeamGroups: never, exportDefinition: never,
  importDefinition: never, setDeploymentProjects: never, setLeaderSuspended: never } as unknown as TrackCBridgeClient;
const deployment = (over: Partial<TeamDeployment> = {}): TeamDeployment => ({ deploymentId: "sdep-1", teamDefinitionId: "team-2",
  definitionVersion: 1, deploymentVersion: 3, scope, status: "Active", name: "Release", leaderMode: "ai_leader", leaderAgentId: "tpl-1",
  leaderPreset: "Manager", members: team.members, groups: team.groups, aiMemberCount: 2, connectedProjectIds: ["43"], filters: {},
  agentOverrides: {}, deployedAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", ...over });

test("an agent's report destination is editable next to its format, and the definition can be exported", () => {
  const html = renderToStaticMarkup(<DefinitionJourneys scope="personal" client={client} definition={agent} definitions={[agent]} onChanged={() => {}} />);
  expect(html).toContain("Report to");
  for (const label of ["Me (direct message)", "Team leader", "Team channel", "Activity record only", "By condition"]) expect(html).toContain(label);
  expect(html).toMatch(/<option value="team_leader" selected="">/);
  expect(html).toContain("Export definition");
  expect(html).toContain("No memory, conversation, permission grant or Jira content is included");
});

test("a team shows its single-level groups with members and a form to add one", () => {
  const html = renderToStaticMarkup(<DefinitionJourneys scope="personal" client={client} definition={team} definitions={[team]} onChanged={() => {}} />);
  expect(html).toContain("Groups (1)");
  expect(html).toContain("Planning");
  expect(html).toContain("Plans the release");
  expect(html).toContain("Groups have one level");
  expect(html).toContain("Add group");
  expect(html).toContain("Remove group Planning");
});

test("import explains that nothing is granted and a read-only client offers neither import nor groups", () => {
  const html = renderToStaticMarkup(<DefinitionImport scope="personal" client={client} onImported={() => {}} />);
  expect(html).toContain("Import a definition");
  expect(html).toContain("unpublished draft with the role&#x27;s default permissions");
  expect(renderToStaticMarkup(<DefinitionImport scope="personal" client={{} as TrackCBridgeClient} onImported={() => {}} />)).toBe("");
  const readOnly = renderToStaticMarkup(<DefinitionJourneys scope="personal" client={{} as TrackCBridgeClient} definition={team} definitions={[team]} onChanged={() => {}} />);
  expect(readOnly).not.toContain("Add group");
  expect(readOnly).not.toContain("Export definition");
});

test("a deployment says who leads now and offers pause, resume and project links where they apply", () => {
  expect(leaderSummary(deployment())).toBe("AI leader: PM");
  expect(leaderSummary(deployment({ leaderSuspended: true, effectiveLeader: "user" }))).toBe("You lead · AI leader PM is paused");
  expect(leaderSummary(deployment({ leaderMode: "user_leader", leaderAgentId: null }))).toBe("You lead");
  expect(leaderSummary(deployment({ leaderMode: "leaderless", leaderAgentId: null })))
    .toBe("No leader · conflicts come to you");

  const running = renderToStaticMarkup(<DeploymentControls scope="personal" client={client} dep={deployment()} onChanged={() => {}} />);
  expect(running).toContain("Pause AI leader");
  expect(running).toContain("Linked projects");
  expect(running).toContain('value="43"');
  const paused = renderToStaticMarkup(<DeploymentControls scope="personal" client={client}
    dep={deployment({ leaderSuspended: true, effectiveLeader: "user" })} onChanged={() => {}} />);
  expect(paused).toContain("Resume AI leader");
  expect(paused).toContain("Approvals requested before the pause must be confirmed again");
  // A shared team is bound to its project. A team without an AI leader has nothing to pause.
  const shared = renderToStaticMarkup(<DeploymentControls scope="shared" client={client}
    dep={deployment({ leaderMode: "user_leader", leaderAgentId: null })} onChanged={() => {}} />);
  expect(shared).not.toContain("Linked projects");
  expect(shared).not.toContain("Pause AI leader");
  expect(renderToStaticMarkup(<DeploymentControls scope="personal" client={client}
    dep={deployment({ status: "Undeployed" })} onChanged={() => {}} />)).toBe("");
});

test("known refusals are explained and anything else stays generic", () => {
  expect(failureText({ code: "DUPLICATE_NAME" })).toContain("name is already used");
  expect(failureText({ code: "LIMIT_REACHED" })).toContain("15 AI members");
  expect(failureText({ code: "VERSION_CONFLICT" })).toContain("Refresh");
  expect(failureText(new Error("secret detail"))).not.toContain("secret detail");
  expect(failureText(undefined)).toBe(failureText({ code: "NOT_AVAILABLE" }));
});
