import {
  GUARDIAN_MODES, type AdjustableField, type Area, type EffectiveGuardianPolicy, type GuardianLimits,
  type GuardianMode, type GuardianOverride, type GuardianOverrideSettings, type GuardianSettings,
  type InstallationGuardianPolicy, type OverrideLevel
} from "./types.js";

const LIMIT_KEYS: readonly (keyof GuardianLimits)[] =
  ["maxCostPerReview", "maxConcurrent", "timeoutMs", "isolateAfterFailures", "isolateAfterAlerts"];
const FIELDS: readonly AdjustableField[] = ["mode", "sensitivity", "extraRules", "reporting", "limits"];
const SENSITIVITIES = ["low", "standard", "high"] as const;
const CHANNELS = ["activity", "owner", "leader"] as const;

export function modeRank(mode: GuardianMode): number {
  return GUARDIAN_MODES.indexOf(mode);
}

/** The lower of two modes: overrides can never exceed the installation ceiling. */
export function capMode(requested: GuardianMode, ceiling: GuardianMode): GuardianMode {
  return modeRank(requested) <= modeRank(ceiling) ? requested : ceiling;
}

export function overrideLevel(area: Area): OverrideLevel {
  return area.kind === "project" ? "project" : "personal";
}

/**
 * Effective policy for one area. Teams do not carry their own copy, so existing and newly
 * created teams in the same area always resolve to the same policy. Fields the level may
 * not adjust are ignored, and numeric limits and the mode can only be tightened.
 */
export function resolvePolicy(installation: InstallationGuardianPolicy, override: GuardianOverride | null,
                              area: Area): EffectiveGuardianPolicy {
  const base = installation.settings;
  const allowed = new Set(installation.adjustable[overrideLevel(area)]);
  const o = override?.settings ?? {};
  const limits: GuardianLimits = { ...base.limits };
  if (allowed.has("limits") && o.limits) {
    for (const key of LIMIT_KEYS) {
      const value = o.limits[key];
      if (isPositiveInt(value)) limits[key] = Math.min(base.limits[key], value);
    }
  }
  const settings: GuardianSettings = {
    mode: allowed.has("mode") && o.mode && isMode(o.mode) ? capMode(o.mode, base.mode) : base.mode,
    sensitivity: allowed.has("sensitivity") && o.sensitivity && isOneOf(SENSITIVITIES, o.sensitivity)
      ? o.sensitivity : base.sensitivity,
    extraRules: allowed.has("extraRules") && o.extraRules
      ? [...new Set([...base.extraRules, ...o.extraRules])] : [...base.extraRules],
    reporting: allowed.has("reporting") && o.reporting && isOneOf(CHANNELS, o.reporting)
      ? o.reporting : base.reporting,
    limits
  };
  const version = "i" + installation.version + (override ? ".o" + override.version : "");
  return { ...settings, version, area: structuredClone(area) };
}

/** Returns an error message for an override that exceeds what the level may change. */
export function checkOverride(installation: InstallationGuardianPolicy, level: OverrideLevel,
                              settings: unknown): string | null {
  if (!isRecord(settings)) return "Settings must be an object.";
  const allowed = new Set(installation.adjustable[level]);
  for (const key of Object.keys(settings)) {
    if (!FIELDS.includes(key as AdjustableField)) return "Unknown setting " + key + ".";
    if (!allowed.has(key as AdjustableField)) return "Setting " + key + " cannot be changed at this level.";
  }
  const s = settings as GuardianOverrideSettings;
  if (s.mode !== undefined) {
    if (!isMode(s.mode)) return "Unknown mode.";
    if (modeRank(s.mode) > modeRank(installation.settings.mode)) return "Mode exceeds the administrator ceiling.";
  }
  if (s.sensitivity !== undefined && !isOneOf(SENSITIVITIES, s.sensitivity)) return "Unknown sensitivity.";
  if (s.reporting !== undefined && !isOneOf(CHANNELS, s.reporting)) return "Unknown reporting channel.";
  if (s.extraRules !== undefined && !isRuleList(s.extraRules)) return "Extra rules must be rule IDs.";
  if (s.limits !== undefined) {
    if (!isRecord(s.limits)) return "Limits must be an object.";
    for (const [key, value] of Object.entries(s.limits)) {
      if (!LIMIT_KEYS.includes(key as keyof GuardianLimits) || !isPositiveInt(value)) return "Invalid limit " + key + ".";
      if (value > installation.settings.limits[key as keyof GuardianLimits]) return "Limit " + key + " exceeds the administrator ceiling.";
    }
  }
  return null;
}

/** Validates a complete installation policy body submitted by a Jira administrator. */
export function checkInstallation(settings: unknown, adjustable: unknown): string | null {
  if (!isRecord(settings)) return "Settings must be an object.";
  const s = settings as Partial<GuardianSettings>;
  if (!s.mode || !isMode(s.mode)) return "Unknown mode.";
  if (!s.sensitivity || !isOneOf(SENSITIVITIES, s.sensitivity)) return "Unknown sensitivity.";
  if (!s.reporting || !isOneOf(CHANNELS, s.reporting)) return "Unknown reporting channel.";
  if (!isRuleList(s.extraRules)) return "Extra rules must be rule IDs.";
  if (!isRecord(s.limits)) return "Limits must be an object.";
  for (const key of LIMIT_KEYS) if (!isPositiveInt((s.limits as Record<string, unknown>)[key])) return "Invalid limit " + key + ".";
  if (!isRecord(adjustable)) return "Adjustable fields must be an object.";
  for (const level of ["project", "personal"] as const) {
    const list = (adjustable as Record<string, unknown>)[level];
    if (!Array.isArray(list) || !list.every(f => FIELDS.includes(f as AdjustableField))) return "Invalid adjustable fields.";
  }
  return null;
}

export function isMode(value: unknown): value is GuardianMode {
  return typeof value === "string" && (GUARDIAN_MODES as readonly string[]).includes(value);
}

function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isRuleList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 20
    && value.every(v => typeof v === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(v));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
