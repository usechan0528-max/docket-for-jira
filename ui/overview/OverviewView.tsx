import React from "react";
import {
  AiBadge,
  ItemList,
  StatusNote,
  WorkspaceShell,
  type Density
} from "../components/Workspace";
import type { OverviewViewModel } from "../../src/domain/overview/index";
import "./overview.css";

export interface OverviewViewProps {
  readonly overview: OverviewViewModel;
  readonly onMoveWidget: (widgetId: string, direction: "up" | "down") => void;
  readonly onToggleWidget: (widgetId: string) => void;
  readonly onChangeDensity: (density: Density) => void;
  readonly onNavigate: (route: string) => void;
}

function renderWidgetSummary(item: unknown): string {
  if (!item || typeof item !== "object") {
    return String(item);
  }
  const rec = item as Record<string, unknown>;
  const primary = rec["id"] ?? rec["issueKey"] ?? rec["name"] ?? rec["title"] ?? rec["reportId"] ?? "";
  const secondary = rec["title"] ?? rec["status"] ?? rec["change"] ?? rec["severity"] ?? "";
  if (primary && secondary && primary !== secondary) {
    return `${String(primary)} — ${String(secondary)}`;
  }
  return String(primary || secondary || JSON.stringify(item));
}

export function OverviewView({
  overview,
  onMoveWidget,
  onToggleWidget,
  onChangeDensity,
  onNavigate
}: OverviewViewProps) {
  const density: Density = overview.density === "Compact" ? "compact" : "comfortable";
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
                  <span className="docket-scope">{widget.count}</span>
                </div>
                {isPersonal && (
                  <div className="overview-actions" role="group" aria-label={`Arrange ${widget.title}`}>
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

              {widget.items.length === 0 ? (
                <StatusNote title="No accessible items">
                  Items appear here only when you have current access.
                </StatusNote>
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

        <section className="overview-commands" aria-label="Slash command shortcuts">
          <h3>Commands ({overview.commands.length})</h3>
          <div className="overview-actions">
            {overview.commands.map((cmd) => (
              <span key={cmd.command} className="docket-scope" title={cmd.description}>
                {cmd.command}
              </span>
            ))}
          </div>
        </section>
      </section>
    </WorkspaceShell>
  );
}
