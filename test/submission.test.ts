import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { evaluateSubmissionReadiness } from "../src/domain/verification/submission.js";

function collectFiles(root: string, extensions: readonly string[]): { path: string; content: string }[] {
  const results: { path: string; content: string }[] = [];
  for (const entry of readdirSync(root)) {
    if (entry === "dist" || entry === "node_modules") continue;
    const full = join(root, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectFiles(full, extensions));
    } else if (extensions.some((ext) => full.endsWith(ext))) {
      results.push({ path: full, content: readFileSync(full, "utf8") });
    }
  }
  return results;
}

describe("Phase 07 Step 3 pre-submission audit (docs/CODEGEIST.md)", () => {
  test("repository passes local freeze checks (4 Forge modules, 0 leaked secrets, 0 demo buttons) and gates external submission on explicit user approval", () => {
    const manifestContent = readFileSync("manifest.yml", "utf8");
    const sourceFiles = collectFiles("src", [".ts"]);
    const uiFiles = collectFiles("ui", [".ts", ".tsx", ".css"]);

    const audit = evaluateSubmissionReadiness({
      manifestContent,
      sourceFiles,
      uiFiles,
      rovoAdopted: false,
      secondEnvironmentVerified: false,
      userApprovedExternalSubmission: false
    });

    expect(audit.requiredModulesPresent).toBe(true);
    expect(audit.secretFindings).toEqual([]);
    expect(audit.demoControlFindings).toEqual([]);
    expect(audit.readyForLocalFreeze).toBe(true);
    // Must NEVER authorize external submission without live 2nd-env check + explicit user approval
    expect(audit.allowedToSubmitExternally).toBe(false);
  });
});
