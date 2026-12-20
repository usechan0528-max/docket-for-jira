import type { LibraryScope } from "../library/types.js";

export type UiDensity = "Compact" | "Comfortable";

export const SLASH_COMMANDS = [
  { command: "/task", targetSurface: "my_tasks", description: "Create or manage a task" },
  { command: "/assign", targetSurface: "my_tasks", description: "Assign work to a team member" },
  { command: "/status", targetSurface: "my_tasks", description: "Inspect current task status" },
  { command: "/schedule", targetSurface: "my_tasks", description: "Schedule recurring or timed work" },
  { command: "/stop", targetSurface: "safety_center", description: "Pause or stop running work" },
  { command: "/meeting", targetSurface: "messenger", description: "Start a structured AI team meeting" },
  { command: "/review", targetSurface: "messenger", description: "Request evidence-backed peer review" },
  { command: "/report", targetSurface: "reports", description: "Generate a scoped report" },
  { command: "/summary", targetSurface: "messenger", description: "Summarize current thread or scope" },
  { command: "/skill", targetSurface: "studio_skills", description: "Run or browse Skill Library" },
  { command: "/remember", targetSurface: "studio_memory", description: "Propose a long-term memory with preview" },
  { command: "/approval", targetSurface: "approval_inbox", description: "Open pending approval requests" },
  { command: "/help", targetSurface: "messenger", description: "List currently permitted commands" }
] as const;

export const DEFAULT_PERSONAL_WIDGET_ORDER = [
  "my_day",
  "ai_teams",
  "work_status",
  "waiting_on",
  "approval_inbox",
  "top_risks"
] as const;

export interface WorkspacePreferences {
  readonly density: UiDensity;
  readonly widgetOrder: readonly string[];
  readonly hiddenWidgetIds: readonly string[];
}

export class WorkspacePreferencesStore {
  private readonly byAccount = new Map<string, WorkspacePreferences>();

  getPreferences(accountId: string): WorkspacePreferences {
    return (
      this.byAccount.get(accountId) ?? {
        density: "Comfortable",
        widgetOrder: [...DEFAULT_PERSONAL_WIDGET_ORDER],
        hiddenWidgetIds: []
      }
    );
  }

  savePreferences(accountId: string, prefs: Partial<WorkspacePreferences>): WorkspacePreferences {
    const current = this.getPreferences(accountId);
    const next: WorkspacePreferences = {
      density: prefs.density ?? current.density,
      widgetOrder: prefs.widgetOrder ? [...prefs.widgetOrder] : current.widgetOrder,
      hiddenWidgetIds: prefs.hiddenWidgetIds ? [...prefs.hiddenWidgetIds] : current.hiddenWidgetIds
    };
    this.byAccount.set(accountId, next);
    return next;
  }
}

export interface OverviewViewer {
  readonly accountId: string;
  readonly hasResourceAccess: (resourceId: string) => boolean;
}

export interface OverviewDataInput {
  readonly myDayTasks?: readonly { readonly id: string; readonly title: string; readonly route: string }[];
  readonly aiTeams?: readonly { readonly deploymentId: string; readonly name: string; readonly status: string }[];
  readonly waitingOn?: readonly { readonly requestId: string; readonly issueKey: string; readonly route: string }[];
  readonly approvals?: readonly { readonly approvalId: string; readonly issueKey: string; readonly route: string }[];
  readonly risks?: readonly { readonly riskId: string; readonly issueKey: string; readonly severity: string }[];
  readonly projectCoverage?: {
    readonly totalAccessible: number;
    readonly analyzedCount: number;
    readonly staleCount: number;
  };
  readonly reports?: readonly { readonly reportId: string; readonly title: string }[];
  readonly activities?: readonly { readonly activityId: string; readonly issueKey: string; readonly change: string }[];
}

export interface OverviewWidget {
  readonly unavailable?: boolean;
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly targetSurface: string;
  readonly items: readonly unknown[];
}

export interface OverviewViewModel {
  readonly viewKind: "personal_workspace" | "project_ai_team";
  readonly scope: LibraryScope;
  readonly density: UiDensity;
  readonly navigationLinks: readonly { readonly id: string; readonly label: string; readonly route: string }[];
  readonly widgets: readonly OverviewWidget[];
  readonly commands: typeof SLASH_COMMANDS;
}

/**
 * Builds either My Workspace Overview (personal) or Project AI Team Overview (shared).
 * Re-validates viewer access on every item before counting or exposing derived widgets,
 * and strictly prevents personal tasks from leaking into project overview.
 */
export function buildOverview(
  viewer: OverviewViewer,
  scope: LibraryScope,
  preferences: WorkspacePreferences,
  data: OverviewDataInput
): OverviewViewModel {
  const hidden = new Set(preferences.hiddenWidgetIds);
  const canSee = (id: string): boolean => viewer.hasResourceAccess(id);

  if (scope.scopeType === "shared") {
    const waiting = (data.waitingOn ?? []).filter((w) => canSee(w.issueKey));
    const risks = (data.risks ?? []).filter((r) => canSee(r.issueKey));
    const reports = data.reports ?? [];
    const activities = (data.activities ?? []).filter((a) => canSee(a.issueKey));

    const projectWidgets: OverviewWidget[] = [
      {
        id: "project_coverage",
        title: "Analysis Coverage",
        count: data.projectCoverage?.analyzedCount ?? 0,
        ...(!data.projectCoverage ? { unavailable: true } : {}),
        targetSurface: "project_settings",
        items: data.projectCoverage ? [data.projectCoverage] : []
      },
      {
        id: "waiting_on",
        title: "Waiting On",
        count: waiting.length,
        targetSurface: "project_waiting",
        items: waiting
      },
      {
        id: "risks",
        title: "Risks",
        count: risks.length,
        targetSurface: "project_risks",
        items: risks
      },
      {
        id: "reports",
        title: "Reports",
        count: reports.length,
        targetSurface: "project_reports",
        items: reports
      },
      {
        id: "agent_activity",
        title: "Agent Activity",
        count: activities.length,
        targetSurface: "project_activity",
        items: activities
      }
    ];

    return {
      viewKind: "project_ai_team",
      scope,
      density: preferences.density,
      navigationLinks: [
        { id: "overview", label: "Overview", route: `/project/${scope.projectId}` },
        { id: "messenger", label: "Messenger", route: `/project/${scope.projectId}/messenger` },
        { id: "waiting", label: "Waiting On", route: `/project/${scope.projectId}/waiting` },
        { id: "risks", label: "Risks", route: `/project/${scope.projectId}/risks` },
        { id: "reports", label: "Reports", route: `/project/${scope.projectId}/reports` },
        { id: "activity", label: "Agent Activity", route: `/project/${scope.projectId}/activity` }
      ],
      widgets: projectWidgets,
      commands: SLASH_COMMANDS
    };
  }

  // Personal Workspace Overview (never duplicates task CRUD or approval engine; links directly to Track A/B surfaces)
  const myDay = (data.myDayTasks ?? []).filter((t) => canSee(t.id));
  const aiTeams = data.aiTeams ?? [];
  const waiting = (data.waitingOn ?? []).filter((w) => canSee(w.issueKey));
  const approvals = (data.approvals ?? []).filter((a) => canSee(a.issueKey));
  const risks = (data.risks ?? []).filter((r) => canSee(r.issueKey));

  const catalog: Record<string, OverviewWidget> = {
    my_day: { id: "my_day", title: "My Day", count: myDay.length, targetSurface: "my_tasks", items: myDay },
    ai_teams: { id: "ai_teams", title: "My AI Teams", count: aiTeams.length, targetSurface: "studio", items: aiTeams },
    work_status: {
      id: "work_status",
      title: "Work Status",
      count: myDay.length + waiting.length,
      targetSurface: "my_tasks",
      items: [{ myDayCount: myDay.length, waitingCount: waiting.length }]
    },
    waiting_on: {
      id: "waiting_on",
      title: "Waiting On",
      count: waiting.length,
      targetSurface: "waiting_on",
      items: waiting
    },
    approval_inbox: {
      id: "approval_inbox",
      title: "Approval Inbox",
      count: approvals.length,
      targetSurface: "approval_inbox",
      items: approvals
    },
    top_risks: { id: "top_risks", title: "Top Risks", count: risks.length, targetSurface: "work_insights", items: risks }
  };

  const orderedIds = [
    ...preferences.widgetOrder,
    ...DEFAULT_PERSONAL_WIDGET_ORDER.filter((id) => !preferences.widgetOrder.includes(id))
  ];
  const widgets: OverviewWidget[] = [];
  for (const id of orderedIds) {
    if (hidden.has(id)) {
      continue;
    }
    const widget = catalog[id];
    if (widget) {
      widgets.push(widget);
    }
  }

  return {
    viewKind: "personal_workspace",
    scope,
    density: preferences.density,
    navigationLinks: [
      { id: "overview", label: "Overview", route: "/workspace" },
      { id: "studio", label: "AI Studio & Library", route: "/studio" },
      { id: "messenger", label: "Messenger", route: "/messenger" },
      { id: "my_tasks", label: "My Tasks", route: "/tasks" },
      { id: "approval_inbox", label: "Approval Inbox", route: "/approvals" },
      { id: "insights", label: "Work Insights", route: "/insights" }
    ],
    widgets,
    commands: SLASH_COMMANDS
  };
}
