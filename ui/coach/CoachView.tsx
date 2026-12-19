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
                    <th scope="row">Response / Fulfillment median</th>
                    <td>
                      {insights.metrics.currentPeriod.medianResponseMinutes ?? "N/A"}m /{" "}
                      {insights.metrics.currentPeriod.medianFulfillmentMinutes ?? "N/A"}m
                    </td>
                    <td>
                      {insights.metrics.previousPeriod.medianResponseMinutes ?? "N/A"}m /{" "}
                      {insights.metrics.previousPeriod.medianFulfillmentMinutes ?? "N/A"}m
                    </td>
                  </tr>
                </tbody>
              </table>
              <SampleDetails insights={insights} />

              <p className="coach-muted">
                AI assistance:{" "}
                {insights.metrics.aiAssistance.insufficientSample
                  ? "Insufficient comparison samples to estimate time saved."
                  : `Estimated ${insights.metrics.aiAssistance.estimatedMinutesSaved} minutes saved.`}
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
