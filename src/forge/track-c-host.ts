import { buildRoster } from "./studio-team-plan";
import {computeInsights} from "../domain/insights/index.js";
import {buildCoachBrief,planCoaching, type CoachExportFormat} from "../domain/coach/index.js";
import type {EvidenceFeedPage} from "./hosts/evidence-feed";
import { routeReport, type ReportPolicy, type ReportState } from "../domain/reports.js";
import type { CollaborationPlan } from "../domain/delegation.js";
type EvidenceSnapshot = Pick<EvidenceFeedPage,"complete"|"fingerprint"|"resourceIds"|"overview">
  & Partial<Pick<EvidenceFeedPage,"waitingOnMe"|"waitingOnOthers">>;
import type {StudioTaskSnapshot} from "./studio-feed.js";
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

export interface DefinitionReceipt { nonce:string; signature:string; result:StoredDefinition }
export interface PersistedDefinitionCollection {
  legacyVersion?:number;
  receipts?:DefinitionReceipt[];
  items: StoredDefinition[];
  seq: number;
  /** Earlier versions of each definition, oldest first. The latest version stays in items. */
  versions?: Record<string, StoredDefinition[]>;
}

export interface TrackCHostPorts {
  readonly evidenceSnapshot?:(actor:StudioDeploymentActor)=>Promise<EvidenceSnapshot | null>;
  readonly taskSnapshot?:(actor:StudioDeploymentActor)=>Promise<StudioTaskSnapshot>;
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

  now(): number {
    return this.nowMs();
  }

  /** The caller's current AI-readable tasks, read live. Undefined when no task feed is connected. */
  async taskSnapshot(actor: StudioDeploymentActor): Promise<StudioTaskSnapshot | undefined> {
    return this.ports.taskSnapshot?.(actor);
  }

  async listDefinitions(scope: LibraryScope): Promise<readonly StoredDefinition[]> {
    const row = await this.revisions.read<PersistedDefinitionCollection>(
      toStorageScope(scope),
      DEFINITIONS_RESOURCE
    );
    return row?.value.items ?? [];
  }

  async definitionState(scope: LibraryScope): Promise<PersistedDefinitionCollection> {
    return (await this.revisions.read<PersistedDefinitionCollection>(toStorageScope(scope), DEFINITIONS_RESOURCE))?.value ??
      { items: [], seq: 0 };
  }

  /** One atomic change to this library. The caller decides what is allowed. */
  async changeDefinitions<T>(
    scope: LibraryScope,
    apply: (state: PersistedDefinitionCollection, nowIso: string) => { state: PersistedDefinitionCollection; result: T }
  ): Promise<T> {
    const now = new Date(this.nowMs()).toISOString();
    return this.revisions.transition<PersistedDefinitionCollection, T>(
      toStorageScope(scope), DEFINITIONS_RESOURCE, { items: [], seq: 0 }, state => apply(state, now));
  }

  async saveDefinition(
    scope: LibraryScope,
    input: {
      readonly kind: "agent" | "team";
      readonly name: string;
      readonly roleOrTemplateId: string;
      readonly plan?: import("../domain/library/types").TeamPlan;
      readonly goal?: string;
      readonly instructions?: string;
      readonly skills?: readonly string[];
    },
    request?: {nonce:string;signature:string;expectedSeq:number}
  ): Promise<StoredDefinition> {
    const nowIso = () => new Date(this.nowMs()).toISOString();
    return this.revisions.transition<PersistedDefinitionCollection, StoredDefinition>(
      toStorageScope(scope),
      DEFINITIONS_RESOURCE,
      { items: [], seq: 0 },
      (state) => {
        if (request && (request.expectedSeq!==state.seq || state.receipts?.some(r=>r.nonce===request.nonce)))
          throw Error("VERSION_CONFLICT");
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
            instructions: input.instructions,
            ...(input.skills ? {skills:input.skills} : {})
          });
          created = { ...base, definitionId: `agent-${nextSeq}` };
        } else if (input.plan) {
          const definitionId="team-"+nextSeq;
          const base=lib.createTeamBlank(scope,{name:input.name,purpose:input.goal ?? "",
            ...buildRoster(input.plan,state.items,definitionId)});
          created={...base,definitionId};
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
          state: { ...state, seq: nextSeq, items: [...state.items, created],
            receipts:request ? [...state.receipts ?? [],{...request,result:created}] : state.receipts },
          result: created
        };
      }
    );
  }

  async publishDefinition(
    scope: LibraryScope,
    definitionId: string,
    expectedVersion: number,
    request?: {nonce:string;signature:string;expectedSeq:number}
  ): Promise<StoredDefinition> {
    const now = new Date(this.nowMs()).toISOString();
    return this.revisions.transition<PersistedDefinitionCollection, StoredDefinition>(
      toStorageScope(scope),
      DEFINITIONS_RESOURCE,
      { items: [], seq: 0 },
      (state) => {
        if (request && (request.expectedSeq!==state.seq || state.receipts?.some(r=>r.nonce===request.nonce)))
          throw Error("VERSION_CONFLICT");
        const current = state.items.find((i) => i.definitionId === definitionId);
        if (!current) throw new Error("NOT_AVAILABLE");
        if (current.status!=="Draft" || current.version !== expectedVersion) throw new Error("VERSION_CONFLICT");
        const published: StoredDefinition = {
          ...current,
          status: "Active",
          publishedVersion: current.version,
          updatedAt: now
        };
        return {
          state: {
            ...state,
            receipts:request ? [...state.receipts ?? [],{...request,result:published}] : state.receipts,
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

  private async checkSnapshot(actor:StudioDeploymentActor,snapshot?:StudioTaskSnapshot) {
    if (snapshot && (await this.ports.taskSnapshot?.(actor))?.fingerprint!==snapshot.fingerprint)
      throw Error("NOT_AVAILABLE");
  }

  private async liveCoach(actor:StudioDeploymentActor,scope:LibraryScope) {
    if(scope.scopeType!=="personal" || scope.installationId!==actor.installationId ||
        scope.ownerAccountId!==actor.accountId) throw Error("NOT_AVAILABLE");
    const consent=await this.workspaceData.getConsent(scope);
    const snapshot=consent.active ? await this.ports.taskSnapshot?.(actor) : undefined;
    if(consent.active && !snapshot) throw Error("NOT_AVAILABLE");
    const endMs=this.nowMs();
    // Do not read or persist analytics caches independent of the current task grants.
    const insights=computeInsights({...consent,viewerAccountId:actor.accountId},
      {startMs:endMs-30*86400000,endMs},snapshot?.samples ?? [],{updatedAtMs:endMs});
    const metrics=insights.metrics?.currentPeriod;
    const baseline={sampleIds:metrics?.sampleTaskIds ?? [],overdueCount:metrics?.overdueCount,
      medianResponseMinutes:metrics?.medianResponseMinutes};
    const coach=await this.workspaceData.getCoachState(scope);
    const goals=consent.active ? coach.goals : [];
    const coachingPlan=planCoaching(consent,baseline,goals,{mode:coach.mode,customWeeklyCap:coach.customWeeklyCap ?? undefined,
      quietHoursUtc:coach.quietHoursUtc ?? undefined,currentHourUtc:new Date(endMs).getUTCHours(),
      suggestionsThisWeek:coach.suggestionsThisWeek});
    const check=async()=>{
      await this.checkSnapshot(actor,snapshot);
      if ((await this.workspaceData.getConsent(scope)).consentVersion!==consent.consentVersion)
        throw Error("NOT_AVAILABLE");
    };
    return {scope,baseline,check,coach,data:{consentActive:consent.active,insights,coachingPlan,goals}};
  }

  // No stored or cross-request evidence. Rebuild the authorized subset for every read.
  private async evidence(actor:StudioDeploymentActor) {
    const page=await this.ports.evidenceSnapshot?.(actor).catch(()=>null);
    if(!page?.complete) return null;
    const grants=new Set(page.resourceIds);
    const allowed=(item:{issueKey:string})=>grants.has(item.issueKey);
    return {
      waitingOn:page.overview.waitingOn.filter(allowed),
      approvals:page.overview.approvals.filter(allowed),
      risks:page.overview.risks.filter(allowed),
      grants
    };
  }

  // Only use the server-owned personal deployment and live, complete issue grants.
  // Never retain search hits or reuse a previous run's permissions.
  private async teamRequests(actor: StudioDeploymentActor, deploymentId: string) {
    const scope = { scopeType:"personal", installationId:actor.installationId,
      ownerAccountId:actor.accountId } as const;
    const load = () => this.deployments.getDeployment(actor, scope, deploymentId);
    const before = await load();
    if (before.deployment.status !== "Active") throw Error("NOT_AVAILABLE");
    const page = await this.ports.evidenceSnapshot?.(actor);
    if (!page?.complete || !page.waitingOnMe || !page.waitingOnOthers) throw Error("NOT_AVAILABLE");
    const record = await load();
    if (record.deployment.status !== "Active" || record.assignmentId !== before.assignmentId ||
        record.deployment.deploymentVersion !== before.deployment.deploymentVersion ||
        record.consentVersion !== before.consentVersion) throw Error("NOT_AVAILABLE");
    const projects = new Set(record.deployment.connectedProjectIds);
    const grants = new Set(page.resourceIds);
    const requests = new Map<string, Pick<EvidenceFeedPage["waitingOnMe"][number],
      "requestId" | "issueId" | "kind" | "bucket">>();
    for (const {projectId, requestId, issueId, kind, bucket} of [...page.waitingOnMe,...page.waitingOnOthers]) {
      if (!projects.has(projectId) || !grants.has("issue:" + issueId)) continue;
      if (requests.has(requestId) && requests.get(requestId)?.issueId !== issueId) throw Error("NOT_AVAILABLE");
      requests.set(requestId, {requestId, issueId, kind, bucket});
    }
    return { record, requests };
  }

  async searchTeamRequests(actor: StudioDeploymentActor, deploymentId: string, query: string) {
    const { requests } = await this.teamRequests(actor, deploymentId);
    const needle = query.trim().toLowerCase();
    const items = [...requests.values()].filter(row =>
      Object.values(row).some(value => value.toLowerCase().includes(needle)));
    return { items, count:items.length };
  }

  private async teamReportContext(actor: StudioDeploymentActor, deploymentId: string,
    scheduleId: string, policy: ReportPolicy) {
    if (!policy.enabled || policy.actor !== actor.accountId || policy.owner !== actor.accountId)
      throw Error("NOT_AVAILABLE");
    const { record, requests } = await this.teamRequests(actor, deploymentId);
    if (record.assignmentId !== policy.teamId || !record.activeSchedules.includes(scheduleId))
      throw Error("NOT_AVAILABLE");
    const permitted = (target: string, refs: string[]) =>
      target === actor.accountId && refs.length > 0 && refs.every(id => requests.has(id))
      && policy.permitted(target, refs) === true;
    return { requests, current:{ ...policy, now:this.nowMs(), permitted } };
  }

  // Server-only. The scheduler retains the queue and dedupe ledger. Neither goes to the model.
  async flushTeamReport(actor: StudioDeploymentActor, deploymentId: string, scheduleId: string,
    state: ReportState, policy: ReportPolicy) {
    const { current } = await this.teamReportContext(actor, deploymentId, scheduleId, policy);
    return routeReport(state, null, current);
  }

  // Re-read after the scheduler claims a private draft, before passing references to the run gate.
  async teamReportInput(actor: StudioDeploymentActor, deploymentId: string, scheduleId: string,
    plan: CollaborationPlan, policy: ReportPolicy) {
    const { requests, current } = await this.teamReportContext(actor, deploymentId, scheduleId, policy);
    if (!current.allowDraft || !current.budgetAvailable || plan.action !== "report-draft" ||
        plan.rootTaskId !== current.rootTaskId || plan.teamId !== current.teamId ||
        plan.deadline <= current.now || plan.deadline > current.deadline ||
        !current.permitted(plan.target, plan.sourceRefs)) throw Error("NOT_AVAILABLE");
    return plan.sourceRefs.map(id => requests.get(id)!);
  }

  async getInsightsAndCoach(actor:StudioDeploymentActor,scope:LibraryScope) {
    const {check,coach,data}=await this.liveCoach(actor,scope);
    const enabled=data.consentActive && !!this.ports.evidenceSnapshot;
    const evidence=enabled ? await this.evidence(actor) : null;
    await check();
    // Jira context never becomes a task sample, a coaching goal or an export.
    const brief=data.consentActive && data.insights.metrics ? {
      status:"ok" as const,...buildCoachBrief(data.insights.metrics,{periodDays:30}),
      settings:{mode:coach.mode,customWeeklyCap:coach.customWeeklyCap,quietHoursUtc:coach.quietHoursUtc}
    } : undefined;
    return {...data,...(brief?{brief}:{}),evidenceSummary:!enabled ? undefined : evidence ? {
      waiting:evidence.waitingOn.length,approvals:evidence.approvals.length,risks:evidence.risks.length
    } : null};
  }

  async exportCoachReport(actor:StudioDeploymentActor,scope:LibraryScope,format:CoachExportFormat) {
    const live=await this.liveCoach(actor,scope);
    if(!live.data.consentActive) throw Error("NOT_AVAILABLE");
    const result=await this.workspaceData.exportPersistedCoachReport(live.scope,"weekly",format,live.baseline);
    await live.check();
    return typeof result.exported==="string"?result.exported:JSON.stringify(result.exported);
  }

  async getLiveOverview(
    actor: StudioDeploymentActor,
    scope: LibraryScope
  ): Promise<OverviewViewModel> {
    if(scope.installationId!==actor.installationId || (scope.scopeType==="personal"
      ? scope.ownerAccountId!==actor.accountId
      : !await this.ports.isProjectMember?.(actor.accountId,scope.projectId))) throw Error("NOT_AVAILABLE");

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

    const snapshot=await this.ports.taskSnapshot?.(actor);
    const evidence=await this.evidence(actor);
    const permitted=new Set(snapshot?.tasks.map(t=>t.id));
    const hasAccess=(id:string)=>this.ports.evidenceSnapshot
      ? permitted.has(id) || !!evidence?.grants.has(id)
      : this.ports.hasResourceAccess
      ? this.ports.hasResourceAccess(actor.accountId,id)===true : permitted.has(id);
    const [tasks, deployments] = await Promise.all([
      snapshot ? snapshot.tasks : this.ports.loadPersonalTasks ? this.ports.loadPersonalTasks(actor.accountId) : Promise.resolve([]),
      this.deployments.listDeployments(actor, scope)
    ]);

    const view=await this.workspaceData.buildLivePersonalOverview(
      scope,
      { accountId: actor.accountId, hasResourceAccess: hasAccess },
      {
        waitingOn:evidence?.waitingOn, approvals:evidence?.approvals, risks:evidence?.risks,
        personalTasks: tasks,
        teamDeployments: deployments.map((r) => r.deployment),
        approvalStore: !this.ports.evidenceSnapshot && this.ports.hasResourceAccess ? this.ports.approvalStore : undefined,
        reviewService: !this.ports.evidenceSnapshot && this.ports.hasResourceAccess ? this.ports.reviewService : undefined
      }
    );
    await this.checkSnapshot(actor,snapshot);
    if(this.ports.evidenceSnapshot && !evidence) {
      const hidden=new Set(["waiting_on","approval_inbox","top_risks","work_status"]);
      return {...view,widgets:view.widgets.map(w=>hidden.has(w.id)
        ? {...w,items:[],count:0,unavailable:true} : w)};
    }
    return view;
  }

  validateSkillDefinition(definition: Record<string, unknown>) {
    return validateSkill(definition as unknown as Parameters<typeof validateSkill>[0]);
  }
}
