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

export function overviewCommandRoute(command: string, overview: OverviewViewModel): string | null {
  const isPersonal = overview.viewKind === "personal_workspace";
  const prefix = overview.scope.scopeType === "shared" ? `/project/${overview.scope.projectId}` : "";
  switch (command) {
    case "/task":
    case "/assign":
    case "/schedule":
      return isPersonal ? "/tasks" : null;
    case "/status":
      return isPersonal ? "/tasks" : `${prefix}/waiting`;
    case "/stop":
      return isPersonal ? "/safety" : `${prefix}/safety`;
    case "/meeting":
    case "/review":
    case "/summary":
    case "/help":
      return isPersonal ? "/messenger" : `${prefix}/messenger`;
    case "/report":
      return isPersonal ? "/insights" : `${prefix}/reports`;
    case "/skill":
      return isPersonal ? "/studio/skills" : null;
    case "/remember":
      return isPersonal ? "/studio/memory" : null;
    case "/approval":
      return isPersonal ? "/approvals" : `${prefix}/approvals`;
    default:
      return null;
  }
}

export function overviewDetail(widget:string,item:unknown){
  if(!item || typeof item!=="object") return null;
  const data=item as Record<string,unknown>;
  if(widget==="waiting_on"){
    const id=data.requestId;
    if(typeof id!=="string" || !id.trim() || id!==id.trim() || id.length>256 || typeof data.route!=="string") return null;
    const prefix=/^\/project\/[1-9]\d{0,254}\/waiting\//.exec(data.route)?.[0] ?? "/waiting/";
    const route=prefix+encodeURIComponent(id);
    if(data.route!==route && data.route!==prefix+id) return null;
    return {route,label:"Open waiting request"};
  }
  const task=widget==="my_day";
  if(!task && widget!=="approval_inbox") return null;
  const id=task?data.id:data.approvalId;
  if(typeof id!=="string" || !id.trim() || id.length>128 || id!==id.trim()) return null;
  const project=!task && typeof data.route==="string" && /^\/project\/([1-9]\d{0,254})\/approvals\//.exec(data.route);
  const prefix=task?"/tasks/":project?project[0]:"/approvals/";
  const route=prefix+encodeURIComponent(id);
  if(data.route!==route && data.route!==prefix+id) return null;
  return {route,label:task?"Open task":"Open approval"};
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
                  {widget.items.map((item, idx) => {
                    const target=overviewDetail(widget.id,item);
                    const detail=target && (isPersonal ? !target.route.startsWith("/waiting/") : widget.id==="waiting_on") && target;
                    return <li key={`${widget.id}-${idx}`}>{renderWidgetSummary(item)}{" "}
                      {detail && <button type="button" onClick={()=>onNavigate(detail.route)}>{detail.label}</button>}
                    </li>;
                  })}
                </ItemList>
              )}
            </article>
          ))}
        </div>

        <details className="overview-commands" aria-label="Slash command shortcuts">
          <summary>Commands ({overview.commands.length})</summary>
          <div className="overview-actions">
            {overview.commands.map((cmd) => {
              const route = overviewCommandRoute(cmd.command, overview);
              return route ? (
                <button
                  key={cmd.command}
                  type="button"
                  title={cmd.description}
                  onClick={() => onNavigate(route)}
                >
                  {cmd.command} · {cmd.description}
                </button>
              ) : (
                <span key={cmd.command} className="docket-scope" title={cmd.description}>
                  {cmd.command} · {cmd.description}
                </span>
              );
            })}
          </div>
        </details>
      </section>
    </WorkspaceShell>
  );
}
