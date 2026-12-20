import React from "react";
import {
  AiBadge,
  Confirmation,
  ItemList,
  StatusNote,
  WorkspaceShell,
  type Density
} from "../components/Workspace";
import type { InsightsResult } from "../../src/domain/insights/index";
import {
  COACHING_MODES,
  type CoachExportFormat,
  type CoachingFeedbackDecision,
  type CoachingGoal,
  type CoachingPlanResult
} from "../../src/domain/coach/index";
import "./coach.css";

export interface CoachViewProps {
  readonly scopeLabel: string;
  readonly density: Density;
  readonly consentActive: boolean;
  readonly insights: InsightsResult;
  readonly coachingPlan: CoachingPlanResult;
  readonly goals: readonly CoachingGoal[];
  readonly onToggleConsent: (nextActive: boolean) => void;
  readonly onFeedback: (suggestionId: string, decision: CoachingFeedbackDecision) => void;
  readonly onExport: (format: CoachExportFormat) => void;
}

function utcTime(ms: number) {
  const date = new Date(ms);
  return Number.isFinite(date.valueOf()) ? date.toISOString().replace("T", " ").slice(0, 19) : "Unavailable";
}

/** Unknown is shown as unknown, never as zero. */
function minutes(value: number | null) {
  return value === null ? "Unknown" : `${value} min`;
}

function rate(value: number | null) {
  return value === null ? "Unknown" : `${Math.round(value * 100)}%`;
}

type Period = NonNullable<InsightsResult["metrics"]>["currentPeriod"];
const plural = (n: number, word: string, many = word + "s") => `${n} ${n === 1 ? word : many}`;
/** Below this many requests a median is shown with a caution, never as a trend. */
const MIN_MEDIAN_SAMPLE = 3;

function sampleNote(p: Period) {
  const n = Math.max(p.responseSampleCount, p.fulfillmentSampleCount);
  if (n === 0) return "No requests with recorded times";
  return `${plural(p.responseSampleCount, "reply", "replies")} / ${plural(p.fulfillmentSampleCount, "fulfilment")}` +
    (n < MIN_MEDIAN_SAMPLE ? " · too few to compare" : "");
}

function waiting(p: Period) {
  if (p.responseSampleCount === 0 && p.openUnansweredCount === 0) return "No requests with recorded times";
  return `${p.waitingMinutesUnion} min` + (p.openUnansweredCount ? ` · ${p.openUnansweredCount} still waiting` : "");
}

function deadlineChanges(p: Period) {
  const known = p.createdCount - p.deadlineChangeUnknownCount;
  if (known === 0) return p.createdCount ? "Unknown (not recorded)" : "No tasks";
  return plural(p.deadlineChangedCount, "task") + ` of ${known}` +
    (p.deadlineChangeUnknownCount ? ` · unknown for ${p.deadlineChangeUnknownCount}` : "");
}

/** Counts only. Who a dependency waits on is not shown here, and nobody is ranked. */
function repeated(p: Period) {
  if (!p.recurringBottlenecks.length) return "None found";
  return `${plural(p.recurringBottlenecks.length, "dependency", "dependencies")} (${p.recurringBottlenecks.map(b => plural(b.count, "task")).join(", ")})`;
}

function DataQuality({ insights }: { insights: InsightsResult }) {
  const q = insights.dataQuality;
  if (!q) return null;
  const parts = [`${q.sampleSize} task${q.sampleSize === 1 ? "" : "s"} in this period`];
  if (q.initialDueUnknown > 0) parts.push(`first due date unknown for ${q.initialDueUnknown}`);
  if (q.requestFactsUnknown > 0) parts.push(`request times unavailable for ${q.requestFactsUnknown}`);
  if (q.aiEvidenceUnknown > 0) parts.push(`AI run record unavailable for ${q.aiEvidenceUnknown}`);
  if (q.requestsWithTimes === 0) parts.push("no linked requests with recorded times");
  return (
    <p className="coach-muted" aria-label="Data completeness">
      Data: {parts.join(" · ")}
      {q.completeness !== null && <> · {Math.round(q.completeness * 100)}% complete</>}
    </p>
  );
}

function SampleDetails({ insights }: { insights: InsightsResult }) {
  const { provenance, metrics } = insights;
  if (!provenance || !metrics) return null;
  return (
    <details className="coach-muted" style={{ overflowWrap: "anywhere" }}>
      <summary>Source and filters · {provenance.source}</summary>
      <p>{provenance.filter} ({provenance.timeZone}) · Updated {utcTime(provenance.updatedAtMs)}</p>
      {(["current", "previous"] as const).map(period => {
        const { startMs, endMs } = provenance[period];
        const ids = metrics[period === "current" ? "currentPeriod" : "previousPeriod"].sampleTaskIds;
        return (
          <p key={period}>
            <strong>{period === "current" ? "Recent" : "Previous"} ({ids.length})</strong>
            <br />{utcTime(startMs)} – {utcTime(endMs)}
            {ids.length > 0 && <><br />{ids.join(", ")}</>}
          </p>
        );
      })}
    </details>
  );
}

export function CoachView({
  scopeLabel,
  density,
  consentActive,
  insights,
  coachingPlan,
  goals,
  onToggleConsent,
  onFeedback,
  onExport
}: CoachViewProps) {
  return (
    <WorkspaceShell density={density}>
      <section className="coach-layout" aria-label="Work Insights and Work Coach">
        <header className="coach-header">
          <div>
            <h2>Work Insights &amp; Work Coach</h2>
            <span className="docket-scope">{scopeLabel}</span>
          </div>
          {consentActive ? (
            <Confirmation
              title="Revoke Work Insights consent?"
              trigger="Revoke consent"
              confirm="Revoke now"
              onConfirm={() => onToggleConsent(false)}
            >
              Revoking consent stops coaching and removes your goals, coach settings, feedback and pending coach proposals. Your tasks are not changed.
            </Confirmation>
          ) : (
            <button className="docket-primary" type="button" onClick={() => onToggleConsent(true)}>
              Opt in to Work Insights
            </button>
          )}
        </header>

        {!consentActive ? (
          <StatusNote title="Consent required">
            Personal work analysis runs only after your explicit consent. Docket never ranks or scores team members.
          </StatusNote>
        ) : insights.status !== "ok" || !insights.metrics ? (
          <StatusNote title="No comparison available">
            Work Insights is enabled. A comparison needs accessible work from the selected periods.
          </StatusNote>
        ) : (
          <div className="coach-grid">
            <section className="coach-panel" aria-label="30-day work comparison">
              <h3>30-Day Period Comparison</h3>
              <table className="coach-table" aria-label="Work insights period comparison table">
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    <th scope="col">Recent 30 days</th>
                    <th scope="col">Previous 30 days</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Created / Completed</th>
                    <td>
                      {insights.metrics.currentPeriod.createdCount} / {insights.metrics.currentPeriod.completedCount}
                    </td>
                    <td>
                      {insights.metrics.previousPeriod.createdCount} / {insights.metrics.previousPeriod.completedCount}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Planned / Unplanned</th>
                    <td>
                      {insights.metrics.currentPeriod.plannedCount} / {insights.metrics.currentPeriod.unplannedCount}
                    </td>
                    <td>
                      {insights.metrics.previousPeriod.plannedCount} / {insights.metrics.previousPeriod.unplannedCount}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Logged time (deduplicated)</th>
                    <td>{insights.metrics.currentPeriod.loggedMinutesUnion} min</td>
                    <td>{insights.metrics.previousPeriod.loggedMinutesUnion} min</td>
                  </tr>
                  <tr>
                    <th scope="row">On time (first / current due date)</th>
                    <td>
                      {rate(insights.metrics.currentPeriod.initialDueOnTimeRate)} /{" "}
                      {rate(insights.metrics.currentPeriod.currentDueOnTimeRate)}
                    </td>
                    <td>
                      {rate(insights.metrics.previousPeriod.initialDueOnTimeRate)} /{" "}
                      {rate(insights.metrics.previousPeriod.currentDueOnTimeRate)}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">First reply / Fulfilled (median)</th>
                    <td>
                      {minutes(insights.metrics.currentPeriod.medianResponseMinutes)} /{" "}
                      {minutes(insights.metrics.currentPeriod.medianFulfillmentMinutes)}
                    </td>
                    <td>
                      {minutes(insights.metrics.previousPeriod.medianResponseMinutes)} /{" "}
                      {minutes(insights.metrics.previousPeriod.medianFulfillmentMinutes)}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Requests behind the medians</th>
                    <td>{sampleNote(insights.metrics.currentPeriod)}</td>
                    <td>{sampleNote(insights.metrics.previousPeriod)}</td>
                  </tr>
                  <tr>
                    <th scope="row">Waiting for a first reply (overlaps counted once)</th>
                    <td>{waiting(insights.metrics.currentPeriod)}</td>
                    <td>{waiting(insights.metrics.previousPeriod)}</td>
                  </tr>
                  <tr>
                    <th scope="row">Due date changed</th>
                    <td>{deadlineChanges(insights.metrics.currentPeriod)}</td>
                    <td>{deadlineChanges(insights.metrics.previousPeriod)}</td>
                  </tr>
                  <tr>
                    <th scope="row">Repeated dependencies</th>
                    <td>{repeated(insights.metrics.currentPeriod)}</td>
                    <td>{repeated(insights.metrics.previousPeriod)}</td>
                  </tr>
                </tbody>
              </table>
              <DataQuality insights={insights} />
              <SampleDetails insights={insights} />

              <p className="coach-muted">
                AI assistance:{" "}
                {insights.metrics.aiAssistance.insufficientSample
                  ? `Not enough tasks to compare (${insights.metrics.aiAssistance.assistedCount} with a recorded AI run, ${insights.metrics.aiAssistance.unassistedCount} without).`
                  : `Estimated ${insights.metrics.aiAssistance.estimatedMinutesSaved} minutes saved, from recorded AI runs and logged time.`}
              </p>
            </section>

            <section className="coach-panel" aria-label="Work Coach">
              <div className="coach-header">
                <div className="coach-row">
                  <AiBadge />
                  <h3>Work Coach</h3>
                </div>
                <span className="docket-scope">
                  Mode: {coachingPlan.mode} (cap {coachingPlan.weeklyCap}/week)
                </span>
              </div>

              <div className="coach-modes" aria-label="Coaching modes">
                {COACHING_MODES.map((m) => (
                  <span key={m} className="docket-scope">
                    {m}
                  </span>
                ))}
              </div>

              <StatusNote title="Explicit confirmation boundary">
                Accepting a suggestion does not automatically change schedules, skills, permissions, or long-term memory.
              </StatusNote>

              {goals.length > 0 && (
                <ItemList label="Personal improvement goals">
                  {goals.map((g) => (
                    <li key={g.goalId}>
                      <strong>{g.title}</strong> · {g.baselineValue} → {g.targetValue} (check-in {g.checkInDate})
                    </li>
                  ))}
                </ItemList>
              )}

              {coachingPlan.suggestions.length > 0 ? (
                <ItemList label="Coaching suggestions">
                  {coachingPlan.suggestions.map((s) => (
                    <li key={s.suggestionId} className="coach-suggestion">
                      <p>{s.observation}</p>
                      <p className="coach-muted">{s.proposedAction}</p>
                      <div className="coach-actions">
                        <button className="docket-primary" type="button" onClick={() => onFeedback(s.suggestionId, "accept")}>
                          Accept
                        </button>
                        <button type="button" onClick={() => onFeedback(s.suggestionId, "edit")}>
                          Edit
                        </button>
                        <button type="button" onClick={() => onFeedback(s.suggestionId, "later")}>
                          Later
                        </button>
                        <button type="button" onClick={() => onFeedback(s.suggestionId, "reject")}>
                          Reject
                        </button>
                      </div>
                    </li>
                  ))}
                </ItemList>
              ) : (
                <StatusNote title="No proactive suggestions right now">
                  {coachingPlan.deferredByQuietHours
                    ? "Deferred during quiet hours."
                    : coachingPlan.cappedByWeeklyLimit
                      ? "Weekly proactive coaching limit reached."
                      : "No action items detected for the current baseline."}
                </StatusNote>
              )}

              <div className="coach-actions" aria-label="Export report">
                <button type="button" onClick={() => onExport("markdown")}>
                  Export Markdown
                </button>
                <button type="button" onClick={() => onExport("csv")}>
                  Export CSV
                </button>
                <button type="button" onClick={() => onExport("pdf")}>
                  Export PDF
                </button>
              </div>
            </section>
          </div>
        )}
      </section>
    </WorkspaceShell>
  );
}
