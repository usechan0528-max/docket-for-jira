import type { SurfaceState } from './surface-contract.js';

interface JiraReference {
  id: string;
  key: string;
}

/** Both operations must use the current Forge user's Jira permissions. */
export interface SurfacePort {
  project(projectId: string): Promise<(JiraReference & { canManage: boolean }) | null>;
  issue(issueKey: string): Promise<(JiraReference & { projectId: string }) | null>;
}

const denied = { status: 'unavailable' } as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function reference(value: unknown): value is JiraReference {
  return record(value) && typeof value.id === 'string' && /^[1-9]\d*$/.test(value.id)
    && typeof value.key === 'string';
}

function matchesProject(value: unknown, projectKey: string): value is string {
  return typeof value === 'string' && value.startsWith(projectKey + '-') && /^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(value);
}

/** The server supplies the module key. Client input only selects a project subview. */
export async function resolveSurface(context: unknown, payload: unknown, port: SurfacePort): Promise<SurfaceState> {
  if (!record(context) || !record(payload)
    || typeof context.accountId !== 'string' || !context.accountId.trim()
    || typeof context.cloudId !== 'string' || !context.cloudId.trim()
    || context.installContext !== 'ari:cloud:jira::site/' + context.cloudId) return denied;

  const { moduleKey, extension } = context;
  const keys = Object.keys(payload);
  if (keys.length && moduleKey !== 'docket-project') return denied;
  if (moduleKey === 'docket-global') return { status: 'ready', surface: 'global', canManage: false };
  if (moduleKey !== 'docket-project' && moduleKey !== 'docket-settings' && moduleKey !== 'docket-issue') return denied;
  if (!record(extension) || !reference(extension.project)) return denied;
  const project = extension.project;
  if (!/^[A-Z][A-Z0-9_]*$/.test(project.key)) return denied;

  let settings = moduleKey === 'docket-settings';
  let issueKey: string | undefined;
  let issueId: string | undefined;
  if (moduleKey === 'docket-issue') {
    if (!reference(extension.issue) || !matchesProject(extension.issue.key, project.key)) return denied;
    issueKey = extension.issue.key;
    issueId = extension.issue.id;
  } else if (keys.length) {
    if (keys.length !== 1) return denied;
    if (keys[0] === 'settings' && payload.settings === true) settings = true;
    else if (keys[0] === 'issueKey' && matchesProject(payload.issueKey, project.key)) issueKey = payload.issueKey;
    else return denied;
  }

  try {
    const current = await port.project(project.id);
    if (!current || current.id !== project.id || current.key !== project.key) return denied;
    const canManage = current.canManage === true;
    if (settings && !canManage) return denied;
    if (issueKey) {
      const issue = await port.issue(issueKey);
      if (!issue || !reference(issue) || issue.projectId !== project.id || issue.key !== issueKey
        || (issueId && issue.id !== issueId)) return denied;
      return { status: 'ready', surface: 'issue', canManage, projectKey: current.key, issueKey };
    }
    return { status: 'ready', surface: settings ? 'settings' : 'project', canManage, projectKey: current.key };
  } catch {
    return denied;
  }
}
