import { createMyWork, type MyWorkDeps } from "./my-work.js";
import { createPrivateTasks } from "./private-tasks.js";

export type WorkspaceDeps = MyWorkDeps;

/**
 * Resolver-level handlers for the personal workspace (P12, P13). Handlers take a
 * server-derived caller context and never write to Jira. `ai` and `system` are
 * server-internal and must not be exposed through the bridge.
 */
export function createWorkspace(deps: WorkspaceDeps) {
  const tasks = createPrivateTasks(deps);
  const myWork = createMyWork(deps, tasks);
  return {
    ...tasks.handlers,
    ...myWork.handlers,
    ai: { ...tasks.ai, proposeCandidates: myWork.proposeCandidates },
    system: tasks.system
  };
}

export type Workspace = ReturnType<typeof createWorkspace>;
