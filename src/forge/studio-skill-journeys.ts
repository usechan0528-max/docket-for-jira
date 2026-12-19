import { createHash } from "node:crypto";
import { z } from "zod";
import type { LibraryScope } from "../domain/library";
import type { StudioDeploymentActor } from "./studio-deployments";
import { buildDraft } from "./studio-skill-preview";
import type { SkillMountAgent } from "../domain/skills";
import type { TrackCPersistentHost } from "./track-c-host";

// Skill Library journeys beyond create, publish and preview (P09): edit, delete, equip,
// share, subscribe, clone, extract from completed work and repeated-procedure suggestions.
// Every operation runs for the personal owner only. Installing a skill never grants a
// permission: a share, a subscription and a mount only make a definition available.

const id = z.string().trim().min(1).max(255);
const project = z.string().regex(/^[1-9]\d{0,254}$/);
const version = z.number().int().positive();
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 30;
const MIN_REPEATS = 3;
function deny(): never { throw Error("NOT_AVAILABLE"); }

type Browse = (projectId: string) => Promise<boolean>;
type PersonalScope = Extract<LibraryScope, { scopeType: "personal" }>;

/** Replaces the concrete project, period and priority of one task with reusable variables. */
export function parameterizeProcedure(title: string): string {
  return title
    .replace(/\b[A-Z][A-Z0-9_]{1,9}-\d+\b/g, "{{project}}")
    .replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{4}-W\d{1,2}\b|\bW\d{1,2}\b|\b(?:Q[1-4]|H[12])\b/gi, "{{period}}")
    .replace(/\bP[0-4]\b|\b(?:highest|high|medium|low|lowest|blocker|critical)\b/gi, "{{priority}}")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ").trim()
    // A variable named twice in a row carries no extra meaning.
    .replace(/(\{\{(project|period|priority)\}\})(?:\s*\1)+/g, "$1");
}

const procedureKey = (title: string) =>
  createHash("sha256").update(parameterizeProcedure(title).toLowerCase()).digest("hex").slice(0, 24);

function draftFromProcedure(procedure: string) {
  return buildDraft({
    name: ("From completed work: " + procedure.replace(/[{}]/g, "")).slice(0, 255),
    kind: "Workflow", origin: "completed_task", source: procedure.slice(0, 4000),
    steps: [{ id: "output", type: "Output", label: "{{project}} · {{period}} · {{priority}} · {{format}}" }]
  });
}

async function completedTasks(host: TrackCPersistentHost, actor: StudioDeploymentActor) {
  // One live snapshot per request. It already contains only tasks the owner currently lets AI read.
  const snapshot = await host.taskSnapshot(actor);
  if (!snapshot) deny();
  const completedAt = new Map(snapshot.samples.map(sample => [sample.taskId, sample.completedAtMs]));
  return snapshot.tasks.filter(task => task.status === "done" && task.title.trim())
    .map(task => ({ taskId: task.id, title: task.title, completedAtMs: completedAt.get(task.id) ?? null }));
}

async function mountAgents(host: TrackCPersistentHost, scope: PersonalScope, actor: StudioDeploymentActor): Promise<SkillMountAgent[]> {
  const extras = new Map<string, Set<string>>();
  const members = new Map<string, string>();
  for (const { deployment } of await host.deployments.listDeployments(actor, scope)) {
    if (deployment.status === "Undeployed") continue;
    for (const member of deployment.members) {
      if (!member.isHuman) members.set(member.agentId, `${member.roleId} · ${deployment.name}`);
    }
    for (const [agentId, override] of Object.entries(deployment.agentOverrides)) {
      for (const skill of override.extraSkills ?? []) {
        if (!extras.has(agentId)) extras.set(agentId, new Set());
        extras.get(agentId)!.add(skill);
      }
    }
  }
  const agents: SkillMountAgent[] = [];
  for (const definition of await host.listDefinitions(scope)) {
    if (definition.kind !== "agent" || definition.status === "Archived") continue;
    agents.push({ agentId: definition.definitionId, name: definition.name, baseSkills: definition.skills,
      deploymentExtras: [...extras.get(definition.definitionId) ?? []] });
    members.delete(definition.definitionId);
  }
  for (const [agentId, name] of members) {
    agents.push({ agentId, name, baseSkills: [], deploymentExtras: [...extras.get(agentId) ?? []] });
  }
  return agents;
}

/** Returns undefined when the operation is not a skill journey. */
export async function skillJourney(host: TrackCPersistentHost, scope: LibraryScope, actor: StudioDeploymentActor,
  name: string, fields: Record<string, unknown>, browse: Browse): Promise<unknown> {
  if (!name.startsWith("skills.")) return undefined;
  const handled = ["skills.update", "skills.delete", "skills.agents", "skills.mount", "skills.share", "skills.shared",
    "skills.subscribe", "skills.clone", "skills.subscriptions", "skills.repin", "skills.unsubscribe",
    "skills.completed", "skills.extract", "skills.suggestions", "skills.suggestion"];
  if (!handled.includes(name)) return undefined;
  if (scope.scopeType !== "personal" || scope.ownerAccountId !== actor.accountId ||
      scope.installationId !== actor.installationId) deny();
  const { skills } = host;
  switch (name) {
    case "skills.update": {
      const a = z.strictObject({ skillId: id, expectedVersion: version, draft: z.unknown() }).parse(fields);
      return skills.updateSkill(scope, a.skillId, a.expectedVersion, buildDraft(a.draft));
    }
    case "skills.delete": {
      const a = z.strictObject({ skillId: id, expectedVersion: version }).parse(fields);
      await skills.deleteSkill(scope, a.skillId, a.expectedVersion);
      return null;
    }
    case "skills.agents":
      z.strictObject({}).parse(fields);
      return { agents: await skills.listSkillMounts(scope, await mountAgents(host, scope, actor)) };
    case "skills.mount": {
      const a = z.strictObject({ skillRef: id, agentIds: z.array(id).max(100) }).parse(fields);
      return { agents: await skills.setSkillMounts(scope, a.skillRef, [...new Set(a.agentIds)], await mountAgents(host, scope, actor)) };
    }
    case "skills.share": {
      const a = z.strictObject({
        skillId: id, visibility: z.enum(["private", "specific_users", "project"]),
        accountIds: z.array(id).max(50).optional(), projectIds: z.array(project).max(20).optional(),
        // Recipients may use or copy. Editing the owner's skill is never offered.
        permissions: z.array(z.enum(["use", "clone"])).max(2)
      }).parse(fields);
      if (a.visibility === "private") return skills.shareSkill(scope, a.skillId, { visibility: "private", permissions: [] });
      const accounts = a.visibility === "specific_users" ? [...new Set(a.accountIds ?? [])].filter(x => x !== actor.accountId) : [];
      const projects = a.visibility === "project" ? [...new Set(a.projectIds ?? [])] : [];
      if (a.permissions.length === 0 || (accounts.length === 0 && projects.length === 0)) deny();
      // Only a published skill is shared, and only into projects the owner can see right now.
      if ((await skills.getSkill(scope, a.skillId)).publishedVersion === null) deny();
      for (const projectId of projects) if (!await browse(projectId)) deny();
      return skills.shareSkill(scope, a.skillId, { visibility: a.visibility, allowedAccountIds: accounts,
        allowedProjectIds: projects, permissions: a.permissions });
    }
    case "skills.shared": {
      const a = z.strictObject({ projectId: project.optional() }).parse(fields);
      if (a.projectId && !await browse(a.projectId)) deny();
      return { items: await skills.listSharedOffers(scope, a.projectId) };
    }
    case "skills.subscribe": {
      const a = z.strictObject({ shareId: id, version, projectId: project.optional() }).parse(fields);
      if (a.projectId && !await browse(a.projectId)) deny();
      return skills.subscribeSkill(scope, a.shareId, { pinnedVersion: a.version, viaProjectId: a.projectId });
    }
    case "skills.clone": {
      const a = z.strictObject({ shareId: id, name: id, projectId: project.optional() }).parse(fields);
      if (a.projectId && !await browse(a.projectId)) deny();
      return skills.cloneSharedSkill(scope, a.shareId, { newName: a.name, viaProjectId: a.projectId });
    }
    case "skills.subscriptions":
      z.strictObject({}).parse(fields);
      return { items: await skills.listSubscriptions(scope, browse) };
    case "skills.repin": {
      const a = z.strictObject({ subscriptionId: id, version }).parse(fields);
      return skills.repinSubscription(scope, a.subscriptionId, a.version, browse);
    }
    case "skills.unsubscribe":
      await skills.unsubscribe(scope, z.strictObject({ subscriptionId: id }).parse(fields).subscriptionId);
      return null;
    case "skills.completed":
      z.strictObject({}).parse(fields);
      return { items: (await completedTasks(host, actor)).map(({ taskId, title }) => ({ taskId, title })) };
    case "skills.extract": {
      const { taskId } = z.strictObject({ taskId: id }).parse(fields);
      const task = (await completedTasks(host, actor)).find(item => item.taskId === taskId) ?? deny();
      // The draft keeps the procedure, never the task: its project, dates and priority become inputs.
      return skills.createSkill(scope, draftFromProcedure(parameterizeProcedure(task.title)), { requiresOwnerReview: true });
    }
    case "skills.suggestions":
    case "skills.suggestion": {
      const now = host.now();
      const groups = new Map<string, { title: string; occurrences: number }>();
      for (const task of await completedTasks(host, actor)) {
        if (task.completedAtMs === null || task.completedAtMs > now || task.completedAtMs < now - WINDOW_DAYS * DAY_MS) continue;
        const key = procedureKey(task.title);
        const group = groups.get(key) ?? { title: parameterizeProcedure(task.title), occurrences: 0 };
        group.occurrences += 1;
        groups.set(key, group);
      }
      const dismissed = await skills.dismissedSuggestionKeys(scope);
      const items = [...groups].filter(([key, group]) => group.occurrences >= MIN_REPEATS && !dismissed.has(key))
        .map(([key, group]) => ({ key, ...group, windowDays: WINDOW_DAYS }));
      if (name === "skills.suggestions") {
        z.strictObject({}).parse(fields);
        return { items };
      }
      const a = z.strictObject({ key: id, decision: z.enum(["accept", "dismiss"]) }).parse(fields);
      const suggestion = items.find(item => item.key === a.key) ?? deny();
      // Nothing is saved until the owner accepts, and an accepted suggestion is still an inactive draft.
      const saved = a.decision === "accept"
        ? await skills.createSkill(scope, draftFromProcedure(suggestion.title), { requiresOwnerReview: true }) : null;
      await skills.dismissSuggestion(scope, a.key);
      return saved;
    }
    default: return deny();
  }
}
