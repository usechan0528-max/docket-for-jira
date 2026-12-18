import React from "react";
import {
  AiBadge,
  ItemList,
  WorkspaceShell,
  type Density
} from "../components/Workspace";
import type { OverviewViewModel } from "../../src/domain/overview/index";
import "./overview.css";

export interface OverviewViewProps {
  readonly overview: OverviewViewModel;
  readonly onMoveWidget: (widgetId: string, direction: "up" | "down") => void;
  readonly onRestoreWidgets?: () => void;
  readonly onToggleWidget: (widgetId: string) => void;
  readonly onChangeDensity: (density: Density) => void;
  readonly onNavigate: (route: string) => void;
}

function renderWidgetSummary(item: unknown): string {
  if (!item || typeof item !== "object") {
    return String(item);
  }
  const rec = item as Record<string, unknown>;
  if (typeof rec.myDayCount === "number" && typeof rec.waitingCount === "number")
    return `${rec.myDayCount} today · ${rec.waitingCount} waiting`;
  if (typeof rec.totalAccessible === "number" && typeof rec.analyzedCount === "number" && typeof rec.staleCount === "number")
    return `${rec.analyzedCount} of ${rec.totalAccessible} analyzed · ${rec.staleCount} stale`;
  const text = [rec.issueKey, rec.title, rec.name, rec.status, rec.change, rec.severity]
    .filter((value): value is string => typeof value === "string" && !!value.trim());
  return text.join(" · ") || "Details unavailable";
}

const empty: Record<string, string> = {
  my_day: "Add a task in My Tasks to plan your day.",
  ai_teams: "Open Studio to configure a team.",
  waiting_on: "No open requests to show.",
  approval_inbox: "No decisions waiting for you.",
  top_risks: "No risks to show.",
  reports: "No reports to show.",
  agent_activity: "No recent activity to show."
};

export function OverviewView({
  overview,
  onMoveWidget,
  onToggleWidget,
  onRestoreWidgets,
  onChangeDensity,
  onNavigate
}: OverviewViewProps) {
  const density: Density = overview.density === "Compact" ? "compact" : "comfortable";
  const [editing, setEditing] = React.useState(false);
  const isPersonal = overview.viewKind === "personal_workspace";

  return (
    <WorkspaceShell density={density}>
      <section className="overview-layout" aria-label={isPersonal ? "My Workspace Overview" : "Project AI Team Overview"}>
        <header className="overview-header">
          <div>
            <h2>{isPersonal ? "My Workspace Overview" : "Project AI Team Overview"}</h2>
            <span className="docket-scope">
              {overview.scope.scopeType === "personal"
                ? "Personal"
                : `Project · ${overview.scope.projectId}`}
            </span>
          </div>
          <div className="overview-actions">
            {editing && onRestoreWidgets && <button onClick={onRestoreWidgets}>Show all widgets</button>}
            {isPersonal && <button aria-pressed={editing} onClick={() => setEditing(!editing)}>
              {editing ? "Done customizing" : "Customize"}
            </button>}
            <button
              type="button"
              aria-pressed={density === "compact"}
              onClick={() => onChangeDensity(density === "compact" ? "comfortable" : "compact")}
            >
              {density === "compact" ? "Comfortable view" : "Compact view"}
            </button>
          </div>
        </header>

        <nav className="overview-nav" aria-label="Workspace navigation">
          {overview.navigationLinks.map((link) => (
            link.id === "overview" ? <span key={link.id} aria-current="page">{link.label}</span> :
            <button key={link.id} type="button" onClick={() => onNavigate(link.route)}>
              {link.label}
            </button>
          ))}
        </nav>

        <div className="overview-grid">
          {overview.widgets.map((widget, index) => (
            <article key={widget.id} className="overview-widget" aria-label={widget.title}>
              <header className="overview-header">
                <div className="overview-actions">
                  {widget.id === "ai_teams" && <AiBadge />}
                  <h3>{widget.title}</h3>
                  <span className="docket-scope">{widget.unavailable ? "Unavailable" : widget.count}</span>
                </div>
                {isPersonal && (
                  <div hidden={!editing} className="overview-actions" role="group" aria-label={`Arrange ${widget.title}`}>
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => onMoveWidget(widget.id, "up")}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      disabled={index === overview.widgets.length - 1}
                      onClick={() => onMoveWidget(widget.id, "down")}
                    >
                      Move down
                    </button>
                    <button type="button" onClick={() => onToggleWidget(widget.id)}>
                      Hide
                    </button>
                  </div>
                )}
              </header>

              {widget.unavailable ? (
                <p className="empty-copy">Jira evidence could not be verified. Try again later.</p>
              ) : widget.items.length === 0 ? (
                <p className="empty-copy">{empty[widget.id] ?? "No items to show."}</p>
              ) : (
                <ItemList label={`${widget.title} items`}>
                  {widget.items.map((item, idx) => (
                    <li key={`${widget.id}-${idx}`}>{renderWidgetSummary(item)}</li>
                  ))}
                </ItemList>
              )}
            </article>
          ))}
        </div>

        <details className="overview-commands" aria-label="Slash command shortcuts">
          <summary>Commands ({overview.commands.length})</summary>
          <div className="overview-actions">
            {overview.commands.map((cmd) => (
              <span key={cmd.command} className="docket-scope" title={cmd.description}>
                {cmd.command} · {cmd.description}
              </span>
            ))}
          </div>
        </details>
      </section>
    </WorkspaceShell>
  );
}
