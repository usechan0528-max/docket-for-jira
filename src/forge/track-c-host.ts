import { parseIdentity } from "../domain/access.js";
import type { ApprovalStore as ApprovalStorePort } from "../domain/approvals/types.js";
import type { PersonalTask } from "../domain/workspace/types.js";
import type { DerivedLedger } from "../domain/workspace/ports.js";
import {
  DefinitionLibrary,
  RELEASE_REVIEW_TEAM_PRESET,
  type LibraryScope,
  type StoredDefinition,
  type TeamDefinition
} from "../domain/library/index.js";
import {
  previewDeployment,
  type PlaygroundPreviewResult
} from "../domain/playground/index.js";
import {
  previewReleasePresetInPlayground,
  toStudioReleaseTeamDefinition
} from "../domain/playground/releasePresetCompat.js";
import { validateSkill } from "../domain/skills/index.js";
import { SLASH_COMMANDS, type OverviewViewModel } from "../domain/overview/index.js";
import type { KnowledgeSourceType } from "../domain/knowledge/types.js";
import type { RevisionStore, Scope } from "./storage.js";
import type { ProjectReviewService } from "./project/surfaces.js";
import { StudioDeploymentStore, type StudioDeploymentActor } from "./studio-deployments.js";
import { StudioSkillStore } from "./studio-skills.js";
import { StudioKnowledgeMemoryStore } from "./studio-knowledge-memory.js";
import { StudioWorkspaceDataStore } from "./studio-workspace-data.js";

const DEFINITIONS_RESOURCE = "studio:definitions-v2";

function toStorageScope(scope: LibraryScope): Scope {
  if (scope.scopeType === "personal") {
    return { installationId: scope.installationId, area: "personal", ownerId: scope.ownerAccountId };
  }
  return { installationId: scope.installationId, area: "project", projectId: scope.projectId };
}

interface PersistedDefinitionCollection {
  items: StoredDefinition[];
  seq: number;
}

export interface TrackCHostPorts {
  readonly isProjectMember?: (accountId: string, projectId: string) => Promise<boolean>;
  readonly isProjectAdmin?: (accountId: string, projectId: string) => Promise<boolean>;
  readonly hasResourceAccess?: (accountId: string, resourceId: string) => boolean;
  readonly loadPersonalTasks?: (accountId: string) => Promise<readonly PersonalTask[]>;
  readonly approvalStore?: ApprovalStorePort;
  readonly reviewService?: ProjectReviewService;
  readonly derivedLedger?: DerivedLedger;
}

/**
 * Unified persistent Round 2 Track C host backed entirely by Track A's RevisionStore.
 * Ready for Track A to mount in src/index.ts / src/forge/studio-host.ts with zero memory-only state.
 */
export class TrackCPersistentHost {
  readonly deployments: StudioDeploymentStore;
  readonly skills: StudioSkillStore;
  readonly knowledgeMemory: StudioKnowledgeMemoryStore;
  readonly workspaceData: StudioWorkspaceDataStore;

  private readonly revisions: RevisionStore;
  private readonly ports: TrackCHostPorts;
  private readonly nowMs: () => number;

  constructor(
    revisions: RevisionStore,
    options?: { readonly ports?: TrackCHostPorts; readonly nowMs?: () => number }
  ) {
    this.revisions = revisions;
    this.ports = options?.ports ?? {};
    this.nowMs = options?.nowMs ?? (() => Date.now());
    const nowIso = () => new Date(this.nowMs()).toISOString();
    this.deployments = new StudioDeploymentStore(revisions, { now: nowIso });
    this.skills = new StudioSkillStore(revisions, { nowMs: this.nowMs });
    this.knowledgeMemory = new StudioKnowledgeMemoryStore(revisions, { nowMs: this.nowMs });
    this.workspaceData = new StudioWorkspaceDataStore(revisions, { nowMs: this.nowMs });
  }

  async resolveCaller(
    forgeContext: unknown,
    scopeType: "personal" | "shared",
    projectId?: string,
    requireAdmin = false
  ): Promise<{ scope: LibraryScope; actor: StudioDeploymentActor } | null> {
    const identity = parseIdentity(forgeContext);
    if (!identity) return null;

    if (scopeType === "personal") {
      return {
        scope: {
          installationId: identity.installationId,
          scopeType: "personal",
          ownerAccountId: identity.accountId
        },
        actor: {
          installationId: identity.installationId,
          accountId: identity.accountId
        }
      };
    }

    if (!projectId?.trim()) return null;
    const isMember = this.ports.isProjectMember
      ? await this.ports.isProjectMember(identity.accountId, projectId)
      : false;
    if (!isMember) return null;
    const isAdmin = this.ports.isProjectAdmin
      ? await this.ports.isProjectAdmin(identity.accountId, projectId)
      : false;
    if (requireAdmin && !isAdmin) return null;

    return {
      scope: {
        installationId: identity.installationId,
        scopeType: "shared",
        projectId: projectId.trim()
      },
      actor: {
        installationId: identity.installationId,
        accountId: identity.accountId,
        canManageProject: isAdmin
      }
    };
  }

  async listDefinitions(scope: LibraryScope): Promise<readonly StoredDefinition[]> {
    const row = await this.revisions.read<PersistedDefinitionCollection>(
      toStorageScope(scope),
      DEFINITIONS_RESOURCE
    );
    return row?.value.items ?? [];
  }

  async saveDefinition(
    scope: LibraryScope,
    input: {
      readonly kind: "agent" | "team";
      readonly name: string;
      readonly roleOrTemplateId: string;
      readonly goal?: string;
      readonly instructions?: string;
    }
  ): Promise<StoredDefinition> {
    const nowIso = () => new Date(this.nowMs()).toISOString();
    return this.revisions.transition<PersistedDefinitionCollection, StoredDefinition>(
      toStorageScope(scope),
      DEFINITIONS_RESOURCE,
      { items: [], seq: 0 },
      (state) => {
        const lib = new DefinitionLibrary({ now: nowIso });
        // Rehydrate uniqueness index from persisted definitions
        const normalizedTarget = input.name.trim().replace(/\s+/g, " ").toLowerCase();
        if (state.items.some((item) => item.kind === input.kind && item.normalizedName === normalizedTarget)) {
          throw new Error(`DUPLICATE_NAME: A ${input.kind} named '${normalizedTarget}' already exists.`);
        }
        if (scope.scopeType === "shared" && input.kind === "team" && state.items.some((i) => i.kind === "team")) {
          throw new Error("SHARED_TEAM_ALREADY_EXISTS: Project already has a shared AI team.");
        }

        const nextSeq = state.seq + 1;
        let created: StoredDefinition;
        if (input.kind === "agent") {
          const base = lib.createAgentFromTemplate(scope, {
            roleId: input.roleOrTemplateId as "PM",
            name: input.name,
            goal: input.goal,
            instructions: input.instructions
          });
          created = { ...base, definitionId: `agent-${nextSeq}` };
        } else if (
          input.roleOrTemplateId === "release-review-preset" ||
          input.roleOrTemplateId === RELEASE_REVIEW_TEAM_PRESET.id
        ) {
          const presetDef = toStudioReleaseTeamDefinition(scope, {
            definitionId: `team-${nextSeq}`,
            name: input.name,
            purpose: input.goal,
            now: nowIso()
          });
          created = { ...presetDef, status: "Draft", publishedVersion: null };
        } else {
          const base = lib.createTeamFromTemplate(scope, {
            templateId: input.roleOrTemplateId,
            name: input.name,
            purpose: input.goal
          });
          created = { ...base, definitionId: `team-${nextSeq}` };
        }

        return {
          state: { seq: nextSeq, items: [...state.items, created] },
          result: created
        };
      }
    );
  }

  async publishDefinition(
    scope: LibraryScope,
    definitionId: string,
    expectedVersion: number
  ): Promise<StoredDefinition> {
    const now = new Date(this.nowMs()).toISOString();
    return this.revisions.transition<PersistedDefinitionCollection, StoredDefinition>(
      toStorageScope(scope),
      DEFINITIONS_RESOURCE,
      { items: [], seq: 0 },
      (state) => {
        const current = state.items.find((i) => i.definitionId === definitionId);
        if (!current) throw new Error("NOT_AVAILABLE");
        if (current.version !== expectedVersion) throw new Error("VERSION_CONFLICT");
        const published: StoredDefinition = {
          ...current,
          status: "Active",
          publishedVersion: current.version,
          updatedAt: now
        };
        return {
          state: {
            ...state,
            items: state.items.map((i) => (i.definitionId === definitionId ? published : i))
          },
          result: published
        };
      }
    );
  }

  async previewDefinition(
    scope: LibraryScope,
    definitionId: string,
    prompt: string
  ): Promise<PlaygroundPreviewResult> {
    const items = await this.listDefinitions(scope);
    const def = items.find((i) => i.definitionId === definitionId);
    if (!def) throw new Error("NOT_AVAILABLE");
    if (
      def.kind === "team" &&
      (def.templateId === "release-review-preset" || def.templateId === RELEASE_REVIEW_TEAM_PRESET.id)
    ) {
      return previewReleasePresetInPlayground(def as TeamDefinition, { prompt }, { useRealModel: false });
    }
    return previewDeployment(def, { prompt }, { useRealModel: false });
  }

  async connectKnowledgeText(
    scope: LibraryScope,
    input: {
      readonly title: string;
      readonly sourceType: string;
      readonly referenceMode: "Live" | "Pinned";
      readonly content: string;
    }
  ) {
    const sourceId = `doc-${input.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${this.nowMs()}`;
    return this.knowledgeMemory.connectDocument(scope, {
      sourceId,
      sourceType: input.sourceType as KnowledgeSourceType,
      title: input.title,
      referenceMode: input.referenceMode,
      revision: "rev-1",
      projectId: scope.scopeType === "shared" ? scope.projectId : undefined,
      content: input.content
    });
  }

  async getLiveOverview(
    actor: StudioDeploymentActor,
    scope: LibraryScope
  ): Promise<OverviewViewModel> {
    const hasAccess = (resId: string) =>
      this.ports.hasResourceAccess ? this.ports.hasResourceAccess(actor.accountId, resId) : true;

    if (scope.scopeType === "shared") {
      if (!this.ports.reviewService) {
        const prefs = await this.workspaceData.getPreferences({
          installationId: scope.installationId,
          scopeType: "personal",
          ownerAccountId: actor.accountId
        });
        return {
          viewKind: "project_ai_team",
          scope,
          density: prefs.density,
          navigationLinks: [
            { id: "overview", label: "Overview", route: `/project/${scope.projectId}` }
          ],
          widgets: [],
          commands: SLASH_COMMANDS
        };
      }
      const prefs = await this.workspaceData.getPreferences({
        installationId: scope.installationId,
        scopeType: "personal",
        ownerAccountId: actor.accountId
      });
      return this.workspaceData.buildLiveProjectOverview(
        scope,
        actor.accountId,
        prefs,
        this.ports.reviewService
      );
    }

    const [tasks, deployments] = await Promise.all([
      this.ports.loadPersonalTasks ? this.ports.loadPersonalTasks(actor.accountId) : Promise.resolve([]),
      this.deployments.listDeployments(actor, scope)
    ]);

    return this.workspaceData.buildLivePersonalOverview(
      scope,
      { accountId: actor.accountId, hasResourceAccess: hasAccess },
      {
        personalTasks: tasks,
        teamDeployments: deployments.map((r) => r.deployment),
        approvalStore: this.ports.approvalStore,
        reviewService: this.ports.reviewService
      }
    );
  }

  validateSkillDefinition(definition: Record<string, unknown>) {
    return validateSkill(definition as unknown as Parameters<typeof validateSkill>[0]);
  }
}
