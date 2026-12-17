import { createPrivateTasks, type PrivateTaskDeps } from "./private-tasks.js";

export type WorkspaceDeps = PrivateTaskDeps;

/** Resolver-level handlers for the personal workspace. Handlers never post to Jira. */
export function createWorkspace(deps: WorkspaceDeps) {
  const tasks = createPrivateTasks(deps);
  return { ...tasks.handlers, ai: tasks.ai };
}

export type Workspace = ReturnType<typeof createWorkspace>;
