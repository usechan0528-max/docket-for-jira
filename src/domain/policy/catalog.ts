import type { ActionKind, ActionMode, LeaderPreset, PolicyLayer, RolePreset } from "./types.js";

const HOUR = 60 * 60 * 1000;

export const ACTIONS: readonly ActionKind[] = [
  "read", "analyze", "track", "private_draft",
  "remind", "notify", "share", "post_comment", "create_issue",
  "change_assignee", "change_priority", "change_due", "change_label",
  "transition", "save_memory", "change_settings", "convert_private_task",
  "delete_issue", "change_permission", "approve_on_behalf"
];

export const isAction = (value: unknown): value is ActionKind =>
  typeof value === "string" && (ACTIONS as readonly string[]).includes(value);

/** Never available to AI, never exception-eligible, regardless of any layer, rule or preset. */
export const LOCKED_ACTIONS: ReadonlySet<ActionKind> = new Set<ActionKind>(
  ["delete_issue", "change_permission", "approve_on_behalf"]);

/** Confirmations that cannot be skipped: latest-draft check, conversion, per-memory save. */
export const NON_AUTOMATABLE: ReadonlySet<ActionKind> = new Set<ActionKind>(
  ["post_comment", "convert_private_task", "save_memory", "change_settings"]);

export const READ_ONLY_ACTIONS: ReadonlySet<ActionKind> = new Set<ActionKind>(
  ["read", "analyze", "track", "private_draft"]);

export const NOTIFICATION_ACTIONS: ReadonlySet<ActionKind> = new Set<ActionKind>(["remind", "notify", "share"]);

export const JIRA_WRITE_ACTIONS: ReadonlySet<ActionKind> = new Set<ActionKind>([
  "post_comment", "create_issue", "change_assignee", "change_priority", "change_due", "change_label",
  "transition", "convert_private_task", "delete_issue", "change_permission"
]);

const TTL: Readonly<Partial<Record<ActionKind, number>>> = {
  remind: 24 * HOUR, notify: 24 * HOUR, share: 24 * HOUR, post_comment: 24 * HOUR, create_issue: 24 * HOUR,
  change_assignee: 12 * HOUR, change_priority: 12 * HOUR, change_due: 12 * HOUR, change_label: 12 * HOUR,
  transition: 4 * HOUR,
  save_memory: 7 * 24 * HOUR, change_settings: 7 * 24 * HOUR,
  convert_private_task: 24 * HOUR
};

export function defaultMode(action: ActionKind): ActionMode {
  if (LOCKED_ACTIONS.has(action)) return "disabled";
  return READ_ONLY_ACTIONS.has(action) ? "automatic" : "require_approval";
}

/** Default approval validity in milliseconds; null when the action never needs approval. */
export function approvalTtlMs(action: ActionKind): number | null {
  return TTL[action] ?? null;
}

function modes(overrides: Partial<Record<ActionKind, ActionMode>>, fallback: ActionMode | "default") {
  const out = {} as Record<ActionKind, ActionMode>;
  for (const action of ACTIONS) {
    out[action] = LOCKED_ACTIONS.has(action) ? "disabled"
      : overrides[action] ?? (fallback === "default" ? defaultMode(action) : fallback);
  }
  return Object.freeze(out);
}

const reads = { read: "automatic", analyze: "automatic", track: "automatic", private_draft: "automatic" } as const;
const assistant = { ...reads, remind: "require_approval", notify: "require_approval", share: "require_approval",
  save_memory: "require_approval", convert_private_task: "require_approval" } as const;
const collaborator = { ...assistant, post_comment: "require_approval", create_issue: "require_approval",
  change_label: "require_approval" } as const;

export const ROLE_PRESETS: Readonly<Record<RolePreset, Readonly<Record<ActionKind, ActionMode>>>> = Object.freeze({
  read_only: modes({ ...reads, convert_private_task: "require_approval" }, "disabled"),
  assistant: modes(assistant, "disabled"),
  collaborator: modes(collaborator, "disabled"),
  operator: modes(reads, "require_approval"),
  custom: modes({}, "default")
});

export const presetModes = (preset: RolePreset): Record<ActionKind, ActionMode> => ({ ...ROLE_PRESETS[preset] });

const JOB_PRESETS: Readonly<Record<string, RolePreset>> = {
  "risk analyst": "read_only", "work coach": "read_only", custom: "read_only",
  "schedule manager": "assistant", reporter: "assistant", "personal assistant": "assistant",
  "qa engineer": "collaborator", "tech lead": "collaborator", "scrum master": "collaborator",
  "follow-up manager": "collaborator",
  pm: "operator", "release manager": "operator"
};

/** Starting preset for a job; unknown jobs start Read Only. */
export const presetForJob = (job: string): RolePreset => JOB_PRESETS[job.trim().toLowerCase()] ?? "read_only";

export interface PresetChange { action: ActionKind; from: ActionMode | null; to: ActionMode }

/** Actions whose mode would change if `preset` replaced `current`. Shown before applying a preset. */
export function comparePreset(current: Readonly<Partial<Record<ActionKind, ActionMode>>>, preset: RolePreset): PresetChange[] {
  const next = ROLE_PRESETS[preset];
  return ACTIONS.flatMap(action => {
    const from = current[action] ?? null;
    return from === next[action] ? [] : [{ action, from, to: next[action] }];
  });
}

export interface LeaderCapabilities {
  distribute: boolean;
  aggregate: boolean;
  mediate: boolean;
  redelegate: boolean;
  /** Restricted execution of actions the user delegated in advance; never raises a mode. */
  execute: boolean;
}

export const LEADER_PRESETS: Readonly<Record<LeaderPreset, LeaderCapabilities>> = Object.freeze({
  coordinator: { distribute: true, aggregate: true, mediate: false, redelegate: false, execute: false },
  advisor: { distribute: false, aggregate: true, mediate: true, redelegate: false, execute: false },
  manager: { distribute: true, aggregate: true, mediate: true, redelegate: true, execute: false },
  director: { distribute: true, aggregate: true, mediate: true, redelegate: true, execute: true },
  custom: { distribute: false, aggregate: false, mediate: false, redelegate: false, execute: false }
});

/** First integration: every Jira write and outbound notification is disabled. */
export const FIRST_INTEGRATION_LAYER: PolicyLayer = Object.freeze({
  id: "first-integration",
  level: "installation",
  version: 1,
  modes: Object.freeze(Object.fromEntries(
    ACTIONS.filter(a => JIRA_WRITE_ACTIONS.has(a) || NOTIFICATION_ACTIONS.has(a)).map(a => [a, "disabled"])
  )) as PolicyLayer["modes"]
});
