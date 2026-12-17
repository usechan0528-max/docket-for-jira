/**
 * Phase 07 Step 0 (ui-verification) surface verification contract (P01-P16).
 */

export type VerificationViewport = 1200 | 960 | 768 | 480 | 320;
export type VerificationRole = "owner" | "project_admin" | "project_member" | "read_only";
export type VerificationTheme = "light" | "dark";

export interface SurfaceCheckObservation {
  readonly surface: string;
  readonly viewport: VerificationViewport;
  readonly role: VerificationRole;
  readonly theme: VerificationTheme;
  readonly fitsHorizontally: boolean;
  readonly usesAdsTokens: boolean;
  readonly deepTealViolations: number;
  readonly duplicatesJiraChrome: boolean;
  readonly preservesOriginalQuotes: boolean;
  readonly leakedUnauthorizedItems: number;
  readonly keyboardFocusRestored: boolean;
}

export interface SurfaceVerificationReport {
  readonly ok: boolean;
  readonly viewport: VerificationViewport;
  readonly role: VerificationRole;
  readonly theme: VerificationTheme;
  readonly checkedCount: number;
  readonly failures: readonly string[];
}

export function verifySurfaces(
  viewport: VerificationViewport,
  role: VerificationRole,
  theme: VerificationTheme,
  observations: readonly SurfaceCheckObservation[]
): SurfaceVerificationReport {
  const matching = observations.filter(
    (o) => o.viewport === viewport && o.role === role && o.theme === theme
  );
  const failures: string[] = [];

  for (const obs of matching) {
    if (!obs.fitsHorizontally) failures.push(`${obs.surface}@${viewport}px: horizontal overflow`);
    if (!obs.usesAdsTokens) failures.push(`${obs.surface}: missing ADS --ds-* tokens`);
    if (obs.deepTealViolations > 0) failures.push(`${obs.surface}: Deep Teal used outside logo`);
    if (obs.duplicatesJiraChrome) failures.push(`${obs.surface}: duplicated Jira chrome`);
    if (!obs.preservesOriginalQuotes) failures.push(`${obs.surface}: original quote altered`);
    if (obs.leakedUnauthorizedItems > 0) failures.push(`${obs.surface}: leaked unauthorized data`);
    if (!obs.keyboardFocusRestored) failures.push(`${obs.surface}: dialog focus not restored`);
  }

  return {
    ok: matching.length > 0 && failures.length === 0,
    viewport,
    role,
    theme,
    checkedCount: matching.length,
    failures
  };
}
