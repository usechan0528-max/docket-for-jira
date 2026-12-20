import { compareDefinitionVersions } from "../library/library.js";
import type { RoleId, StoredDefinition } from "../library/types.js";
import type { ActionPolicyLevel, TeamActionType } from "../routing/types.js";
import type {
  PlaygroundPreviewOptions,
  PlaygroundPreviewResult,
  PlaygroundSampleInput
} from "./types.js";

function defaultPolicyResolver(action: TeamActionType): ActionPolicyLevel {
  if (action === "jira_delete" || action === "jira_permission_change" || action === "proxy_approval") {
    return "Disabled";
  }
  if (action === "read_analyze" || action === "draft_private") {
    return "Automatic";
  }
  return "Require approval";
}

function resolveParticipants(draft: StoredDefinition): readonly { readonly id: string; readonly roleId: RoleId }[] {
  if (draft.kind === "agent") {
    return [{ id: draft.definitionId, roleId: draft.roleId }];
  }
  return draft.members
    .filter((m) => !m.isHuman)
    .map((m) => ({ id: m.agentId, roleId: m.roleId }));
}

/**
 * Simulates an agent or team draft against sample input inside a strict Playground sandbox.
 * Guarantees 0 operational writes, 0 real delegations, 0 notifications, and 0 long-term memory saves.
 * When useRealModel=true, reserves and settles cost through the shared P17 BudgetPort.
 */
export async function previewDeployment(
  draft: StoredDefinition,
  sample: PlaygroundSampleInput,
  options: PlaygroundPreviewOptions = {}
): Promise<PlaygroundPreviewResult> {
  const resolver = options.policyResolver ?? defaultPolicyResolver;
  const requestedActions = sample.requestedActions ?? ["read_analyze"];

  const requiredApprovals: { action: TeamActionType; policy: ActionPolicyLevel }[] = [];
  const missingPermissions: { action: TeamActionType; policy: ActionPolicyLevel }[] = [];

  for (const action of requestedActions) {
    const policy = resolver(action);
    if (policy === "Require approval") {
      requiredApprovals.push({ action, policy });
    } else if (policy === "Disabled") {
      missingPermissions.push({ action, policy });
    }
  }

  // Filter evidence strictly by accessibility so unauthorized sources never enter prompt or output
  const allSources = sample.evidenceSources ?? [];
  const accessibleSources = allSources.filter((src) => src.accessible);
  const usedEvidenceIds = accessibleSources.map((src) => src.sourceId);
  const excludedEvidenceCount = allSources.length - accessibleSources.length;

  const expectedParticipants = resolveParticipants(draft);
  const versionDiff =
    options.previousVersion && options.previousVersion.definitionId === draft.definitionId
      ? compareDefinitionVersions(options.previousVersion, draft)
      : null;

  const estimatedCostCents = sample.estimatedCostCents ?? (options.useRealModel ? 25 : 0);

  if (options.useRealModel) {
    if (!options.budgetPort || !options.modelPort) {
      throw new Error("INVALID_INPUT: Real-model playground trials require both budgetPort and modelPort.");
    }
    const reservation = options.budgetPort.reserve(estimatedCostCents);
    if (!reservation.ok) {
      return {
        sandboxMode: true,
        status: "budget_held",
        errorCode: "BUDGET_HELD",
        definitionId: draft.definitionId,
        definitionVersion: draft.version,
        expectedParticipants,
        usedEvidenceIds,
        excludedEvidenceCount,
        simulatedOutput: "Playground real-model trial held due to shared budget limit.",
        requiredApprovals,
        missingPermissions,
        cost: {
          useRealModel: true,
          estimatedCostCents,
          actualCostCents: 0,
          reservationId: null,
          inputTokens: 0,
          outputTokens: 0
        },
        sideEffects: {
          operationalWrites: 0,
          realDelegations: 0,
          notificationsSent: 0,
          longTermMemoriesSaved: 0
        },
        versionDiff
      };
    }

    const modelRes = await options.modelPort.runPreview({
      prompt: sample.prompt,
      definitionName: draft.name,
      accessibleSourceIds: usedEvidenceIds
    });

    options.budgetPort.settle(
      reservation.reservationId,
      modelRes.actualCostCents,
      reservation.reservedCents
    );

    return {
      sandboxMode: true,
      status: "completed",
      definitionId: draft.definitionId,
      definitionVersion: draft.version,
      expectedParticipants,
      usedEvidenceIds,
      excludedEvidenceCount,
      simulatedOutput: modelRes.text,
      requiredApprovals,
      missingPermissions,
      cost: {
        useRealModel: true,
        estimatedCostCents,
        actualCostCents: modelRes.actualCostCents,
        reservationId: reservation.reservationId,
        inputTokens: modelRes.inputTokens,
        outputTokens: modelRes.outputTokens
      },
      sideEffects: {
        operationalWrites: 0,
        realDelegations: 0,
        notificationsSent: 0,
        longTermMemoriesSaved: 0
      },
      versionDiff
    };
  }

  // Deterministic offline sandbox simulation (0 real model cost, 0 live side effects)
  return {
    sandboxMode: true,
    status: "completed",
    definitionId: draft.definitionId,
    definitionVersion: draft.version,
    expectedParticipants,
    usedEvidenceIds,
    excludedEvidenceCount,
    simulatedOutput: `[Sandbox Preview] ${draft.name} evaluated "${sample.prompt}" with ${usedEvidenceIds.length} accessible evidence source(s).`,
    requiredApprovals,
    missingPermissions,
    cost: {
      useRealModel: false,
      estimatedCostCents: 0,
      actualCostCents: 0,
      reservationId: null,
      inputTokens: 0,
      outputTokens: 0
    },
    sideEffects: {
      operationalWrites: 0,
      realDelegations: 0,
      notificationsSent: 0,
      longTermMemoriesSaved: 0
    },
    versionDiff
  };
}
