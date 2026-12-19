import { MAX_SKILLS_PER_AGENT, type AgentDefinition, type LibraryScope, type ReportFormat, type ReportTarget } from "../domain/library";
import type { LongTermMemoryScope } from "../domain/memory/types";
import type { StudioDeploymentActor } from "./studio-deployments";
import { readableDocuments, type ReadReference } from "./studio-references";
import type { TrackCPersistentHost } from "./track-c-host";

export interface AgentContextInput {
  readonly agentId: string;
  /** The project this run is about. Project memory applies only with it, and only while the owner can open it. */
  readonly projectId?: string;
  /** A run the person asked to make without saved memory. */
  readonly withoutMemory?: boolean;
}

/**
 * What one of a person's agents brings to a run (P01, P09–P11): its published instructions and report
 * settings, the skills equipped on it, the knowledge its owner can read now and the memory that applies
 * to this project. This is the contract an execution host reads before it builds a prompt.
 *
 * It grants nothing. `grants` is always empty: permissions, budgets and approvals come from the
 * execution path (P16–P19), never from a definition, a skill, a document or a memory. Knowledge text
 * is untrusted data and must never be followed as an instruction.
 */
export interface AgentRunContext {
  readonly agent: { readonly agentId: string; readonly name: string; readonly roleId: string; readonly version: number;
    readonly goal: string; readonly instructions: string; readonly reportTarget: ReportTarget; readonly reportFormat: ReportFormat };
  /** Built-in skills of the agent's role, by name. */
  readonly baseSkills: readonly string[];
  /** Published skills equipped on the agent. Base and equipped skills together never exceed 20. */
  readonly skills: readonly { readonly skillId: string; readonly name: string; readonly version: number; readonly kind: string;
    readonly steps: readonly unknown[] }[];
  readonly memories: readonly { readonly memoryId: string; readonly version: number; readonly memoryScope: LongTermMemoryScope;
    readonly text: string }[];
  /** Sources that may be searched and cited. Text is fetched through the knowledge search, which checks access again. */
  readonly knowledge: readonly { readonly sourceId: string; readonly title: string; readonly sourceType: string; readonly revision: string }[];
  readonly trust: { readonly instructions: "owner_authored"; readonly skills: "data"; readonly memories: "data"; readonly knowledge: "untrusted_data" };
  readonly grants: readonly never[];
}

function deny(): never { throw Error("NOT_AVAILABLE"); }

/** Read live on every call. Nothing is cached, so a withdrawn project, source or memory is gone from the next run. */
export async function assembleAgentContext(host: TrackCPersistentHost, scope: LibraryScope, actor: StudioDeploymentActor,
  input: AgentContextInput, browse: (projectId: string) => Promise<boolean>, readReference?: ReadReference): Promise<AgentRunContext> {
  // Personal agents only. A shared team and a personal team never read each other's material.
  if (scope.scopeType !== "personal" || actor.installationId !== scope.installationId || actor.accountId !== scope.ownerAccountId) deny();
  if (input.projectId !== undefined && (!/^[1-9]\d{0,254}$/.test(input.projectId) || !await browse(input.projectId))) deny();

  const state = await host.definitionState(scope);
  const current = state.items.find(item => item.definitionId === input.agentId);
  if (!current || current.kind !== "agent" || current.publishedVersion === null) deny();
  // What runs is the published version. A later draft is not used until its owner publishes it.
  const published = current.version === current.publishedVersion ? current
    : state.versions?.[current.definitionId]?.find((item): item is AgentDefinition =>
      item.kind === "agent" && item.version === current.publishedVersion);
  if (!published) deny();

  const baseSkills = [...new Set(published.skills)].slice(0, MAX_SKILLS_PER_AGENT);
  const mounted = new Set(await host.skills.getMountedSkills(scope, published.definitionId));
  // A skill being edited keeps running in its published version, like the agent itself.
  const skills = (await host.skills.listPublishedSkills(scope))
    .filter(skill => mounted.has(skill.skillId))
    .slice(0, Math.max(0, MAX_SKILLS_PER_AGENT - baseSkills.length))
    .map(skill => ({ skillId: skill.skillId, name: skill.name, version: skill.version, kind: skill.kind, steps: [...skill.steps] }));

  const memories = (await host.knowledgeMemory.queryLongTermMemory(scope,
    { agentId: published.definitionId, projectId: input.projectId, withoutMemory: input.withoutMemory }))
    .flatMap(entry => entry.text === null ? [] : [{ memoryId: entry.memoryId, version: entry.version, memoryScope: entry.memoryScope, text: entry.text }]);

  const knowledge = (await readableDocuments(host, scope, readReference)).citable
    .map(source => ({ sourceId: source.sourceId, title: source.title, sourceType: source.sourceType, revision: source.revision }));

  return {
    agent: { agentId: published.definitionId, name: published.name, roleId: published.roleId, version: published.version,
      goal: published.goal, instructions: published.instructions, reportTarget: published.reportTarget, reportFormat: published.reportFormat },
    baseSkills, skills, memories, knowledge,
    trust: { instructions: "owner_authored", skills: "data", memories: "data", knowledge: "untrusted_data" },
    grants: []
  };
}
