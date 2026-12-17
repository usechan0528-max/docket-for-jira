/** Safe UI projection. Never forward the resolver context or Jira response. */
export type SurfaceState =
  | { status: "loading" | "unavailable" }
  | {
      status: "ready";
      surface: "global" | "project" | "settings" | "issue";
      canManage: boolean;
      projectKey?: string;
      issueKey?: string;
    };

export type SurfaceIntent = { issueKey: string } | { settings: true } | Record<string, never>;
