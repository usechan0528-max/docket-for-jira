import { recheck, plainTarget } from "./checks.js";
import { failure, recordHash } from "./model.js";
import type { ApprovalPorts, ApprovalRecord, ApprovalStore, ApprovalTarget, Executor, Failure } from "./types.js";
import type { ActionKind } from "../policy/index.js";

export interface VerifyInput {
  installationId: string;
  approvalId: string;
  /** computeChangeHash of the exact change the caller is about to execute. */
  actionHash: string;
  /** Real Jira account the write will run as (asUser). */
  actorId: string;
  /** Jira version of the target read just before execution. */
  targetVersion: string;
  now: number;
}

export interface VerifiedApproval {
  approvalId: string;
  revision: number;
  action: ActionKind;
  target: ApprovalTarget;
  executor: Executor;
  changeHash: string;
  policyVersion: string;
  expiresAt: number;
}

export type VerifyResult = { ok: true; value: VerifiedApproval } | Failure;

const verified = (r: ApprovalRecord): VerifyResult => ({ ok: true, value: {
  approvalId: r.id, revision: r.revision, action: r.action, target: { ...r.target }, executor: { ...r.executor },
  changeHash: r.changeHash, policyVersion: r.policyVersion, expiresAt: r.expiresAt
} });

const validInput = (i: VerifyInput) => !!i && [i.installationId, i.approvalId, i.actionHash, i.actorId, i.targetVersion]
  .every(v => typeof v === "string" && v.length > 0) && Number.isFinite(i.now);

function checkRecord(r: ApprovalRecord | null, input: VerifyInput, allowClaimKey?: string): VerifyResult {
  if (!r) return failure("NOT_AVAILABLE");
  if (r.status !== "approved") return failure("NOT_APPROVED");
  // Expiry applies to claim replays as well, so a late retry cannot execute after the validity window.
  if (input.now >= r.expiresAt) return failure("APPROVAL_EXPIRED");
  if (recordHash(r) !== r.changeHash) return failure("INTEGRITY_ERROR");
  if (input.actionHash !== r.changeHash) return failure("HASH_MISMATCH");
  if (input.actorId !== r.executor.userId) return failure("ACTOR_MISMATCH");
  if (input.targetVersion !== r.target.sourceVersion) return failure("TARGET_CHANGED");
  if (r.claim !== null && r.claim.key !== allowClaimKey) return failure("ALREADY_CLAIMED");
  return verified(r);
}

/**
 * Read-only gate for the Jira action lane: the approval exists in this installation, is approved and unexpired,
 * matches the exact change hash, the asUser account and the target version, and has not been claimed.
 */
export async function verifyApprovedAction(ports: { store: ApprovalStore }, input: VerifyInput): Promise<VerifyResult> {
  if (!validInput(input)) return failure("INVALID_INPUT");
  return checkRecord(await ports.store.read(input.installationId, input.approvalId), input);
}

/**
 * Verify, re-check the real user's Jira permission, current policy and live target version, then claim
 * the approval for exactly one worker. Replaying the same claimKey returns the same result.
 */
export async function claimApprovedAction(ports: ApprovalPorts, input: VerifyInput & { claimKey: string }): Promise<VerifyResult> {
  if (!validInput(input) || typeof input.claimKey !== "string" || !input.claimKey) return failure("INVALID_INPUT");
  const record = await ports.store.read(input.installationId, input.approvalId);
  if (record?.claim && record.claim.key === input.claimKey) return checkRecord(record, input, input.claimKey);
  const checked = checkRecord(record, input);
  if (!checked.ok || !record) return checked;
  const live = await ports.targets.currentVersion(plainTarget(record.target));
  if (live !== record.target.sourceVersion) return failure("TARGET_CHANGED");
  const at = ports.clock.now();
  const denied = await recheck(ports, record, at);
  if (denied) return denied;
  const next: ApprovalRecord = {
    ...record, version: record.version + 1, claim: { key: input.claimKey, at },
    history: [...record.history, { at, actorId: input.actorId, kind: "claimed", revision: record.revision }]
  };
  if (await ports.store.write(next, record.version)) return verified(next);
  const latest = await ports.store.read(input.installationId, input.approvalId);
  return latest?.claim ? (latest.claim.key === input.claimKey ? verified(latest) : failure("ALREADY_CLAIMED"))
    : failure("VERSION_CONFLICT");
}
