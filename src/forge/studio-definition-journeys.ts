import { teamPlan, buildRoster } from "./studio-team-plan";
import { agentSkills } from "./studio-base-skills";
import { z } from "zod";
import {
  BASE_SKILLS_BY_NAME, MAX_SKILLS_PER_AGENT, ROLES_BY_ID,
  cleanDisplayName, cloneDefinition, compareDefinitionVersions, exportDefinitionJson, importDefinitionJson,
  normalizeDefinitionName, validateTeamDefinitionMembers,
  type LibraryScope, type StoredDefinition, type TeamDefinition, type TeamDefinitionMember, type TeamGroupDefinition
} from "../domain/library";
import { DEFAULT_LEADER_PRESET } from "../domain/routing/policies";
import type { StudioDeploymentActor } from "./studio-deployments";
import type { PersistedDefinitionCollection, TrackCPersistentHost } from "./track-c-host";

const id = z.string().trim().min(1).max(255);
const expectedVersion = z.number().int().positive();
const target = { definitionId: id, expectedVersion };
// Permissions, autonomy, and model tier are not editable here. An edit can never widen what an agent may do.
const patch = z.strictObject({
  plan:teamPlan.optional(), skills: agentSkills.optional(),
  name: id.optional(), goal: z.string().trim().max(4000).optional(), instructions: z.string().trim().max(8000).optional(),
  purpose: z.string().trim().max(4000).optional(),
  reportTarget: z.enum(["owner_dm", "team_leader", "team_channel", "activity_log_only", "conditional"]).optional(),
  reportFormat: z.enum(["Brief", "Detailed", "Summary"]).optional()
});
const AGENT_FIELDS = ["skills", "goal", "instructions", "reportTarget", "reportFormat"];
// A group has a name, an optional description and members. Nesting and sub-leaders are not accepted at all (P02).
const groupInput = z.strictObject({ name: id, roleDescription: z.string().trim().max(1000).optional(), members: z.array(id).max(15) });
const PORTABLE_SCHEMA = "docket.definition.v1";
/** Credential-like text never leaves or enters a library through a file. */
const CREDENTIAL_TEXT = /(?:\b(?:authorization|password|passwd|api[-_ ]?key|secret|token)\s*[:=]\s*["']?[A-Za-z0-9+\/_.~-]{6,}|\bbearer\s+\S+|-----BEGIN .*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|ATATT3xFfGF0)|https?:\/\/[^/\s]+:[^/\s]+@)/i;
/** IDs that name an agent saved in one library. They mean nothing, or something else, in another. */
const LOCAL_AGENT_ID = /^agent-/;

function deny(): never { throw Error("NOT_AVAILABLE"); }

export interface DefinitionVersionView {
  readonly version: number;
  readonly status: string;
  readonly updatedAt: string;
  readonly restoredFromVersion?: number;
  readonly changedFields: readonly string[];
  readonly changes: Readonly<Record<string, { before: unknown; after: unknown }>>;
}

function find(state: PersistedDefinitionCollection, definitionId: string, version?: number): StoredDefinition {
  const current = state.items.find(item => item.definitionId === definitionId);
  if (!current || (version !== undefined && current.version !== version)) deny();
  return current;
}

function nameTaken(state: PersistedDefinitionCollection, kind: string, normalizedName: string, exceptId?: string) {
  return state.items.some(item => item.kind === kind && item.normalizedName === normalizedName && item.definitionId !== exceptId);
}

/** Stores the next version and keeps the earlier one for comparison and restore. */
function advance(state: PersistedDefinitionCollection, current: StoredDefinition, next: StoredDefinition) {
  return {
    state: {
      ...state,
      items: state.items.map(item => item.definitionId === current.definitionId ? next : item),
      versions: { ...state.versions, [current.definitionId]: [...state.versions?.[current.definitionId] ?? [], current] }
    },
    result: next
  };
}

function checkTeam(team: TeamDefinition) {
  const check = validateTeamDefinitionMembers(team.members, team, team.groups);
  if (check.code === "AI_MEMBER_LIMIT_EXCEEDED") throw Error("AI_MEMBER_LIMIT_EXCEEDED");
  if (!check.ok ||
      (team.leaderMode === "ai_leader" && !team.members.some(m => m.agentId === team.leaderAgentId && !m.isHuman))) deny();
}

/**
 * Drops members that point at an agent saved in a library. Group references of the rest stay. When the
 * AI leader is dropped the person leads; no other member is promoted.
 */
function withoutLocalAgents(team: TeamDefinition, state: PersistedDefinitionCollection): TeamDefinition {
  const local = (agentId: string) => LOCAL_AGENT_ID.test(agentId) || state.items.some(item => item.definitionId === agentId);
  const members = team.members.filter(member => !local(member.agentId));
  const groupIds = new Set(team.groups.map(group => group.groupId));
  const leaderKept = team.leaderMode !== "ai_leader" ||
    (!!team.leaderAgentId && members.some(member => member.agentId === team.leaderAgentId && !member.isHuman));
  return { ...team, members: members.map(member => ({ ...member, groups: member.groups.filter(groupId => groupIds.has(groupId)) })),
    ...(leaderKept ? {} : { leaderMode: "user_leader" as const, leaderAgentId: null }) };
}

/**
 * Editing, duplicating, comparing, restoring, placing, grouping, exporting, importing and removing saved agents and teams,
 * and redeploying a team. Returns undefined for any other operation.
 */
export async function definitionJourney(host: TrackCPersistentHost, scope: LibraryScope, actor: StudioDeploymentActor,
  name: string, fields: Record<string, unknown>, browse: (projectId: string) => Promise<boolean>): Promise<unknown> {
  const handled = ["studio.edit", "studio.duplicate", "studio.versions", "studio.restore", "studio.members", "studio.remove", "studio.redeploy",
    "studio.groups", "studio.export", "studio.import"];
  if (!handled.includes(name)) return undefined;
  if (actor.installationId !== scope.installationId ||
      (scope.scopeType === "personal" ? scope.ownerAccountId !== actor.accountId
        : name !== "studio.versions" && actor.canManageProject !== true)) deny();

  switch (name) {
    case "studio.versions": {
      const a = z.strictObject({ definitionId: id }).parse(fields);
      const state = await host.definitionState(scope);
      const all = [...state.versions?.[a.definitionId] ?? [], find(state, a.definitionId)];
      const versions: DefinitionVersionView[] = all.map((item, i) => {
        const diff = i ? compareDefinitionVersions(all[i - 1]!, item) : undefined;
        return { version: item.version, status: i === all.length - 1 ? item.status : "Superseded", updatedAt: item.updatedAt,
          restoredFromVersion: item.restoredFromVersion,
          changedFields: diff?.changedFields.filter(f => f !== "status") ?? [], changes: diff?.changes ?? {} };
      });
      return { versions };
    }
    case "studio.edit": {
      const a = z.strictObject({ ...target, patch }).parse(fields);
      return host.changeDefinitions(scope, (state, now) => {
        const current = find(state, a.definitionId, a.expectedVersion);
        const changed = Object.keys(a.patch).filter(key => a.patch[key as keyof typeof a.patch] !== undefined);
        if (!changed.length || changed.some(key => key !== "name" &&
            (current.kind === "agent" ? !AGENT_FIELDS.includes(key) : key !== "purpose" && key !== "plan"))) deny();
        const displayName = a.patch.name === undefined ? current.name : cleanDisplayName(a.patch.name);
        const normalizedName = normalizeDefinitionName(displayName);
        if (nameTaken(state, current.kind, normalizedName, current.definitionId)) throw Error("DUPLICATE_NAME");
        const { name: _name, plan, ...rest } = a.patch;
        if(plan && (current.kind!=="team" || (current.createdVia!=="blank" && !current.templateId?.match(/^TEAM-0[1-9]$/)))) deny();
        const roster=plan && current.kind==="team" ? buildRoster(plan,state.items,current.definitionId,current) : {};
        const next = { ...current, ...roster, ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
          name: displayName, normalizedName, version: current.version + 1, status: "Draft", updatedAt: now } as StoredDefinition;
        if(next.kind==="team") checkTeam(next);
        return advance(state, current, next);
      });
    }
    case "studio.restore": {
      const a = z.strictObject({ ...target, version: expectedVersion }).parse(fields);
      return host.changeDefinitions(scope, (state, now) => {
        const current = find(state, a.definitionId, a.expectedVersion);
        const historical = state.versions?.[a.definitionId]?.find(item => item.version === a.version);
        if (!historical) deny();
        if (nameTaken(state, historical.kind, historical.normalizedName, current.definitionId)) throw Error("DUPLICATE_NAME");
        const next = { ...historical, version: current.version + 1, publishedVersion: current.publishedVersion,
          restoredFromVersion: a.version, status: "Draft", updatedAt: now } as StoredDefinition;
        if (next.kind === "team") {
          // A restored team cannot bring back an agent that no longer exists in this library.
          const known = new Set((current as TeamDefinition).members.map(m => m.agentId));
          if (next.members.some(m => !known.has(m.agentId) && !state.items.some(i => i.kind === "agent" && i.definitionId === m.agentId) &&
              /^agent-\d+$/.test(m.agentId))) deny();
          checkTeam(next);
        }
        return advance(state, current, next);
      });
    }
    case "studio.duplicate": {
      const a = z.strictObject({ definitionId: id, name: id }).parse(fields);
      return host.changeDefinitions(scope, (state, now) => {
        const source = find(state, a.definitionId);
        // A project has one shared team, so only agents are duplicated there.
        if (scope.scopeType === "shared" && source.kind === "team") deny();
        const seq = state.seq + 1;
        const copy = cloneDefinition(source as unknown as Record<string, unknown>,
          { newName: a.name, targetScope: scope, definitionId: `${source.kind}-${seq}`, nowIso: now });
        if (nameTaken(state, copy.kind, copy.normalizedName)) throw Error("DUPLICATE_NAME");
        return { state: { ...state, seq, items: [...state.items, copy] }, result: copy };
      });
    }
    case "studio.members": {
      const a = z.strictObject({ ...target, add: z.array(id).max(15).optional(), remove: z.array(id).max(30).optional() }).parse(fields);
      const add = [...new Set(a.add ?? [])], remove = new Set(a.remove ?? []);
      if (!add.length && !remove.size) deny();
      return host.changeDefinitions(scope, (state, now) => {
        const current = find(state, a.definitionId, a.expectedVersion);
        if (current.kind !== "team") deny();
        for (const agentId of remove) if (!current.members.some(m => m.agentId === agentId)) deny();
        const placed: TeamDefinitionMember[] = add.map(agentId => {
          // Only a published agent from this same library can be placed.
          const agent = state.items.find(item => item.kind === "agent" && item.definitionId === agentId);
          if (!agent || agent.kind !== "agent" || agent.publishedVersion === null ||
              current.members.some(m => m.agentId === agentId)) deny();
          return { agentId, roleId: agent.roleId, isHuman: false, teamRole: "member", groups: [],
            requiresConsent: agent.roleId === "Work Coach" };
        });
        const members = [...current.members.filter(m => !remove.has(m.agentId)).map(m=>{
          if(!m.reportsTo || !remove.has(m.reportsTo))return m;
          const {reportsTo:_removed,...rest}=m;
          return rest;
        }), ...placed];
        // When the AI leader leaves, the user leads. No other AI is promoted automatically.
        const leaderLeft = current.leaderMode === "ai_leader" && !!current.leaderAgentId && remove.has(current.leaderAgentId);
        const next: TeamDefinition = { ...current, members, version: current.version + 1, status: "Draft", updatedAt: now,
          ...(leaderLeft ? { leaderMode: "user_leader" as const, leaderAgentId: null } : {}) };
        checkTeam(next);
        return advance(state, current, next);
      });
    }
    case "studio.groups": {
      const a = z.strictObject({ ...target, groups: z.array(groupInput).max(15) }).parse(fields);
      return host.changeDefinitions(scope, (state, now) => {
        const current = find(state, a.definitionId, a.expectedVersion);
        if (current.kind !== "team") deny();
        const names = a.groups.map(group => normalizeDefinitionName(cleanDisplayName(group.name)));
        if (new Set(names).size !== names.length) throw Error("DUPLICATE_NAME");
        const memberIds = new Set(current.members.map(m => m.agentId));
        if (a.groups.some(group => group.members.some(agentId => !memberIds.has(agentId)))) deny();
        const groups: TeamGroupDefinition[] = a.groups.map((group, i) => ({ groupId: `group-${i + 1}`,
          name: cleanDisplayName(group.name), roleDescription: group.roleDescription || undefined, parentGroupId: null, subLeaderId: null }));
        const members = current.members.map(member => ({ ...member,
          groups: groups.filter((_, i) => a.groups[i]!.members.includes(member.agentId)).map(group => group.groupId) }));
        const next: TeamDefinition = { ...current, groups, members, version: current.version + 1, status: "Draft", updatedAt: now };
        checkTeam(next);
        return advance(state, current, next);
      });
    }
    case "studio.export": {
      const a = z.strictObject({ definitionId: id }).parse(fields);
      const state = await host.definitionState(scope);
      const source = find(state, a.definitionId);
      // Members that are agents saved in this library are left out: their IDs are private to it.
      const portable = source.kind === "team" ? withoutLocalAgents(source, state) : source;
      const content = exportDefinitionJson(portable as unknown as Record<string, unknown>);
      if (CREDENTIAL_TEXT.test(content)) deny();
      return { fileName: `${source.normalizedName.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || source.kind}.docket.json`, content };
    }
    case "studio.import": {
      const a = z.strictObject({ content: z.string().min(2).max(40000), name: id.optional() }).parse(fields);
      if (CREDENTIAL_TEXT.test(a.content)) deny();
      let parsed: unknown;
      try { parsed = JSON.parse(a.content); } catch { deny(); }
      const header = z.looseObject({ schemaVersion: z.literal(PORTABLE_SCHEMA), kind: z.enum(["agent", "team"]) }).safeParse(parsed);
      if (!header.success) deny();
      return host.changeDefinitions(scope, (state, now) => {
        // A project has one shared team. It is created from a template, not from a file.
        if (scope.scopeType === "shared" && header.data.kind === "team") deny();
        const seq = state.seq + 1;
        const base = importDefinitionJson(a.content, { newName: a.name, targetScope: scope,
          definitionId: `${header.data.kind}-${seq}`, nowIso: now });
        let created: StoredDefinition;
        if (base.kind === "agent") {
          const role = ROLES_BY_ID.get(base.roleId);
          // A file cannot grant anything: permissions come from the role and autonomy is never above the default.
          created = { ...base, permissionPreset: role?.defaultPermissionPreset ?? "Read Only",
            autonomyLevel: base.autonomyLevel === "A" ? "A" : "B",
            skills: [...new Set(base.skills)].filter(skill => BASE_SKILLS_BY_NAME.has(skill)).slice(0, MAX_SKILLS_PER_AGENT),
            goal: base.goal.slice(0, 4000), instructions: base.instructions.slice(0, 8000) };
        } else {
          // A file decides who is in the team and how it is grouped, nothing else. Consent rules come from
          // each member's role, the leader's authority is the default, and procedures written into the file are dropped.
          const team = withoutLocalAgents({ ...base, purpose: base.purpose.slice(0, 4000) }, state);
          if (team.groups.length > 15) deny();
          created = { ...team, leaderPreset: DEFAULT_LEADER_PRESET, extraProcedures: [],
            members: team.members.map(member => ({ ...member, requiresConsent: member.roleId === "Work Coach" })) };
          checkTeam(created);
        }
        if (nameTaken(state, created.kind, created.normalizedName)) throw Error("DUPLICATE_NAME");
        return { state: { ...state, seq, items: [...state.items, created] }, result: created };
      });
    }
    case "studio.remove": {
      const a = z.strictObject(target).parse(fields);
      const active = (await host.deployments.listDeployments(actor, scope)).map(row => row.deployment).filter(d => d.status === "Active");
      // Memory goes first. If a later step fails, no private text is left behind for an agent that is gone.
      const before = find(await host.definitionState(scope), a.definitionId, a.expectedVersion);
      const blocked = before.kind === "team"
        ? active.some(d => d.teamDefinitionId === before.definitionId)
        : active.some(d => d.members.some(m => m.agentId === before.definitionId)) ||
          (await host.listDefinitions(scope)).some(item => item.kind === "team" && (item.leaderAgentId === before.definitionId ||
            item.members.some(m => m.agentId === before.definitionId)));
      if (blocked) deny();
      if (before.kind === "agent" && scope.scopeType === "personal")
        await host.knowledgeMemory.forgetAgent(scope, before.definitionId);
      await host.changeDefinitions(scope, state => {
        const current = find(state, a.definitionId, a.expectedVersion);
        const inUse = current.kind === "team"
          ? active.some(d => d.teamDefinitionId === current.definitionId)
          : active.some(d => d.members.some(m => m.agentId === current.definitionId)) ||
            state.items.some(item => item.kind === "team" && (item.leaderAgentId === current.definitionId ||
              item.members.some(m => m.agentId === current.definitionId)));
        if (inUse) deny();
        const versions = { ...state.versions };
        delete versions[current.definitionId];
        return { state: { ...state, versions, items: state.items.filter(item => item.definitionId !== current.definitionId),
          // The saved copy in an old request receipt goes too.
          receipts: state.receipts?.filter(receipt => receipt.result.definitionId !== current.definitionId) }, result: current };
      });
      return null;
    }
    default: {
      const a = z.strictObject({ deploymentId: id, expectedVersion }).parse(fields);
      const row = (await host.deployments.listDeployments(actor, scope)).find(r => r.deployment.deploymentId === a.deploymentId &&
        r.deployment.deploymentVersion === a.expectedVersion && r.deployment.status === "Active");
      if (!row) deny();
      const previous = row.deployment;
      const team = (await host.listDefinitions(scope)).find(d => d.definitionId === previous.teamDefinitionId);
      // Only a published version that differs from the running one is deployed.
      if (!team || team.kind !== "team" || team.status !== "Active" || team.publishedVersion !== team.version ||
          team.version === previous.definitionVersion) deny();
      for (const projectId of previous.connectedProjectIds) if (!await browse(projectId)) deny();
      return (await host.deployments.redeploy(actor, scope, team, previous.deploymentId,
        // The people already in the team keep their channel grants. Leadership follows the published team.
        { overrides: { projectIds: [...previous.connectedProjectIds] }, humans: row.humans,
          expectedPreviousVersion: a.expectedVersion })).deployment;
    }
  }
}
