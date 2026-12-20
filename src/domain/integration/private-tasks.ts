/**
 * Adapters from the conversion lane's private-task ports to the personal workspace. Both go
 * through the owner's personal scope, so another account reads and links nothing. Notes and
 * attachments are passed so the preview can count them; the conversion mapping never includes them.
 */
import type { JiraLink, PrivateTask, PrivateTaskLinker, PrivateTaskReader } from "../conversion/index.js";
import type { TaskView, Workspace } from "../workspace/index.js";

type TaskSource = Pick<Workspace, "getTask">;

const READ_REQUEST = "integration-private-task";

async function ownedView(ws: TaskSource, installationId: string, owner: string, taskId: string): Promise<TaskView | null> {
  const result = await ws.getTask({ installationId, accountId: owner }, { requestId: READ_REQUEST, taskId });
  if (!result.ok) return null;
  const view = result.data;
  return view.ownerId === owner && view.installationId === installationId ? view : null;
}

function toPrivateTask(view: TaskView): PrivateTask {
  const jiraLink: JiraLink | null = view.jiraIssueId
    ? { issueId: view.jiraIssueId, issueKey: view.jiraIssueKey ?? view.jiraIssueId, conversionId: view.jiraConversionId ?? "" }
    : null;
  return {
    taskId: view.id,
    installationId: view.installationId,
    ownerAccountId: view.ownerId,
    version: view.version,
    title: view.title,
    description: view.description,
    dueDate: view.dueDate,
    priority: view.priority,
    notes: view.notes.trim() ? [view.notes] : [],
    attachments: view.attachments.map(a => ({ id: a.id, name: a.name })),
    chats: [],
    memoryRefs: [],
    jiraLink
  };
}

export function createPrivateTaskReader(ws: TaskSource): PrivateTaskReader {
  return {
    async read(installationId, owner, taskId) {
      const view = await ownedView(ws, installationId, owner, taskId);
      return view ? toPrivateTask(view) : null;
    }
  };
}

/**
 * Links the converted issue through the server-only workspace hook. The version check guards
 * against linking a task the user changed since the preview; the hook itself is idempotent
 * per issue and never changes the task's content.
 */
export function createPrivateTaskLinker(ws: TaskSource & Pick<Workspace, "system">): PrivateTaskLinker {
  return {
    async link(installationId, owner, taskId, expectedVersion, link) {
      const view = await ownedView(ws, installationId, owner, taskId);
      if (!view || view.version !== expectedVersion) return false;
      if (view.jiraIssueId) return view.jiraIssueId === link.issueId;
      return ws.system.linkConvertedIssue(
        { installationId, area: "personal", ownerId: owner }, taskId, link.issueId,
        { issueKey: link.issueKey, conversionId: link.conversionId }
      );
    }
  };
}
