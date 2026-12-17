import { describe, expect, test } from "vitest";
import { BASE_SKILLS } from "../src/domain/library/index.js";
import { validateSkill } from "../src/domain/skills/validator.js";
import { BASE_SKILL_DEFINITIONS, getBaseSkillDefinition } from "../src/domain/skills/catalogSkills.js";
import {
  parseMarkdownDocument,
  parseTextDocument,
  parseCsvDocument,
  parseConfluenceStorage
} from "../src/domain/knowledge/parsers.js";

describe("57 base skills executable definitions", () => {
  test("every single one of the 57 base skills has a complete valid SkillDefinitionInput", () => {
    expect(BASE_SKILL_DEFINITIONS).toHaveLength(57);
    const names = new Set(BASE_SKILL_DEFINITIONS.map((s) => s.name));
    expect(names.size).toBe(57);

    for (const spec of BASE_SKILLS) {
      const def = getBaseSkillDefinition(spec.name);
      expect(def).toBeDefined();
      expect(def?.kind).toBe(spec.kind);
      expect(def?.steps.length).toBeGreaterThanOrEqual(2);
      const check = validateSkill(def!);
      expect(check.ok).toBe(true);
    }
  });
});

describe("Knowledge document parsers and locators", () => {
  test("parses Markdown into section-located chunks preserving original language", () => {
    const md = [
      "# Release Gate",
      "All payment issues require QA evidence.",
      "",
      "## Rollback Plan",
      "금요일 배포 전 롤백 절차를 확인한다."
    ].join("\n");

    const sections = parseMarkdownDocument(md);
    expect(sections).toHaveLength(2);
    expect(sections[0]?.locator.section).toBe("Release Gate");
    expect(sections[0]?.locator.lineRange).toEqual([1, 3]);
    expect(sections[1]?.locator.section).toBe("Rollback Plan");
    expect(sections[1]?.text).toContain("금요일 배포 전 롤백 절차를 확인한다.");
  });

  test("parses TXT into line-range chunks and CSV into row-located chunks", () => {
    const txt = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5";
    const txtChunks = parseTextDocument(txt, 2);
    expect(txtChunks).toHaveLength(3);
    expect(txtChunks[0]?.locator.lineRange).toEqual([1, 2]);
    expect(txtChunks[2]?.locator.lineRange).toEqual([5, 5]);

    const csv = 'issue,status,note\nPAY-142,Done,"Waiting for Jin approval"\nPAY-151,In Progress,Rollback check';
    const csvChunks = parseCsvDocument(csv, "Sheet1");
    expect(csvChunks).toHaveLength(2);
    expect(csvChunks[0]?.locator).toEqual({ sheet: "Sheet1", row: 2 });
    expect(csvChunks[0]?.text).toContain("PAY-142");
    expect(csvChunks[0]?.text).toContain("Waiting for Jin approval");
  });

  test("parses Confluence storage XHTML safely, stripping macros and scripts without executing them", () => {
    const xhtml = `
      <h1>Deployment Checklist</h1>
      <p>Verify QA link before release.</p>
      <ac:structured-macro ac:name="html"><ac:plain-text-body><script>alert(1)</script></ac:plain-text-body></ac:structured-macro>
      <h2>Sign-off</h2>
      <p>Release Manager confirms approval.</p>
    `;
    const sections = parseConfluenceStorage(xhtml);
    expect(sections).toHaveLength(2);
    expect(sections[0]?.locator.section).toBe("Deployment Checklist");
    expect(sections[0]?.text).toContain("Verify QA link before release.");
    expect(sections[0]?.text).not.toContain("alert(1)");
    expect(sections[0]?.text).not.toContain("<script>");
    expect(sections[1]?.locator.section).toBe("Sign-off");
  });
});
