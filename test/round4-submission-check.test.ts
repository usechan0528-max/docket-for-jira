import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { evaluateSubmissionReadiness } from "../src/domain/verification/submission.js";
import { T09_CODEGEIST_2026_EXCLUSION } from "../src/domain/verification/usabilityProtocol.js";

const ROOT = resolve(import.meta.dirname, "..");

describe("Round 4 Track C — Submission kit alignment with actual build & model policy", () => {
  test("submission docs match manifest.yml App ID/modules, Round 4 Anthropic policy, T09 exclusion, and keep external gates pending", () => {
    const manifest = readFileSync(resolve(ROOT, "manifest.yml"), "utf8");
    const devpost = readFileSync(resolve(ROOT, "docs/submission/DEVPOST_SUBMISSION.md"), "utf8");
    const demo = readFileSync(resolve(ROOT, "docs/submission/SYNTHETIC_DEMO_SCRIPT.md"), "utf8");
    const storyboard = readFileSync(resolve(ROOT, "docs/submission/VIDEO_STORYBOARD.md"), "utf8");
    const checklist = readFileSync(resolve(ROOT, "docs/submission/RELEASE_CHECKLIST.md"), "utf8");

    // Extract actual App ID from manifest.yml and verify checklist + devpost match it verbatim
    const appIdMatch = manifest.match(/id:\s*(ari:cloud:ecosystem::app\/[a-f0-9-]+)/);
    expect(appIdMatch).not.toBeNull();
    const actualAppId = appIdMatch![1]!;
    expect(devpost).toContain(actualAppId);
    expect(checklist).toContain(actualAppId);

    // Round 4 Anthropic backend key policy & no silent fallback documented without exposing real secrets
    expect(devpost).toContain("ANTHROPIC_API_KEY");
    expect(devpost).toContain("https://api.anthropic.com");
    expect(devpost).toContain("no silent provider fallback");
    expect(checklist).toContain("Runs on Atlassian");
    expect(devpost).not.toContain("currently declares Forge-hosted");
    expect(devpost).toContain("3.19.0");
    expect(devpost).toContain("independent installation");
    expect(devpost).not.toContain("trigger installation emergency stop");
    expect(storyboard).toContain("withdrawal");
    expect(checklist).not.toContain("Implement server-only Anthropic");

    // Missing live links, video, Rovo decision remain explicitly pending; T09 remains excluded with 0 fabricated data
    expect(devpost).toContain("[PENDING:");
    expect(storyboard).toContain("[PENDING:");
    expect(demo).toContain("KAN-1");
    expect(demo).toContain("Never seed KAN or DD");
    expect(demo).toContain("I withdraw my approval");
    expect(T09_CODEGEIST_2026_EXCLUSION.status).toBe("excluded");
    expect(T09_CODEGEIST_2026_EXCLUSION.fabricatedParticipantCount).toBe(0);

    const audit = evaluateSubmissionReadiness({
      manifestContent: manifest,
      sourceFiles: [
        { path: "docs/submission/DEVPOST_SUBMISSION.md", content: devpost },
        { path: "docs/submission/SYNTHETIC_DEMO_SCRIPT.md", content: demo },
        { path: "docs/submission/VIDEO_STORYBOARD.md", content: storyboard },
        { path: "docs/submission/RELEASE_CHECKLIST.md", content: checklist }
      ],
      uiFiles: [],
      rovoAdopted: false,
      secondEnvironmentVerified: false,
      userApprovedExternalSubmission: false
    });
    expect(audit.readyForLocalFreeze).toBe(true);
    expect(audit.allowedToSubmitExternally).toBe(false);
    expect(audit.secretFindings).toEqual([]);
  });
});
