import { decideAction } from "../policy/index.js";
import { failure } from "./model.js";
import type { ApprovalPorts, ApprovalRecord, Executor, Failure } from "./types.js";
import type { ActionKind, PolicyDecision } from "../policy/index.js";

type Target = { projectId: string; issueKey?: string };

export const plainTarget = (t: Target): Target =>
  t.issueKey === undefined ? { projectId: t.projectId } : { projectId: t.projectId, issueKey: t.issueKey };

/** Re-read the executor's real Jira permission and the current policy, then decide. */
export async function evaluate(ports: Pick<ApprovalPorts, "permissions" | "policy">, input: {
  installationId: string; executor: Executor; initiatedBy: "user" | "ai"; action: ActionKind; target: Target;
  now: number; event?: string;
}): Promise<PolicyDecision> {
  const target = plainTarget(input.target);
  const [jiraPermission, loaded] = await Promise.all([
    ports.permissions.jiraPermission(input.executor.userId, input.action, target),
    ports.policy.load(input.installationId, target, input.executor)
  ]);
  return decideAction(loaded.policy, {
    actor: input.executor.kind === "ai"
      ? { kind: "ai", userId: input.executor.userId, agentId: input.executor.agentId ?? "" }
      : { kind: "user", userId: input.executor.userId },
    initiatedBy: input.initiatedBy, action: input.action, target, now: input.now,
    jiraPermission, usage: loaded.usage,
    ...(loaded.leader ? { leader: loaded.leader } : {}),
    ...(input.event !== undefined ? { event: input.event } : {})
  });
}

/** Policy and permission re-check for an existing record. Returns a failure, or null when still allowed. */
export async function recheck(ports: Pick<ApprovalPorts, "permissions" | "policy">, record: ApprovalRecord,
  now: number): Promise<Failure | null> {
  const decision = await evaluate(ports, {
    installationId: record.installationId, executor: record.executor, initiatedBy: record.initiatedBy,
    action: record.action, target: record.target, now
  });
  return decision.outcome === "deny" ? failure(decision.code ?? "POLICY_DENIED") : null;
}
