import { checkInstallation, checkOverride, isRecord } from "./policy.js";
import type { GuardianPolicyStore } from "./store.js";
import {
  failure, type Area, type CallerContext, type Clock, type EffectiveGuardianPolicy, type GuardianOverrideSettings,
  type GuardianSettings, type HandlerResult, type InstallationGuardianPolicy, type OverrideLevel
} from "./types.js";

export interface ConfigureData {
  level: "installation" | OverrideLevel;
  version: number;
  /** Effective policy of the changed area; null for the installation default. */
  effective: EffectiveGuardianPolicy | null;
  settings: GuardianSettings | GuardianOverrideSettings;
}

const UNAVAILABLE = "This setting is not available.";

/**
 * guardian.configure. The caller's installation, account and roles come from the server
 * context; ownership claims in the payload are ignored. Jira administrators change the
 * installation default, project administrators their project, and everyone their own area.
 */
export async function handleGuardianConfigure(ctx: CallerContext, payload: unknown,
    deps: { store: GuardianPolicyStore; clock: Clock }): Promise<HandlerResult<ConfigureData>> {
  const requestId = isRecord(payload) && typeof payload.requestId === "string" ? payload.requestId : "";
  if (!isRecord(payload) || !requestId.trim()) return failure("INVALID_INPUT", requestId, "Request is incomplete.");
  const { idempotencyKey, targetRef, expectedVersion, input } = payload;
  if (typeof idempotencyKey !== "string" || !idempotencyKey.trim() || idempotencyKey.length > 128
    || !isRecord(targetRef) || !isRecord(input)
    || (expectedVersion !== undefined && !(Number.isSafeInteger(expectedVersion) && (expectedVersion as number) >= 0))) {
    return failure("INVALID_INPUT", requestId, "Request is incomplete.");
  }

  let level: ConfigureData["level"];
  let area: Area | null = null;
  if (targetRef.level === "installation") {
    if (ctx.jiraAdmin !== true) return failure("NOT_AVAILABLE", requestId, UNAVAILABLE);
    level = "installation";
  } else if (targetRef.level === "project") {
    const projectId = targetRef.projectId;
    if (typeof projectId !== "string" || !ctx.projectAdminOf.includes(projectId)) {
      return failure("NOT_AVAILABLE", requestId, UNAVAILABLE);
    }
    level = "project";
    area = { installationId: ctx.installationId, kind: "project", projectId };
  } else if (targetRef.level === "personal") {
    level = "personal";
    area = { installationId: ctx.installationId, kind: "personal", ownerAccountId: ctx.accountId };
  } else {
    return failure("INVALID_INPUT", requestId, "Unknown target.");
  }

  const { store } = deps;
  const replayKey = JSON.stringify([ctx.installationId, ctx.accountId, "guardian.configure", idempotencyKey]);
  const signature = JSON.stringify([level, area, expectedVersion ?? null, input]);
  const replay = await store.getReplay(replayKey);
  if (replay) {
    if (replay.signature !== signature) {
      return failure("INVALID_INPUT", requestId, "This request key was already used with different content.");
    }
    return { ok: true, data: replay.data as ConfigureData };
  }

  const installation = await store.getInstallation(ctx.installationId);
  let data: ConfigureData;
  if (level === "installation") {
    if (expectedVersion !== installation.version) return conflict(requestId);
    const settings = mergeSettings(installation.settings, input.settings);
    const adjustable = input.adjustable === undefined ? installation.adjustable : input.adjustable;
    const problem = checkInstallation(settings, adjustable);
    if (problem) return failure("INVALID_INPUT", requestId, problem);
    const next: InstallationGuardianPolicy = {
      version: installation.version + 1, settings: settings as unknown as GuardianSettings,
      adjustable: structuredClone(adjustable) as InstallationGuardianPolicy["adjustable"]
    };
    if (!await store.putInstallation(ctx.installationId, next, installation.version)) return conflict(requestId);
    data = { level, version: next.version, effective: null, settings: next.settings };
  } else {
    const target = area as Area;
    const problem = checkOverride(installation, level, input.settings);
    if (problem) return failure("INVALID_INPUT", requestId, problem);
    const current = await store.getOverride(target);
    const currentVersion = current?.version ?? 0;
    if ((expectedVersion ?? 0) !== currentVersion) return conflict(requestId);
    const settings = mergeSettings(current?.settings ?? {}, input.settings) as GuardianOverrideSettings;
    const next = { version: currentVersion + 1, settings };
    if (!await store.putOverride(target, next, currentVersion)) return conflict(requestId);
    data = { level, version: next.version, effective: await store.effective(target), settings };
  }
  await store.putReplay(replayKey, { signature, data });
  return { ok: true, data };
}

function conflict(requestId: string): HandlerResult<never> {
  return failure("VERSION_CONFLICT", requestId, "The policy changed. Reload and try again.", true);
}

function mergeSettings(base: object, change: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = structuredClone(base) as Record<string, unknown>;
  if (!isRecord(change)) return out;
  for (const [key, value] of Object.entries(change)) {
    out[key] = key === "limits" && isRecord(value) && isRecord(out.limits)
      ? { ...out.limits, ...value } : structuredClone(value);
  }
  return out;
}
