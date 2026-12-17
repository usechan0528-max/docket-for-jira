import { z } from "zod";

const id = z.string().trim().min(1).max(255);
const identity = z.object({
  accountId: id,
  cloudId: id,
  installContext: id,
  installation: z.object({ ari: z.object({ installationId: id }) })
});

export function parseIdentity(context: unknown) {
  const result = identity.safeParse(context);
  if (!result.success) return null;
  const { accountId, cloudId, installContext, installation } = result.data;
  if (installContext !== "ari:cloud:jira::site/" + cloudId) return null;
  return { accountId, cloudId, installationId: installation.ari.installationId };
}

export const accessRequest = z.strictObject({
  scopeRef: id, cursor: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(25)
});
export const accessPage = z.strictObject({
  items: z.array(z.strictObject({ id, fields: z.array(id) })),
  total: z.number().int().nonnegative(),
  nextCursor: z.number().int().nonnegative().nullable()
});
export const notAvailable = {
  ok: false, code: "NOT_AVAILABLE", retryable: false, safeMessage: "This item is unavailable."
} as const;

type Subject = NonNullable<ReturnType<typeof parseIdentity>> & { deploymentId?: string };
type Action = "read" | "delegate" | "manage";
interface Team {
  teamId: string;
  scope: "personal" | "shared";
}
export interface Resource extends Team {
  id: string;
  installationId: string;
  cloudId: string;
  projectId?: string;
  ownerId?: string;
  accessVersion: number;
  fields: readonly string[];
  sources: readonly string[];
}

/** Fresh server-side grants for one caller and resource. Never deserialize from a bridge request. */
export interface AccessContext {
  projectId?: string;
  projectMember: boolean;
  projectAdmin: boolean;
  allowedActions: readonly Action[];
  readableSources: readonly string[];
  deployments: readonly (Team & { deploymentId: string; active: boolean })[];
  targetDeploymentId?: string;
  consent?: { resourceId: string; accessVersion: number; deployments: readonly string[]; fields: readonly string[] };
}

function eligible(deploymentId: string, resource: Resource, context: AccessContext) {
  const deployed = context.deployments.some(d =>
    d.deploymentId === deploymentId && d.active === true &&
    d.teamId === resource.teamId && d.scope === resource.scope);
  if (!deployed) return false;
  if (resource.scope === "shared") return true;
  const grant = context.consent;
  return !!grant && grant.resourceId === resource.id && grant.accessVersion === resource.accessVersion &&
    grant.deployments.includes(deploymentId) && resource.fields.every(field => grant.fields.includes(field));
}

export function authorize(subject: Subject, action: Action, resource: Resource, context: AccessContext): boolean {
  if (!subject.accountId || !resource.teamId || !subject.installationId || !subject.cloudId ||
      subject.installationId !== resource.installationId || subject.cloudId !== resource.cloudId ||
      resource.projectId !== context.projectId || !context.allowedActions.includes(action) ||
      !resource.sources.every(ref => context.readableSources.includes(ref))) return false;
  if (resource.scope === "personal") {
    if (resource.ownerId !== subject.accountId) return false;
  } else if (resource.scope === "shared") {
    if (!resource.projectId || context.projectMember !== true) return false;
  } else return false;

  if (subject.deploymentId !== undefined &&
      (!subject.deploymentId || !eligible(subject.deploymentId, resource, context))) return false;
  switch (action) {
    case "manage":
      return subject.deploymentId === undefined && (resource.scope === "personal" || context.projectAdmin === true);
    case "delegate":
      return !!context.targetDeploymentId && context.targetDeploymentId !== subject.deploymentId &&
        eligible(context.targetDeploymentId, resource, context);
    case "read":
      return true;
    default:
      return false;
  }
}

/** Filter before aggregating. The callback resolves per-item consent for heterogeneous task lists. */
export function visiblePage(subject: Subject, items: readonly Resource[],
  resolve: AccessContext | ((item: Resource) => AccessContext | null), input: unknown) {
  const { scopeRef, cursor, limit } = accessRequest.parse(input);
  const visible = items.filter(item => {
    if (item.teamId !== scopeRef) return false;
    const grants = typeof resolve === "function" ? resolve(item) : resolve;
    return grants && authorize(subject, "read", item, grants);
  });
  const end = cursor + limit;
  return accessPage.parse({
    items: visible.slice(cursor, end).map(({ id, fields }) => ({ id, fields })),
    total: visible.length, nextCursor: end < visible.length ? end : null
  });
}
