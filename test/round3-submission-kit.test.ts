import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { evaluateSubmissionReadiness } from "../src/domain/verification/submission.js";
import {
  T09_CODEGEIST_2026_EXCLUSION,
  auditFourEntryPoints,
  evaluateT09Usability
} from "../src/domain/verification/usabilityProtocol.js";

const ROOT = resolve(import.meta.dirname, "..");

const SUBMISSION_FILES = [
  "docs/submission/DEVPOST_SUBMISSION.md",
  "docs/submission/SYNTHETIC_DEMO_SCRIPT.md",
  "docs/submission/VIDEO_STORYBOARD.md",
  "docs/submission/RELEASE_CHECKLIST.md"
] as const;

describe("Round 3 Track C — Submission kit & UI verification protocol", () => {
  test("all four English submission kit artifacts exist, contain zero secrets, and never fabricate T09 results", () => {
    const manifestContent = readFileSync(resolve(ROOT, "manifest.yml"), "utf8");
    const docs = SUBMISSION_FILES.map((relPath) => ({
      path: relPath,
      content: readFileSync(resolve(ROOT, relPath), "utf8")
    }));

    for (const doc of docs) {
      expect(doc.content.trim().length).toBeGreaterThan(200);
      // Must not leak real secrets or claim external submission already happened
      expect(doc.content).not.toMatch(/\bsk-[A-Za-z0-9]{20,}\b/);
      expect(doc.content).not.toMatch(/\bATATT3x[A-Za-z0-9_-]{20,}\b/);
      expect(doc.content).not.toMatch(/\bghp_[A-Za-z0-9]{20,}\b/);
    }

    const devpost = docs[0]!.content;
    const checklist = docs[3]!.content;
    expect(devpost).toContain("Apps for Software Teams");
    expect(devpost).toContain("excluded");
    expect(checklist).toContain("Explicit User Approval Gate");
    expect(checklist).toContain("Excluded for Codegeist 2026");

    const audit = evaluateSubmissionReadiness({
      manifestContent,
      sourceFiles: docs,
      uiFiles: [],
      rovoAdopted: false,
      secondEnvironmentVerified: false,
      userApprovedExternalSubmission: false
    });
    expect(audit.readyForLocalFreeze).toBe(true);
    expect(audit.allowedToSubmitExternally).toBe(false);
    expect(audit.secretFindings).toEqual([]);
  });

  test("usability protocol records T09 Codegeist 2026 exclusion cleanly and audits all four entry points", () => {
    expect(T09_CODEGEIST_2026_EXCLUSION.status).toBe("excluded");
    expect(T09_CODEGEIST_2026_EXCLUSION.fabricatedParticipantCount).toBe(0);

    const t09Report = evaluateT09Usability([]);
    expect(t09Report.status).toBe("not_measured");
    expect(t09Report.measuredCount).toBe(0);

    const summary = auditFourEntryPoints([
      {
        entryPoint: "jira:globalPage",
        title: "My Workspace",
        lightThemeVerified: true,
        darkThemeVerified: true,
        compactComfortableVerified: true,
        viewportsVerified: [1200, 960, 768, 480, 320],
        keyboardFocusVerified: true,
        longBilingualTextVerified: true,
        emptyAndErrorStatesVerified: true,
        accessibleChartTablesVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      },
      {
        entryPoint: "jira:projectPage",
        title: "Project AI Team",
        lightThemeVerified: true,
        darkThemeVerified: true,
        compactComfortableVerified: true,
        viewportsVerified: [1200, 960, 768, 480, 320],
        keyboardFocusVerified: true,
        longBilingualTextVerified: true,
        emptyAndErrorStatesVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      },
      {
        entryPoint: "jira:projectSettingsPage",
        title: "Agent Settings",
        lightThemeVerified: true,
        darkThemeVerified: true,
        compactComfortableVerified: true,
        viewportsVerified: [1200, 960, 768, 480, 320],
        keyboardFocusVerified: true,
        emptyAndErrorStatesVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      },
      {
        entryPoint: "jira:issuePanel",
        title: "Completion Check",
        lightThemeVerified: true,
        darkThemeVerified: true,
        compactComfortableVerified: true,
        viewportsVerified: [320],
        keyboardFocusVerified: true,
        longBilingualTextVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      },
      {
        entryPoint: "project_fallback_readonly",
        title: "Project Issue Lookup Fallback",
        lightThemeVerified: true,
        darkThemeVerified: true,
        compactComfortableVerified: true,
        viewportsVerified: [1200, 960, 768, 480, 320],
        keyboardFocusVerified: true,
        revocationClearedVerified: true,
        englishUiWithOriginalQuotes: true
      }
    ]);
    expect(summary.allEntryPointsCovered).toBe(true);
    expect(summary.failures).toEqual([]);
  });
});
