import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { StoredSkillDefinition } from "../src/domain/skills/types";
import { ConnectedSkills } from "../ui/skills/ConnectedSkills";
import type { TrackCBridgeClient } from "../ui/studio/trackCClient";

const skill = (patch: Partial<StoredSkillDefinition> = {}): StoredSkillDefinition => ({
  skillId: "skill-1", name: "Weekly Release Check", kind: "Workflow", inputs: [], outputs: [], steps: [],
  scope: { scopeType: "personal", installationId: "inst", ownerAccountId: "mina" },
  version: 2, publishedVersion: 1, status: "Draft", createdAt: "2026-12-19T00:00:00Z", updatedAt: "2026-12-19T00:00:00Z", ...patch
});

const pending = () => new Promise<never>(() => undefined);
const journeys = {
  previewDraft: pending, updateSkill: pending, deleteSkill: pending, listSkillAgents: pending, mountSkill: pending,
  shareSkill: pending, listSharedSkills: pending, subscribeSkill: pending, cloneSharedSkill: pending,
  listSkillSubscriptions: pending, repinSkillSubscription: pending, unsubscribeSkill: pending,
  listCompletedTasks: pending, extractSkill: pending, listSkillSuggestions: pending, decideSkillSuggestion: pending
} as unknown as TrackCBridgeClient;

test("the Skills page offers every journey the host provides, with versions and review state in view", () => {
  const html = renderToStaticMarkup(<ConnectedSkills density="comfortable" client={journeys}
    initialSkills={[skill(), skill({ skillId: "skill-2", name: "Imported", version: 1, publishedVersion: null, requiresOwnerReview: true })]} />);
  for (const label of ["Preview draft", "Save draft", "Save as v3 of &quot;Weekly Release Check&quot;", "v1 in use", "Needs your review",
    "Share or delete", "Selected members", "A project", "Allow an independent copy", "Delete skill",
    "Equip on agents", "Shared with you", "Subscriptions", "From completed work", "Suggested from repeated work"])
    expect(html).toContain(label);
  // Sharing an unpublished skill is not offered.
  expect(renderToStaticMarkup(<ConnectedSkills density="comfortable" client={journeys}
    initialSkills={[skill({ version: 1, publishedVersion: null })]} />)).toContain("Publish this skill before sharing it.");
});

test("journeys the host does not provide are not shown as broken controls", () => {
  const html = renderToStaticMarkup(<ConnectedSkills density="comfortable" client={{} as TrackCBridgeClient} initialSkills={[skill()]} />);
  for (const label of ["Equip on agents", "Shared with you", "Subscriptions", "From completed work", "Suggested from repeated work",
    "Update sharing", "Delete skill", "Save as v3"])
    expect(html).not.toContain(label);
});
