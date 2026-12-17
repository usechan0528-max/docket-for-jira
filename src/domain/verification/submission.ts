/**
 * Phase 07 Step 3 (submission) pre-submission checklist evaluator (docs/CODEGEIST.md).
 * Enforces explicit user approval gate before any external submission action.
 */

export interface SubmissionAuditInput {
  readonly manifestContent: string;
  readonly sourceFiles: readonly { readonly path: string; readonly content: string }[];
  readonly uiFiles: readonly { readonly path: string; readonly content: string }[];
  readonly rovoAdopted: boolean;
  readonly secondEnvironmentVerified: boolean;
  readonly userApprovedExternalSubmission: boolean;
}

export interface SubmissionAuditResult {
  readonly readyForLocalFreeze: boolean;
  readonly allowedToSubmitExternally: boolean;
  readonly requiredModulesPresent: boolean;
  readonly secretFindings: readonly string[];
  readonly demoControlFindings: readonly string[];
  readonly blockers: readonly string[];
}

const REQUIRED_MANIFEST_MODULES = [
  "jira:globalPage",
  "jira:projectPage",
  "jira:projectSettingsPage",
  "jira:issuePanel"
] as const;

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9]{20,}\b/,
  /\bATATT3x[A-Za-z0-9_-]{20,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/
];

const DEMO_ONLY_UI_STRINGS: readonly string[] = [
  "Simulate event",
  "Reset demo",
  "Switch demo role"
];

export function evaluateSubmissionReadiness(input: SubmissionAuditInput): SubmissionAuditResult {
  const requiredModulesPresent = REQUIRED_MANIFEST_MODULES.every((mod) =>
    input.manifestContent.includes(mod)
  );

  const secretFindings: string[] = [];
  for (const file of [...input.sourceFiles, ...input.uiFiles]) {
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(file.content)) {
        secretFindings.push(`Potential secret token pattern in ${file.path}`);
        break;
      }
    }
  }

  const demoControlFindings: string[] = [];
  for (const file of input.uiFiles) {
    for (const needle of DEMO_ONLY_UI_STRINGS) {
      if (file.content.includes(needle)) {
        demoControlFindings.push(`Wireframe-only control '${needle}' found in ${file.path}`);
      }
    }
  }

  const blockers: string[] = [];
  if (!requiredModulesPresent) blockers.push("Missing required Forge Jira modules in manifest.yml.");
  if (secretFindings.length > 0) blockers.push(...secretFindings);
  if (demoControlFindings.length > 0) blockers.push(...demoControlFindings);
  if (!input.secondEnvironmentVerified) {
    blockers.push("Second-environment live Jira installation verification is still pending.");
  }
  if (!input.userApprovedExternalSubmission) {
    blockers.push("Explicit user approval is required before external Devpost/Codegeist submission.");
  }

  const readyForLocalFreeze =
    requiredModulesPresent && secretFindings.length === 0 && demoControlFindings.length === 0;

  return {
    readyForLocalFreeze,
    allowedToSubmitExternally:
      readyForLocalFreeze && input.secondEnvironmentVerified && input.userApprovedExternalSubmission,
    requiredModulesPresent,
    secretFindings,
    demoControlFindings,
    blockers
  };
}
