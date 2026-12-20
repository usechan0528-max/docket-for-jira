import { teamPlan, buildRoster } from "./studio-team-plan";
import { agentSkills } from "./studio-base-skills";
import { z } from "zod";
import { parseIdentity } from "../domain/access.js";
import { DefinitionLibrary, LibraryDomainError, type LibraryScope } from "../domain/library/index.js";
import { DeploymentManager, DeploymentDomainError } from "../domain/deployments/index.js";
import { previewDeployment } from "../domain/playground/index.js";
import {
  SkillRegistry,
  SkillDomainError,
  validateSkill,
  extractSkillFromCompletedTask,
  exportSkillToJson,
  exportSkillToMarkdown,
  importSkillFromJson,
  importSkillFromMarkdown
} from "../domain/skills/index.js";
import { KnowledgeIndex } from "../domain/knowledge/index.js";
import { MemoryManager, MemoryDomainError } from "../domain/memory/index.js";
import { computeInsights, type WorkSampleItem } from "../domain/insights/index.js";
import {
  WorkCoachEngine,
  planCoaching,
  exportCoachReport,
  type CoachingGoal,
  type CoachingMode
} from "../domain/coach/index.js";
import {
  WorkspacePreferencesStore,
  buildOverview,
  type OverviewDataInput
} from "../domain/overview/index.js";

export type ApiErrorCode =
  | "INVALID_INPUT"
  | "NOT_AVAILABLE"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "DUPLICATE_NAME"
  | "LIMIT_REACHED"
  | "APPROVAL_REQUIRED"
  | "BUDGET_HELD"
  | "STOPPED"
  | "SOURCE_INCOMPLETE";

export type ResolverResponse<T> =
  | { readonly ok: true; readonly requestId: string; readonly data: T }
  | {
      readonly ok: false;
      readonly requestId: string;
      readonly code: ApiErrorCode;
      readonly retryable: boolean;
      readonly safeMessage: string;
    };

const idSchema = z.string().trim().min(1).max(255);

const mutationEnvelope = z.object({
  requestId: idSchema,
  idempotencyKey: idSchema.optional(),
  expectedVersion: z.number().int().nonnegative().optional()
});

function fail(requestId: string, code: ApiErrorCode, safeMessage: string, retryable = false): ResolverResponse<never> {
  return { ok: false, requestId, code, retryable, safeMessage };
}

function mapDomainError(requestId: string, err: unknown): ResolverResponse<never> {
  if (err instanceof LibraryDomainError || err instanceof DeploymentDomainError || err instanceof SkillDomainError || err instanceof MemoryDomainError) {
    if (err.code === "VERSION_CONFLICT") {
      return fail(requestId, "VERSION_CONFLICT", "Definition version changed. Refresh and try again.");
    }
    if (err.code === "NOT_AVAILABLE") {
      return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
    }
    return fail(requestId, "INVALID_INPUT", err.message);
  }
  return fail(requestId, "INVALID_INPUT", "Request could not be completed.");
}

export interface StudioResolverHostPorts {
  readonly isProjectMember?: (accountId: string, projectId: string) => Promise<boolean>;
  readonly isProjectAdmin?: (accountId: string, projectId: string) => Promise<boolean>;
  readonly hasResourceAccess?: (accountId: string, resourceId: string) => boolean;
  readonly loadWorkSamples?: (accountId: string) => readonly WorkSampleItem[];
  readonly loadOverviewData?: (accountId: string, scope: LibraryScope) => OverviewDataInput;
}

/**
 * Authoritative Forge Resolver facade for all Track C API contracts:
 * studio.*, skills.*, knowledge.*, memory.*, insights.*, overview.*
 * Enforces server-verified Forge identity, Zod schemas, idempotency replay/conflict checks,
 * and canonical error envelopes without trusting client-supplied ownership claims.
 */
export class StudioResolverService {
  readonly library: DefinitionLibrary;
  readonly deployments: DeploymentManager;
  readonly skills: SkillRegistry;
  readonly knowledge: KnowledgeIndex;
  readonly memory: MemoryManager;
  readonly coach: WorkCoachEngine;
  readonly preferences: WorkspacePreferencesStore;

  private readonly consents = new Map<string, { active: boolean; version: number }>();
  private readonly idempotencyCache = new Map<string, { payloadHash: string; response: ResolverResponse<unknown> }>();
  private readonly ports: StudioResolverHostPorts;
  private readonly nowMs: () => number;

  constructor(options?: { readonly ports?: StudioResolverHostPorts; readonly nowMs?: () => number }) {
    this.nowMs = options?.nowMs ?? (() => Date.now());
    const nowIso = () => new Date(this.nowMs()).toISOString();
    this.library = new DefinitionLibrary({ now: nowIso });
    this.deployments = new DeploymentManager({ now: nowIso });
    this.skills = new SkillRegistry({ now: nowIso });
    this.knowledge = new KnowledgeIndex({ now: nowIso });
    this.memory = new MemoryManager({ nowMs: this.nowMs });
    this.coach = new WorkCoachEngine({ now: nowIso });
    this.preferences = new WorkspacePreferencesStore();
    this.ports = options?.ports ?? {};
  }

  private async resolveScope(
    forgeContext: unknown,
    scopeType: "personal" | "shared",
    projectId?: string,
    requireAdmin = false
  ): Promise<{ scope: LibraryScope; accountId: string } | null> {
    const identity = parseIdentity(forgeContext);
    if (!identity) return null;

    if (scopeType === "personal") {
      return {
        accountId: identity.accountId,
        scope: {
          installationId: identity.installationId,
          scopeType: "personal",
          ownerAccountId: identity.accountId
        }
      };
    }

    if (!projectId || !projectId.trim()) return null;
    const member = this.ports.isProjectMember
      ? await this.ports.isProjectMember(identity.accountId, projectId)
      : false;
    if (!member) return null;
    if (requireAdmin) {
      const admin = this.ports.isProjectAdmin
        ? await this.ports.isProjectAdmin(identity.accountId, projectId)
        : false;
      if (!admin) return null;
    }

    return {
      accountId: identity.accountId,
      scope: {
        installationId: identity.installationId,
        scopeType: "shared",
        projectId: projectId.trim()
      }
    };
  }

  private runIdempotent<T>(
    scopeId: string,
    requestId: string,
    idempotencyKey: string | undefined,
    payload: unknown,
    execute: () => ResolverResponse<T>
  ): ResolverResponse<T> {
    if (!idempotencyKey) {
      return execute();
    }
    const cacheKey = `${scopeId}:${idempotencyKey}`;
    const payloadHash = JSON.stringify(payload);
    const existing = this.idempotencyCache.get(cacheKey);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        return fail(requestId, "IDEMPOTENCY_CONFLICT", "Idempotency key reused with a different payload.");
      }
      return existing.response as ResolverResponse<T>;
    }
    const response = execute();
    if (response.ok) {
      this.idempotencyCache.set(cacheKey, { payloadHash, response });
    }
    return response;
  }

  async invoke(
    resolverName: string,
    forgeContext: unknown,
    rawPayload: unknown
  ): Promise<ResolverResponse<unknown>> {
    const reqObj = rawPayload && typeof rawPayload === "object" ? (rawPayload as Record<string, unknown>) : {};
    const requestId = typeof reqObj["requestId"] === "string" && reqObj["requestId"].trim()
      ? reqObj["requestId"].trim()
      : "req-unknown";

    try {
      switch (resolverName) {
        case "studio.list": {
          const parsed = z
            .object({
              requestId: idSchema,
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional(),
              kind: z.enum(["agent", "team"]).optional()
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid list parameters.");
          const resolved = await this.resolveScope(forgeContext, parsed.data.scopeType, parsed.data.projectId);
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          return {
            ok: true,
            requestId: parsed.data.requestId,
            data: { items: this.library.listDefinitions(resolved.scope, parsed.data.kind) }
          };
        }

        case "studio.save": {
          const parsed = mutationEnvelope
            .extend({
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional(),
              kind: z.enum(["agent", "team"]),
              roleId: idSchema.optional(),
              templateId: idSchema.optional(),
              name: idSchema,
              goal: z.string().max(4000).optional(),
              plan:teamPlan.optional(), instructions: z.string().trim().max(8000).optional(), skills: agentSkills.optional()
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid definition payload.");
          const resolved = await this.resolveScope(
            forgeContext,
            parsed.data.scopeType,
            parsed.data.projectId,
            parsed.data.scopeType === "shared"
          );
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          return this.runIdempotent(
            `${resolved.accountId}:${resolverName}`,
            parsed.data.requestId,
            parsed.data.idempotencyKey,
            parsed.data,
            () => {
              const def =
                parsed.data.kind === "agent"
                  ? this.library.createAgentFromTemplate(resolved.scope, {
                      roleId: (parsed.data.roleId ?? "PM") as "PM",
                      name: parsed.data.name,
                      goal: parsed.data.goal,
                      instructions: parsed.data.instructions, ...(parsed.data.skills?{skills:parsed.data.skills}:{})
                    })
                  : parsed.data.plan ? this.library.createTeamBlank(resolved.scope,{
                      name:parsed.data.name,purpose:parsed.data.goal ?? "",
                      ...buildRoster(parsed.data.plan,this.library.listDefinitions(resolved.scope),parsed.data.requestId)
                    })
                  : this.library.createTeamFromTemplate(resolved.scope, {
                      templateId: parsed.data.templateId ?? "TEAM-02",
                      name: parsed.data.name,
                      purpose: parsed.data.goal
                    });
              return { ok: true, requestId: parsed.data.requestId, data: def };
            }
          );
        }

        case "studio.publish": {
          const parsed = mutationEnvelope
            .extend({
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional(),
              definitionId: idSchema,
              expectedVersion: z.number().int().positive()
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid publish payload.");
          const resolved = await this.resolveScope(
            forgeContext,
            parsed.data.scopeType,
            parsed.data.projectId,
            parsed.data.scopeType === "shared"
          );
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const pub = this.library.publishDefinition(
            resolved.scope,
            parsed.data.definitionId,
            parsed.data.expectedVersion
          );
          return { ok: true, requestId: parsed.data.requestId, data: pub };
        }

        case "studio.deploy": {
          const parsed = mutationEnvelope
            .extend({
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional(),
              teamDefinitionId: idSchema,
              projectIds: z.array(idSchema).default([])
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid deploy payload.");
          const resolved = await this.resolveScope(
            forgeContext,
            parsed.data.scopeType,
            parsed.data.projectId,
            parsed.data.scopeType === "shared"
          );
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const def = this.library.getLatest(resolved.scope, parsed.data.teamDefinitionId);
          if (def.kind !== "team") return fail(requestId, "INVALID_INPUT", "Target definition is not a team.");
          const dep = this.deployments.deployTeam(def, resolved.scope, {
            projectIds: parsed.data.projectIds
          });
          return { ok: true, requestId: parsed.data.requestId, data: dep };
        }

        case "studio.preview": {
          const parsed = z
            .object({
              requestId: idSchema,
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional(),
              definitionId: idSchema,
              prompt: z.string().trim().min(1).max(4000)
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid preview payload.");
          const resolved = await this.resolveScope(forgeContext, parsed.data.scopeType, parsed.data.projectId);
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const def = this.library.getLatest(resolved.scope, parsed.data.definitionId);
          const preview = await previewDeployment(def, { prompt: parsed.data.prompt }, { useRealModel: false });
          return { ok: true, requestId: parsed.data.requestId, data: preview };
        }

        case "skills.validate": {
          const parsed = z
            .object({
              requestId: idSchema,
              definition: z.any()
            })
            .safeParse(rawPayload);
          if (!parsed.success || !parsed.data.definition) return fail(requestId, "INVALID_INPUT", "Invalid skill.");
          const identity = parseIdentity(forgeContext);
          if (!identity) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const result = validateSkill(parsed.data.definition);
          return { ok: true, requestId: parsed.data.requestId, data: result };
        }

        case "skills.extract": {
          const parsed = z
            .object({
              requestId: idSchema,
              taskId: idSchema,
              title: idSchema,
              projectKey: z.string().optional(),
              dateRange: z.string().optional(),
              ownerName: z.string().optional(),
              steps: z.array(z.object({ type: z.any(), label: z.string().min(1) })).min(1)
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid extraction payload.");
          const identity = parseIdentity(forgeContext);
          if (!identity) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const draft = extractSkillFromCompletedTask(parsed.data);
          return { ok: true, requestId: parsed.data.requestId, data: draft };
        }

        case "skills.exchange": {
          const parsed = z
            .object({
              requestId: idSchema,
              mode: z.enum(["export_json", "export_md", "import_json", "import_md"]),
              content: z.string().optional(),
              skill: z.any().optional()
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid exchange payload.");
          const resolved = await this.resolveScope(forgeContext, "personal");
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          if (parsed.data.mode === "export_json") {
            return { ok: true, requestId: parsed.data.requestId, data: { json: exportSkillToJson(parsed.data.skill ?? {}) } };
          }
          if (parsed.data.mode === "export_md") {
            return { ok: true, requestId: parsed.data.requestId, data: { markdown: exportSkillToMarkdown(parsed.data.skill) } };
          }
          if (parsed.data.mode === "import_json") {
            return {
              ok: true,
              requestId: parsed.data.requestId,
              data: importSkillFromJson(parsed.data.content ?? "", resolved.scope)
            };
          }
          return {
            ok: true,
            requestId: parsed.data.requestId,
            data: importSkillFromMarkdown(parsed.data.content ?? "", resolved.scope)
          };
        }

        case "knowledge.connect": {
          const parsed = z
            .object({
              requestId: idSchema,
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional(),
              source: z.any()
            })
            .safeParse(rawPayload);
          if (!parsed.success || !parsed.data.source) return fail(requestId, "INVALID_INPUT", "Invalid knowledge source.");
          const resolved = await this.resolveScope(
            forgeContext,
            parsed.data.scopeType,
            parsed.data.projectId,
            parsed.data.scopeType === "shared"
          );
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const connected = this.knowledge.connectSource(resolved.scope, parsed.data.source);
          return { ok: true, requestId: parsed.data.requestId, data: connected };
        }

        case "knowledge.search": {
          const parsed = z
            .object({
              requestId: idSchema,
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional(),
              keywords: z.array(z.string()).default([])
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid search query.");
          const resolved = await this.resolveScope(forgeContext, parsed.data.scopeType, parsed.data.projectId);
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const result = await this.knowledge.retrieve(resolved.scope, {
            keywords: parsed.data.keywords,
            hasSourceAccess: (sourceId) =>
              this.ports.hasResourceAccess ? this.ports.hasResourceAccess(resolved.accountId, sourceId) : true
          });
          return { ok: true, requestId: parsed.data.requestId, data: result };
        }

        case "knowledge.disconnect": {
          const parsed = z
            .object({
              requestId: idSchema,
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional(),
              sourceId: idSchema,
              revoke: z.boolean().default(false)
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid disconnect request.");
          const resolved = await this.resolveScope(
            forgeContext,
            parsed.data.scopeType,
            parsed.data.projectId,
            parsed.data.scopeType === "shared"
          );
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          if (parsed.data.revoke) {
            this.knowledge.revokeSourceAccess(resolved.scope, parsed.data.sourceId);
          } else {
            this.knowledge.disconnectSource(resolved.scope, parsed.data.sourceId);
          }
          return { ok: true, requestId: parsed.data.requestId, data: { sourceId: parsed.data.sourceId, removed: true } };
        }

        case "memory.propose": {
          const parsed = z
            .object({
              requestId: idSchema,
              agentId: idSchema,
              text: z.string().trim().min(1).max(2000)
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid memory proposal.");
          const resolved = await this.resolveScope(forgeContext, "personal");
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const proposal = this.memory.proposeDirectMemory(resolved.scope, {
            agentId: parsed.data.agentId,
            text: parsed.data.text
          });
          return { ok: true, requestId: parsed.data.requestId, data: proposal };
        }

        case "memory.decide": {
          const parsed = z
            .object({
              requestId: idSchema,
              proposalId: idSchema,
              decision: z.enum(["approve", "reject"]),
              memoryScope: z.enum(["project_only", "agent_common"]).optional(),
              projectId: idSchema.optional(),
              expiresAtMs: z.number().int().positive().nullable().optional()
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid memory decision.");
          const resolved = await this.resolveScope(forgeContext, "personal");
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const result =
            parsed.data.decision === "reject"
              ? this.memory.decideMemory(resolved.scope, parsed.data.proposalId, { decision: "reject" })
              : this.memory.decideMemory(resolved.scope, parsed.data.proposalId, {
                  decision: "approve",
                  memoryScope: parsed.data.memoryScope ?? "project_only",
                  projectId: parsed.data.projectId,
                  expiresAtMs: parsed.data.expiresAtMs
                });
          return { ok: true, requestId: parsed.data.requestId, data: result };
        }

        case "memory.delete": {
          const parsed = z.object({ requestId: idSchema, memoryId: idSchema }).safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid memory delete.");
          const resolved = await this.resolveScope(forgeContext, "personal");
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          this.memory.deleteMemory(resolved.scope, parsed.data.memoryId);
          return { ok: true, requestId: parsed.data.requestId, data: { deleted: true } };
        }

        case "insights.consent": {
          const parsed = z.object({ requestId: idSchema, active: z.boolean() }).safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid consent payload.");
          const resolved = await this.resolveScope(forgeContext, "personal");
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const prev = this.consents.get(resolved.accountId);
          const next = { active: parsed.data.active, version: (prev?.version ?? 0) + 1 };
          this.consents.set(resolved.accountId, next);
          if (!parsed.data.active) {
            this.coach.revokeConsent(resolved.accountId);
          }
          return { ok: true, requestId: parsed.data.requestId, data: next };
        }

        case "insights.get": {
          const parsed = z
            .object({
              requestId: idSchema,
              startMs: z.number().int().nonnegative(),
              endMs: z.number().int().positive()
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid period.");
          const resolved = await this.resolveScope(forgeContext, "personal");
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const consent = this.consents.get(resolved.accountId) ?? { active: false, version: 0 };
          const samples = this.ports.loadWorkSamples ? this.ports.loadWorkSamples(resolved.accountId) : [];
          const result = computeInsights(
            {
              ownerAccountId: resolved.accountId,
              viewerAccountId: resolved.accountId,
              active: consent.active,
              consentVersion: consent.version
            },
            { startMs: parsed.data.startMs, endMs: parsed.data.endMs },
            samples
          );
          return { ok: true, requestId: parsed.data.requestId, data: result };
        }

        case "insights.coach": {
          const parsed = z
            .object({
              requestId: idSchema,
              mode: z.enum(["On demand", "Light", "Balanced", "Active", "Custom"]).optional(),
              goals: z.array(z.any()).default([]),
              medianResponseMinutes: z.number().nullable().optional(),
              exportFormat: z.enum(["markdown", "csv", "pdf"]).optional()
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid coaching payload.");
          const resolved = await this.resolveScope(forgeContext, "personal");
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const consent = this.consents.get(resolved.accountId) ?? { active: false, version: 0 };
          const consentObj = { ownerAccountId: resolved.accountId, active: consent.active, consentVersion: consent.version };
          const goals = parsed.data.goals as CoachingGoal[];
          const plan = planCoaching(
            consentObj,
            { medianResponseMinutes: parsed.data.medianResponseMinutes ?? null, sampleIds: [] },
            goals,
            { mode: parsed.data.mode as CoachingMode | undefined }
          );
          if (parsed.data.exportFormat && consent.active) {
            const report = this.coach.generateReport(consentObj, "weekly", plan, goals);
            const exported =
              parsed.data.exportFormat === "pdf"
                ? exportCoachReport(report, "pdf")
                : exportCoachReport(report, parsed.data.exportFormat);
            return { ok: true, requestId: parsed.data.requestId, data: { plan, exported } };
          }
          return { ok: true, requestId: parsed.data.requestId, data: { plan } };
        }

        case "overview.get": {
          const parsed = z
            .object({
              requestId: idSchema,
              scopeType: z.enum(["personal", "shared"]).default("personal"),
              projectId: idSchema.optional()
            })
            .safeParse(rawPayload);
          if (!parsed.success) return fail(requestId, "INVALID_INPUT", "Invalid overview request.");
          const resolved = await this.resolveScope(forgeContext, parsed.data.scopeType, parsed.data.projectId);
          if (!resolved) return fail(requestId, "NOT_AVAILABLE", "This item is unavailable.");
          const prefs = this.preferences.getPreferences(resolved.accountId);
          const data = this.ports.loadOverviewData ? this.ports.loadOverviewData(resolved.accountId, resolved.scope) : {};
          const vm = buildOverview(
            {
              accountId: resolved.accountId,
              hasResourceAccess: (resId) =>
                this.ports.hasResourceAccess ? this.ports.hasResourceAccess(resolved.accountId, resId) : true
            },
            resolved.scope,
            prefs,
            data
          );
          return { ok: true, requestId: parsed.data.requestId, data: vm };
        }

        default:
          return fail(requestId, "NOT_AVAILABLE", "Unknown resolver.");
      }
    } catch (err) {
      return mapDomainError(requestId, err);
    }
  }
}
