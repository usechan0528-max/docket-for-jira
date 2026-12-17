import { expect, test } from "vitest";
import {
  accessRequest, authorize, parseIdentity, visiblePage, type AccessContext, type Resource
} from "../src/domain/access";

const identity = { installationId: "installation", cloudId: "cloud", accountId: "owner" };
const agent = { ...identity, deploymentId: "agent" };
const resource: Resource = { id: "item",
  installationId: "installation", cloudId: "cloud", projectId: "p",
  teamId: "mine", scope: "personal", ownerId: "owner", accessVersion: 3,
  fields: ["summary"], sources: ["comment"],
};
const active = { deploymentId: "agent", teamId: "mine", scope: "personal" as const, active: true };
const current: AccessContext = {
  projectId: "p", allowedActions: ["read", "delegate", "manage"], readableSources: ["comment"],
  projectMember: true, projectAdmin: true, deployments: [active],
  consent: { resourceId: resource.id, accessVersion: 3, deployments: ["agent"], fields: ["summary"] }
};

test("only resolver identity and a strictly scoped query are accepted", () => {
  const context = {
    ...identity, installContext: "ari:cloud:jira::site/cloud",
    installation: { ari: { installationId: identity.installationId } },
  };
  expect(parseIdentity(context)).toEqual(identity);
  expect(parseIdentity({ ...context, cloudId: "other" })).toBeNull();
  expect(parseIdentity({ ...context, installation: undefined })).toBeNull();
  for (const claim of ["ownerId", "accountId", "isAdmin", "leader", "canManage", "deploymentId"]) {
    expect(accessRequest.safeParse({ scopeRef: "s", [claim]: true }).success).toBe(false);
  }
});

test("a team leader or admin cannot bypass owner, deployment, field or consent checks", () => {
  expect(authorize(identity, "read", resource, current)).toBe(true);
  expect(authorize(agent, "read", resource, current)).toBe(true);
  for (const subject of [{ ...identity, accountId: "admin" }, { ...agent, deploymentId: "leader" },
    { ...agent, installationId: "other" }, { ...agent, cloudId: "other" }]) {
    expect(authorize(subject, "read", resource, current)).toBe(false);
  }
  for (const patch of [
    { consent: undefined }, { readableSources: [] }, { allowedActions: [] },
    { deployments: [{ ...active, active: false }] }, { projectId: "other" },
  ]) expect(authorize(agent, "read", resource, { ...current, ...patch })).toBe(false);
  expect(authorize(agent, "read", { ...resource, fields: ["summary", "memo"] }, current)).toBe(false);
  expect(authorize(agent, "read", { ...resource, accessVersion: 4 }, current)).toBe(false);
});

test("delegation remains inside the current team and requires target consent", () => {
  const target = { ...active, deploymentId: "other" };
  const grant = { ...current, deployments: [active, target], targetDeploymentId: "other" };
  expect(authorize(agent, "delegate", resource, grant)).toBe(false);
  const consent = { ...current.consent!, deployments: ["agent", "other"] };
  expect(authorize(agent, "delegate", resource, { ...grant, consent })).toBe(true);
  for (const invalid of [{ ...target, teamId: "other-team" }, { ...target, scope: "shared" as const }]) {
    expect(authorize(agent, "delegate", resource, { ...grant, consent, deployments: [active, invalid] })).toBe(false);
  }
});

test("shared administration requires a current project administrator and excludes agents", () => {
  const shared = { ...resource, scope: "shared" as const, ownerId: undefined };
  expect(authorize(identity, "manage", shared, current)).toBe(true);
  expect(authorize(identity, "manage", shared, { ...current, projectAdmin: false })).toBe(false);
  expect(authorize(agent, "manage", shared, current)).toBe(false);
  expect(authorize(identity, "read", shared, { ...current, projectMember: false })).toBe(false);
});

test("counts and cursors follow the authorized projection, including after revocation", () => {
  const items = [resource, { ...resource, sources: ["secret"] }, resource];
  const query = { scopeRef: "mine", limit: 1 };
  const page = visiblePage(identity, items, current, query);
  expect(page).toEqual({ items: [{ id: "item", fields: ["summary"] }], total: 2, nextCursor: 1 });
  expect(visiblePage(identity, items, current, { ...query, cursor: 1 }).nextCursor).toBeNull();
  expect(visiblePage(identity, items, { ...current, readableSources: [] }, query))
    .toEqual(visiblePage(identity, [], current, query));
});

test("a consent cannot authorize another task with the same version", () => {
  expect(authorize(agent, "read", { ...resource, id: "other" }, current)).toBe(false);
});
