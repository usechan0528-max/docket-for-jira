import { analyzeIssue } from "../../domain/requests/engine.js";
import { validateInterpretation } from "../../domain/requests/validate.js";
import { issueFingerprint, modelSources, shareableSources } from "../../domain/requests/sources.js";
import { diffAssessments } from "../../domain/requests/views.js";
import type {
  BudgetPort, Interpretation, Interpreter, IssueAssessment, IssueFacts, RequestPolicy, RoleDirectory, StatusCategory
} from "../../domain/requests/types.js";
import type {
  ActivityRow, AnalyzeOutcome, IssuePhase, IssueSummary, ProjectJiraPort, RefreshSignals, ResultStore,
  RuntimeEvent, RuntimeState, RuntimeStatus
} from "./types.js";

export interface ProjectRuntimeOptions {
  installationId: string;
  projectId: string;
  jira: ProjectJiraPort;
  store: ResultStore;
  interpreter: Interpreter;
  modelFor?: (facts: IssueFacts, policy: RequestPolicy, previous?: IssueAssessment) => { interpreter: Interpreter; budget: BudgetPort } | null;
  budget: BudgetPort;
  policy: RequestPolicy;
  clock: () => string;
  signals?: RefreshSignals;
  roles?: RoleDirectory;
  /** Model calls per project per UTC day; previews, retries and manual runs all count. */
  dailyLimit?: number;
}

/**
 * Durable project settings that drive the runtime. Owned by the settings record; the runtime
 * only reads them when it is restored for an invocation.
 */
export interface RuntimeSettings {
  enabled: boolean;
  paused: boolean;
  mode: "automatic" | "manual";
  excludedLabels: readonly string[];
  policy: RequestPolicy;
  dailyLimit: number | null;
}

/**
 * Durable per-project tracking state, restored for every invocation (resolver, event or
 * schedule). It holds ids, phases and counters only — never Jira text or model output.
 */
export interface RuntimeRecord {
  issues: Tracked[];
  seenEvents: string[];
  /** failures counts consecutive failed listing attempts; failedAt is set until a pass completes again. */
  discovery: { cursor: string | null; done: boolean; passSeen: string[]; checkingRemovals?: boolean; failures?: number; failedAt?: string | null };
  lastCheckedAt: string | null;
  sequence: number;
  dailyCalls: Record<string, number>;
  /** Settings the phases above were last derived from; a difference is re-applied on restore. */
  applied: { enabled: boolean; mode: "automatic" | "manual"; excludedLabels: string[]; policyVersion: string } | null;
}

const MAX_SEEN_EVENTS = 2000;
const MAX_CACHED_PER_ISSUE = 2;

export interface Tracked {
  issueId: string;
  statusCategory: StatusCategory;
  updatedAt: string;
  labels: readonly string[];
  phase: IssuePhase;
  holdReason?: "daily_limit" | "not_authorized" | "budget_unavailable";
  verifySources?: boolean;
  /** Lower runs first. Requested issues (events, Analyze now) jump the queue. */
  boost: number;
  /** Consecutive failed analyses; automatic retries stop at MAX_AUTOMATIC_RETRIES. */
  failures: number;
}

const RECENT_MS = 30 * 86_400_000;
const MAX_AUTOMATIC_RETRIES = 2;
/** A saved page token that fails this many checks in a row is abandoned and the pass restarts. */
const MAX_CURSOR_FAILURES = 2;
/** Raised by a revoked grant or a stop: the invocation ends, nothing is marked failed. */
const STOP_ERRORS = new Set(["STOPPED", "NOT_AVAILABLE", "DISABLED"]);
const stops = (cause: unknown) => cause instanceof Error && STOP_ERRORS.has(cause.message);

/**
 * Shared project analysis runtime (P02, P14, P16, P17, P19).
 *
 * Discovery, events and periodic reconciliation all feed the same per-issue queue and the
 * same analyse → validate → commit path. A result is committed only when the run's stop
 * generation is still current, the project is enabled and not paused, the issue is still a
 * target, and no newer source version has been committed; result and activity commit
 * together. Deletions, moves and lost access are applied even while paused.
 */
export class ProjectRuntime {
  private readonly issues = new Map<string, Tracked>();
  private readonly seenEvents = new Set<string>();
  /** Validated interpretations per issue, so they are dropped together with the issue. */
  private readonly cache = new Map<string, Map<string, Interpretation>>();
  private readonly dailyCalls = new Map<string, number>();
  private readonly background: Promise<unknown>[] = [];
  private enabled = false;
  private paused = false;
  private mode: "automatic" | "manual" = "automatic";
  private generation = 0;
  private excludedLabels = new Set<string>();
  private policy: RequestPolicy;
  private discovery = { cursor: null as string | null, done: false, passSeen: new Set<string>(), checkingRemovals: false, failures: 0, failedAt: null as string | null };
  private lastCheckedAt: string | null = null;
  private sequence = 0;
  private dailyLimit: number | undefined;

  constructor(private readonly options: ProjectRuntimeOptions) {
    this.policy = options.policy;
    this.dailyLimit = options.dailyLimit;
  }

  // ── Persistence ───────────────────────────────────────────────────────────

  /**
   * Rebuilds a runtime for one invocation from the durable settings and tracking record.
   * Settings changed since the record was written are applied with their normal effects
   * (enable re-verifies everything, a new policy re-queues analysed issues, exclusions and
   * mode are re-evaluated), so a lost record update can never leave stale results current.
   */
  static restore(options: Omit<ProjectRuntimeOptions, "policy" | "dailyLimit">, settings: RuntimeSettings,
    record: RuntimeRecord | null, cache?: Readonly<Record<string, ReadonlyArray<[string, Interpretation]>>>): ProjectRuntime {
    const runtime = new ProjectRuntime({
      ...options, policy: settings.policy, ...(settings.dailyLimit !== null ? { dailyLimit: settings.dailyLimit } : {})
    });
    for (const [issueId, entries] of Object.entries(cache ?? {})) {
      if (record?.issues.some(issue => issue.issueId === issueId)) runtime.cache.set(issueId, new Map(entries));
    }
    const applied = record?.applied ?? null;
    if (record) {
      for (const issue of record.issues) runtime.issues.set(issue.issueId, { ...issue, labels: [...issue.labels] });
      for (const id of record.seenEvents) runtime.seenEvents.add(id);
      runtime.discovery = { cursor: record.discovery.cursor, done: record.discovery.done, passSeen: new Set(record.discovery.passSeen),
        checkingRemovals: record.discovery.checkingRemovals ?? false, failures: record.discovery.failures ?? 0, failedAt: record.discovery.failedAt ?? null };
      runtime.lastCheckedAt = record.lastCheckedAt;
      runtime.sequence = record.sequence;
      for (const [day, calls] of Object.entries(record.dailyCalls)) runtime.dailyCalls.set(day, calls);
    }
    runtime.mode = applied?.mode ?? settings.mode;
    runtime.excludedLabels = new Set(applied?.excludedLabels ?? settings.excludedLabels);
    runtime.paused = settings.paused;
    if (settings.enabled && applied?.enabled !== true) {
      runtime.enable();
    } else {
      runtime.enabled = settings.enabled;
    }
    if (applied && settings.enabled && applied.policyVersion !== settings.policy.version) runtime.applyPolicy(settings.policy);
    const labels = [...settings.excludedLabels].sort();
    if (JSON.stringify(labels) !== JSON.stringify([...runtime.excludedLabels].sort())) runtime.setExcludedLabels(labels);
    if (runtime.mode !== settings.mode) runtime.setMode(settings.mode);
    return runtime;
  }

  /** Tracking state to persist after the invocation. */
  exportRecord(): RuntimeRecord {
    const seen = [...this.seenEvents];
    return {
      issues: [...this.issues.values()].map(({holdReason,...issue}) => ({ ...issue, labels: [...issue.labels],
        ...(issue.phase==="held" && holdReason ? {holdReason} : {}) })),
      seenEvents: seen.slice(Math.max(0, seen.length - MAX_SEEN_EVENTS)),
      discovery: { cursor: this.discovery.cursor, done: this.discovery.done, passSeen: [...this.discovery.passSeen],
        ...(this.discovery.checkingRemovals ? { checkingRemovals: true } : {}),
        ...(this.discovery.failedAt !== null ? { failures: this.discovery.failures, failedAt: this.discovery.failedAt } : {}) },
      lastCheckedAt: this.lastCheckedAt,
      sequence: this.sequence,
      dailyCalls: Object.fromEntries(this.dailyCalls),
      applied: { enabled: this.enabled, mode: this.mode, excludedLabels: [...this.excludedLabels], policyVersion: this.policy.version }
    };
  }

  /**
   * Validated interpretations reusable by later invocations (P19), newest last and bounded
   * per issue. Issues no longer tracked (deleted, moved, unreadable) have none.
   */
  interpretations(perIssue = MAX_CACHED_PER_ISSUE): Record<string, Array<[string, Interpretation]>> {
    const out: Record<string, Array<[string, Interpretation]>> = {};
    for (const [issueId, entries] of this.cache) {
      if (!this.issues.has(issueId) || entries.size === 0) continue;
      out[issueId] = [...entries.entries()].slice(-perIssue);
    }
    return out;
  }

  private cacheFor(issueId: string): Map<string, Interpretation> {
    let entries = this.cache.get(issueId);
    if (!entries) this.cache.set(issueId, entries = new Map());
    return entries;
  }

  /**
   * Forgets cached interpretations that cite a source which is no longer shareable at that
   * revision (restricted, edited or deleted), so their quotes are not persisted any longer.
   */
  private dropUnshareable(issueId: string, facts: IssueFacts): void {
    const entries = this.cache.get(issueId);
    if (!entries) return;
    const current = new Map(shareableSources(facts).map(source => [source.id, source.revision]));
    for (const [key, value] of entries) {
      // Restored entries come from storage: anything that cannot be checked is dropped too.
      const cited = [value?.candidates, value?.claims].flatMap(list => Array.isArray(list) ? list : [null]);
      if (cited.some(item => !item || current.get(item.sourceId) !== item.revision)) entries.delete(key);
    }
  }

  /** A complete, scoped source snapshot is required even when model work is suspended. */
  private async purgeObsolete(issueId: string, facts: IssueFacts): Promise<boolean> {
    const version = facts.sourceVersion;
    if (!facts.complete || facts.issueId !== issueId || facts.projectId !== this.options.projectId ||
        facts.installationId !== this.options.installationId || version === undefined ||
        !Number.isSafeInteger(version) || version < 0) return false;
    const store = this.options.store;
    const previous = await store.get(issueId);
    if (previous && previous.sourceVersion > version) return false;
    this.dropUnshareable(issueId, facts);
    if (!previous || !store.withhold) return true;
    const current = new Map(shareableSources(facts).map(s => [s.id, s.revision]));
    const obsolete = previous.assessment.requests.some(request =>
      !current.has(request.sourceId) || request.evidence.some(e => current.get(e.sourceId) !== e.revision));
    return !obsolete || store.withhold(issueId, previous.resultVersion, version);
  }

  private async checkDeferred(issue: Tracked): Promise<void> {
    const { issueId } = issue;
    let result: Awaited<ReturnType<ProjectJiraPort["getIssue"]>>;
    try {
      result = await this.options.jira.getIssue(issueId);
    } catch (cause) {
      if (stops(cause)) throw cause;
      return;
    }
    if (result.kind === "facts" && await this.purgeObsolete(issueId, result.facts)) delete issue.verifySources;
  }

  // ── Settings ──────────────────────────────────────────────────────────────

  enable(): void {
    if (this.enabled) return;
    this.enabled = true;
    this.generation++;
    this.discovery = { cursor: null, done: false, passSeen: new Set(), checkingRemovals: false, failures: 0, failedAt: null };
    // Removals, moves and access changes may have been missed while disabled: re-verify everything.
    for (const issue of this.issues.values()) if (issue.phase !== "excluded") this.markChanged(issue);
  }

  disable(): void {
    this.enabled = false;
    this.generation++;
  }

  pause(): void {
    this.paused = true;
    this.generation++;
  }

  /** Keeps the previous mode. Callers reconcile first, then run pending work. */
  resume(): void {
    this.paused = false;
    this.generation++;
  }

  setMode(mode: "automatic" | "manual"): void {
    this.mode = mode;
    for (const issue of this.issues.values()) {
      if (mode === "automatic" && issue.phase === "stale") issue.phase = "pending";
      if (mode === "manual" && issue.phase === "pending") issue.phase = "stale";
    }
  }

  setExcludedLabels(labels: readonly string[]): void {
    this.excludedLabels = new Set(labels);
    for (const issue of this.issues.values()) {
      const excluded = this.isExcluded(issue.labels);
      if (excluded) issue.phase = "excluded";
      else if (issue.phase === "excluded") this.markChanged(issue);
    }
  }

  /** A newly published policy makes every analysed issue stale until re-analysed. */
  applyPolicy(policy: RequestPolicy): void {
    this.policy = policy;
    this.generation++;
    for (const issue of this.issues.values()) if (issue.phase !== "excluded") this.markChanged(issue);
  }

  // ── Intake: discovery, reconciliation and events ──────────────────────────

  /**
   * Pages through the project listing from the saved cursor. A completed pass removes
   * tracked issues that no longer appear and are no longer readable, and marks changed ones.
   * Runs while paused (removals must apply); it never calls the model.
   */
  async reconcile(options: { maxPages?: number; until?: () => boolean } = {}): Promise<"complete" | "partial" | "failed"> {
    if (!this.enabled) return "partial";
    try {
      return await this.pass(options);
    } catch (cause) {
      if (stops(cause)) throw cause;
      // A missed collection is never a completed check: keep the checkpoint and say so (P19).
      // A failed removal check must not pin all future runs to an old listing.
      if (this.discovery.checkingRemovals) {
        this.discovery.checkingRemovals = false;
        this.discovery.passSeen.clear();
      }
      this.discovery.failures++;
      this.discovery.failedAt = this.options.clock();
      if (this.discovery.cursor !== null && this.discovery.failures >= MAX_CURSOR_FAILURES) {
        // The saved page token is no longer accepted; the next check lists from the first page.
        this.discovery.cursor = null;
        this.discovery.passSeen = new Set();
      }
      return "failed";
    }
  }

  private async pass(options: { maxPages?: number; until?: () => boolean }): Promise<"complete" | "partial"> {
    if (!this.discovery.checkingRemovals) {
      if (this.discovery.done && this.discovery.cursor === null) this.discovery.passSeen = new Set();
      let pages = 0;
      do {
        if (options.until?.()) return "partial";
        const page = await this.options.jira.listIssues(this.options.projectId, this.discovery.cursor);
        for (const summary of page.issues) this.observe(summary);
        this.discovery.cursor = page.next;
        this.discovery.failures = 0;
        pages++;
        if (page.next === null) break;
      } while (pages < (options.maxPages ?? Number.POSITIVE_INFINITY));
      if (this.discovery.cursor !== null) return "partial";
      this.discovery.checkingRemovals = true;
    }

    for (const issueId of [...this.issues.keys()]) {
      if (this.discovery.passSeen.has(issueId)) continue;
      if (options.until?.()) return "partial";
      const fetched = await this.options.jira.getIssue(issueId);
      if (fetched.kind !== "facts" || fetched.facts.projectId !== this.options.projectId) await this.remove(issueId);
      this.discovery.passSeen.add(issueId);
    }
    this.discovery.checkingRemovals = false;
    this.discovery.done = true;
    this.discovery.passSeen = new Set();
    this.discovery.failures = 0;
    this.discovery.failedAt = null;
    this.lastCheckedAt = this.options.clock();
    return "complete";
  }
  /** Returns "duplicate" for a redelivered event and "ignored" for a disabled project. */
  handleEvent(event: RuntimeEvent): "accepted" | "duplicate" | "ignored" {
    if (!this.enabled) return "ignored";
    if (this.seenEvents.has(event.eventId)) return "duplicate";
    this.seenEvents.add(event.eventId);
    if (event.type === "issue_deleted" || event.type === "issue_moved" || event.type === "access_changed") {
      this.track(this.verifyAccess(event.issueId));
      return "accepted";
    }
    const issue = this.issues.get(event.issueId);
    if (issue) {
      this.markChanged(issue);
      issue.boost = --this.sequence;
      if (this.paused || this.mode === "manual") issue.verifySources = true;
    } else {
      this.issues.set(event.issueId, {
        issueId: event.issueId, statusCategory: "indeterminate", updatedAt: this.options.clock(),
        labels: [], phase: this.mode === "manual" ? "stale" : "pending", boost: --this.sequence, failures: 0
      });
    }
    return "accepted";
  }

  /** Waits for removals started by events. */
  async settle(): Promise<void> {
    while (this.background.length > 0) await this.background.shift();
  }

  // ── Processing ────────────────────────────────────────────────────────────

  /** Processes queued issues in priority order. Manual mode runs only with manualRun. */
  async runPending(options: { manualRun?: boolean; max?: number; until?: () => boolean } = {}): Promise<void> {
    await this.runPendingBatch(options);
  }

  /** Count attempted analyses so the event worker can bound its retry pass. */
  async runPendingBatch(options: { manualRun?: boolean; max?: number; until?: () => boolean }): Promise<number> {
    await this.settle();
    if (!this.enabled) return 0;
    if (this.paused || (this.mode === "manual" && !options.manualRun)) {
      // Only verify changed sources. Do not analyze or spend model budget while suspended.
      let remaining = options.max ?? 50;
      for (const issue of this.ordered()) {
        if (!issue.verifySources) continue;
        if (remaining-- <= 0 || options.until?.()) break;
        await this.checkDeferred(issue);
      }
      return 0;
    }
    const eligible = (issue: Tracked) =>
      issue.phase === "pending" || issue.phase === "held" || (options.manualRun === true && issue.phase === "stale")
      || (issue.phase === "failed" && issue.failures < MAX_AUTOMATIC_RETRIES);
    const limit = Math.max(0, options.max ?? Infinity);
    // A held retry must not consume every bounded pass ahead of unexamined changes.
    const queue = this.ordered().filter(eligible)
      .sort((a,b)=>Number(a.phase==="held")-Number(b.phase==="held")).slice(0, limit);
    let attempts = 0;
    for (const issue of queue) {
      if (!this.enabled || this.paused || options.until?.()) break;
      if (issue.phase === "held" && !this.budgetAvailable()) continue;
      attempts++;
      await this.analyze(issue.issueId);
    }
    return attempts;
  }

  /** Analyze now: one issue first. Respects pause, disable, exclusion and limits. */
  async analyzeNow(issueId: string): Promise<{ outcome: AnalyzeOutcome }> {
    await this.settle();
    if (!this.enabled || this.paused) return { outcome: "stopped" };
    if (!this.issues.has(issueId)) {
      this.issues.set(issueId, {
        issueId, statusCategory: "indeterminate", updatedAt: this.options.clock(), labels: [],
        phase: "pending", boost: --this.sequence, failures: 0
      });
    }
    return { outcome: await this.analyze(issueId) };
  }

  async replay(issueId:string, history:readonly RequestPolicy[]):Promise<AnalyzeOutcome>{
    await this.settle();
    const phase=this.phase(issueId);
    if(!this.enabled || this.paused || (phase!=="stale" && phase!=="failed")) return "stopped";
    return this.analyze(issueId,history);
  }

  private async analyze(issueId: string, replay?:readonly RequestPolicy[]): Promise<AnalyzeOutcome> {
    const generation = this.generation;
    let fetched: Awaited<ReturnType<ProjectJiraPort["getIssue"]>>;
    try {
      fetched = await this.options.jira.getIssue(issueId);
    } catch (cause) {
      if (stops(cause)) throw cause;
      // One unreadable issue fails alone; the rest of the queue keeps running.
      const failing = this.issues.get(issueId);
      if (failing && failing.phase !== "excluded") {
        failing.phase = "failed";
        failing.failures++;
      }
      return "failed";
    }
    if (fetched.kind !== "facts" || fetched.facts.projectId !== this.options.projectId) {
      await this.remove(issueId);
      return "removed";
    }
    if (!this.live(generation, issueId)) return "discarded";
    const tracked = this.issues.get(issueId)!;
    tracked.labels = [...fetched.labels];
    tracked.statusCategory = fetched.facts.status.category;
    const facts = fetched.facts;
    await this.purgeObsolete(issueId, facts);
    if (!this.live(generation, issueId)) return "discarded";
    if (facts.complete) delete tracked.verifySources;
    if (this.isExcluded(fetched.labels)) {
      tracked.phase = "excluded";
      return "excluded";
    }
    if (facts.sourceVersion === undefined || !Number.isFinite(facts.sourceVersion)) {
      // Without a source version a late result cannot be told from a fresh one.
      tracked.phase = "failed";
      tracked.failures = MAX_AUTOMATIC_RETRIES;
      return "failed";
    }
    const sourceVersion = facts.sourceVersion;
    const stored = await this.options.store.get(issueId);
    let policy=this.policy;
    let ports:Pick<ProjectRuntimeOptions,"interpreter"|"budget">=this.options;
    if(replay){
      if(!stored || !facts.complete || stored.assessment.issueKey!==facts.issueKey) return "failed";
      if(facts.issueId!==issueId || facts.installationId!==this.options.installationId)return "failed";
      // A restored rule may predate the current model. Preserve the original identity
      // and require an exact source fingerprint before revalidating its interpretation.
      const role=stored.assessment.interpreter.role;
      let meta:{role:string;modelVersion:string}|undefined;
      for(const [key,value] of [...this.cacheFor(issueId)].reverse()){
        let version:unknown;
        try{version=JSON.parse(key)[5];}catch{continue;}
        if(typeof version!=="string" || !version || version==="disabled")continue;
        const identity={role,modelVersion:version};
        const match=replay.find(p=>(p.instructionsText??"")===(policy.instructionsText??"") &&
          key===issueFingerprint(facts,"instructions:"+(p.instructionsVersion??p.version),identity));
        if(!match || validateInterpretation(modelSources(shareableSources(facts)),value).length)continue;
        policy={...policy,instructionsVersion:match.instructionsVersion??match.version};
        meta=identity;
        break;
      }
      if(!meta) return "failed";
      const deny=():never=>{throw Error("CACHE_ONLY");};
      ports={interpreter:{...meta,interpret:deny},budget:{reserve:deny,settle:deny,release:deny}};
    }else ports=this.options.modelFor?.(facts, this.policy, stored?.assessment) ?? this.options;
    const meta = { role: ports.interpreter.role, modelVersion: ports.interpreter.modelVersion };
    if (stored && stored.sourceVersion > sourceVersion) return "rejected_stale";
    // Jira metadata affects display freshness but must not invalidate the model input cache.
    const matchesIssue = (a: IssueAssessment) => a.issueKey === facts.issueKey
      && a.jiraStatus.category === facts.status.category && a.jiraStatus.name === facts.status.name;
    if (stored && stored.assessment.status === "current" && matchesIssue(stored.assessment)
        && stored.assessment.fingerprint === issueFingerprint(facts, this.policy.version, meta)) {
      // Same shareable sources and policy (for example only a restricted comment changed): nothing to do.
      if (!this.live(generation, issueId)) return "discarded";
      tracked.phase = "current";
      tracked.failures = 0;
      return "unchanged";
    }

    let holdReason: Tracked["holdReason"];
    const result = await analyzeIssue(facts, policy, {
      interpreter: ports.interpreter,
      budget: this.limitedBudget(ports.budget, reason => {
        // Never persist raw provider or adapter errors.
        holdReason = reason === "daily_limit" || reason === "not_authorized" ? reason : "budget_unavailable";
      }),
      rootTaskId: `project:${this.options.projectId}:${issueId}`,
      cache: this.cacheFor(issueId),
      ...(this.options.roles ? { roles: this.options.roles } : {})
    }, stored?.assessment);

    if (!this.live(generation, issueId)) return "discarded";
    if (result.assessment.status === "held") {
      // A failed re-run with another model must not hide a result that is still valid for these sources.
      if (result.assessment.heldReason !== "budget_unavailable" && tracked.phase === "current" && stored
          && stored.assessment.status === "current" && matchesIssue(stored.assessment)
          && stored.assessment.fingerprint === issueFingerprint(facts, this.policy.version, stored.assessment.interpreter)) {
        return "failed";
      }
      tracked.phase = result.assessment.heldReason === "budget_unavailable" ? "held" : "failed";
      if (tracked.phase === "held") tracked.holdReason = holdReason ?? "budget_unavailable";
      if (tracked.phase === "failed") tracked.failures++;
      return tracked.phase === "held" ? "held" : "failed";
    }
    const latest = await this.options.store.get(issueId);
    if (latest && latest.sourceVersion > sourceVersion) return "rejected_stale";
    if (!this.live(generation, issueId)) return "discarded";
    if ((latest?.resultVersion ?? 0) !== (stored?.resultVersion ?? 0)) {
      // Another analysis committed meanwhile with the same or an older source version: re-run later.
      this.markChanged(tracked);
      return "conflict";
    }
    if (latest && matchesIssue(latest.assessment) && latest.assessment.fingerprint === result.assessment.fingerprint) {
      tracked.phase = "current";
      tracked.failures = 0;
      return "unchanged";
    }
    const at = this.options.clock();
    const activity = diffAssessments(latest?.assessment ?? null, result.assessment).map(change => ({
      projectId: this.options.projectId, issueId, requestId: change.requestId, change: change.change,
      from: change.from, to: change.to, policyVersion: this.policy.version, at, actor: "agent" as const
    }));
    const committed = await this.options.store.commit({
      issueId, expectedResultVersion: latest?.resultVersion ?? 0,
      result: { assessment: result.assessment, sourceVersion }, activity
    });
    if (!committed.ok) {
      this.markChanged(tracked);
      return "conflict";
    }
    if (tracked.phase !== "excluded") tracked.phase = "current";
    tracked.failures = 0;
    this.options.signals?.publish({ projectId: this.options.projectId, resultVersion: committed.resultVersion });
    return "committed";
  }

  /**
   * Policy preview: re-assesses current results under a draft policy without committing,
   * writing activity, publishing signals or touching Jira. Structured-rule drafts reuse the
   * cached interpretation, so they make no model calls. Held while paused or over the limit.
   */
  async preview(policy: RequestPolicy, issueIds?: readonly string[]): Promise<
    | { ok: true; issues: Array<{ issueId: string; changes: Array<{ requestId: string; from: string; to: string; reasons: string[] }> }> }
    | { ok: false; code: "STOPPED" | "BUDGET_HELD" }
  > {
    if (!this.enabled || this.paused) return { ok: false, code: "STOPPED" };
    const generation = this.generation;
    const targets = [...this.issues.values()]
      .filter(issue => issue.phase === "current" && (!issueIds || issueIds.includes(issue.issueId)));
    const issues: Array<{ issueId: string; changes: Array<{ requestId: string; from: string; to: string; reasons: string[] }> }> = [];
    for (const issue of targets) {
      if (!this.enabled || this.paused || generation !== this.generation) return { ok: false, code: "STOPPED" };
      const stored = await this.options.store.get(issue.issueId);
      const fetched = await this.options.jira.getIssue(issue.issueId);
      if (!this.enabled || this.paused || generation !== this.generation) return { ok: false, code: "STOPPED" };
      if (!stored || fetched.kind !== "facts" || fetched.facts.projectId !== this.options.projectId) continue;
      const result = await analyzeIssue(fetched.facts, policy, {
        interpreter: this.options.interpreter, budget: this.limitedBudget(),
        // A copy: a preview reuses cached interpretations but never adds to, or evicts from, the shared cache.
        rootTaskId: `preview:${this.options.projectId}:${issue.issueId}`, cache: new Map(this.cacheFor(issue.issueId)),
        ...(this.options.roles ? { roles: this.options.roles } : {})
      }, stored.assessment);
      if (!this.enabled || this.paused || generation !== this.generation) return { ok: false, code: "STOPPED" };
      if (result.assessment.status === "held") {
        if (result.assessment.heldReason === "budget_unavailable") return { ok: false, code: "BUDGET_HELD" };
        continue;
      }
      const before = new Map(stored.assessment.requests.map(r => [r.id, r]));
      const changes = result.assessment.requests
        .filter(r => issueIds !== undefined || before.get(r.id)?.state !== r.state)
        .map(r => ({ requestId: r.id, from: before.get(r.id)?.state ?? "new",
          to: issueIds ? [r.state,r.kind,r.deliverable].join(" · ") : r.state, reasons: [...r.reasons] }));
      issues.push({ issueId: issue.issueId, changes });
    }
    return { ok: true, issues };
  }

  /** Confirmed result version of a current issue, or null when it is not current. */
  async resultVersion(issueId: string): Promise<number | null> {
    if (!this.enabled || this.issues.get(issueId)?.phase !== "current") return null;
    return (await this.options.store.get(issueId))?.resultVersion ?? null;
  }

  /** Admin change of the daily model-call limit; null removes it. */
  setDailyLimit(limit: number | null): void {
    this.dailyLimit = limit ?? undefined;
  }

  currentPolicy(): RequestPolicy {
    return this.policy;
  }

  settings(): { mode: "automatic" | "manual"; paused: boolean; enabled: boolean; excludedLabels: string[] } {
    return { mode: this.mode, paused: this.paused, enabled: this.enabled, excludedLabels: [...this.excludedLabels] };
  }

  // ── Queries (callers still filter by the viewer's access) ──────────────────

  /** Current results only; stale, pending or failed issues are listed separately. */
  async results(): Promise<{ current: IssueAssessment[]; stale: string[] }> {
    if (!this.enabled) return { current: [], stale: [] };
    const stored = await this.options.store.list();
    const current: IssueAssessment[] = [];
    const stale: string[] = [];
    for (const record of stored) {
      const issue = this.issues.get(record.assessment.issueId);
      if (!issue || issue.phase === "excluded") continue;
      if (issue.phase === "current") current.push(record.assessment);
      else stale.push(issue.issueId);
    }
    return { current, stale: stale.sort() };
  }

  async activity(): Promise<ActivityRow[]> {
    if (!this.enabled) return [];
    const rows = await this.options.store.activity();
    return rows.filter(row => {
      const issue = this.issues.get(row.issueId);
      return issue !== undefined && issue.phase !== "excluded";
    });
  }

  /** Whether results and activity of this issue may be shown at all (enabled, tracked, not excluded). */
  isShown(issueId: string): boolean {
    const issue = this.issues.get(issueId);
    return this.enabled && issue !== undefined && issue.phase !== "excluded";
  }

  /** Processing phase of one tracked issue; callers check the viewer's access first. */
  phase(issueId: string): IssuePhase | null {
    return this.enabled ? this.issues.get(issueId)?.phase ?? null : null;
  }

  holdReason(issueId: string): Tracked["holdReason"] {
    return this.phase(issueId) === "held" ? this.issues.get(issueId)?.holdReason : undefined;
  }

  pendingIssueIds(): string[] {
    return this.ordered().filter(i => i.phase === "pending").map(i => i.issueId);
  }

  heldIssueIds(): string[] {
    return this.ordered().filter(i => i.phase === "held").map(i => i.issueId);
  }

  status(): RuntimeStatus {
    const counts: Record<IssuePhase, number> = { pending: 0, current: 0, stale: 0, held: 0, failed: 0, excluded: 0 };
    for (const issue of this.issues.values()) counts[issue.phase]++;
    const reasons: RuntimeState[] = [];
    if (!this.enabled) reasons.push("disabled");
    if (this.paused) reasons.push("paused");
    if (counts.held > 0 && !this.budgetAvailable()) reasons.push("limit_reached");
    if (this.discovery.failedAt !== null) reasons.push("check_failed");
    if (!this.discovery.done) reasons.push("initializing");
    if (this.mode === "manual") reasons.push("manual");
    if (reasons.length === 0) reasons.push("active");
    const targetTotal = counts.current + counts.pending + counts.held + counts.failed + counts.stale;
    return {
      state: reasons[0]!,
      reasons,
      discovering: !this.discovery.done,
      counts,
      targetTotal,
      complete: this.enabled && this.discovery.done && this.discovery.failedAt === null && targetTotal === counts.current,
      checkFailedAt: this.discovery.failedAt,
      lastCheckedAt: this.lastCheckedAt
    };
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private observe(summary: IssueSummary): void {
    if (summary.projectId !== this.options.projectId) return;
    this.discovery.passSeen.add(summary.issueId);
    const known = this.issues.get(summary.issueId);
    const excluded = this.isExcluded(summary.labels);
    if (!known) {
      this.issues.set(summary.issueId, {
        issueId: summary.issueId, statusCategory: summary.statusCategory, updatedAt: summary.updatedAt,
        labels: [...summary.labels], phase: excluded ? "excluded" : this.mode === "manual" ? "stale" : "pending", boost: 0, failures: 0
      });
      return;
    }
    const changed = known.updatedAt !== summary.updatedAt;
    known.statusCategory = summary.statusCategory;
    known.updatedAt = summary.updatedAt;
    known.labels = [...summary.labels];
    if (excluded) known.phase = "excluded";
    else if (changed || known.phase === "excluded") {
      this.markChanged(known);
      if (this.paused || this.mode === "manual") known.verifySources = true;
    }
  }

  /** Queues an issue again. Exclusion is decided on the next fetch, since labels may have changed. */
  private markChanged(issue: Tracked): void {
    issue.phase = this.mode === "manual" ? "stale" : "pending";
  }

  private ordered(): Tracked[] {
    const now = Date.parse(this.options.clock());
    const tier = (i: Tracked) => (i.statusCategory !== "done" || now - Date.parse(i.updatedAt) <= RECENT_MS ? 0 : 1);
    return [...this.issues.values()].sort((a, b) =>
      a.boost - b.boost || tier(a) - tier(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      || (a.issueId < b.issueId ? -1 : 1));
  }

  private isExcluded(labels: readonly string[]): boolean {
    return labels.some(label => this.excludedLabels.has(label));
  }

  private live(generation: number, issueId: string): boolean {
    const issue = this.issues.get(issueId);
    return this.enabled && !this.paused && generation === this.generation && issue !== undefined && issue.phase !== "excluded";
  }

  private async verifyAccess(issueId: string): Promise<void> {
    let fetched: Awaited<ReturnType<ProjectJiraPort["getIssue"]>>;
    try {
      fetched = await this.options.jira.getIssue(issueId);
    } catch (cause) {
      if (stops(cause)) throw cause;
      // Could not verify: keep it out of current results until the next successful read.
      const unverified = this.issues.get(issueId);
      if (unverified && unverified.phase !== "excluded") this.markChanged(unverified);
      return;
    }
    if (fetched.kind !== "facts" || fetched.facts.projectId !== this.options.projectId) {
      await this.remove(issueId);
      return;
    }
    const issue = this.issues.get(issueId);
    if (issue) {
      this.markChanged(issue);
      await this.purgeObsolete(issueId, fetched.facts);
    }
  }

  private async remove(issueId: string): Promise<void> {
    this.issues.delete(issueId);
    this.cache.delete(issueId);
    await this.options.store.remove(issueId);
  }

  private track(work: Promise<unknown>): void {
    this.background.push(work);
  }

  private utcDay(): string {
    return new Date(this.options.clock()).toISOString().slice(0, 10);
  }

  private budgetAvailable(): boolean {
    return this.dailyLimit === undefined || (this.dailyCalls.get(this.utcDay()) ?? 0) < this.dailyLimit;
  }

  /** Wraps the shared budget with the project's daily call limit (UTC day). */
  private limitedBudget(inner = this.options.budget, denied?: (reason: string) => void): BudgetPort {
    return {
      reserve: request => {
        const reservation = this.budgetAvailable() ? inner.reserve(request) : { ok: false as const, reason: "daily_limit" };
        if (reservation.ok) this.dailyCalls.set(this.utcDay(), (this.dailyCalls.get(this.utcDay()) ?? 0) + 1);
        else denied?.(reservation.reason);
        return reservation;
      },
      settle: (id, units) => inner.settle(id, units),
      release: id => inner.release(id)
    };
  }
}
