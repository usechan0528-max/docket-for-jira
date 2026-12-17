import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = file => readFileSync(file, "utf8");
test("phase names, step order and acceptance commands stay in sync", () => {
  for (const {dir} of JSON.parse(read("phases/index.json")).phases) {
    const base = "phases/" + dir;
    const plan = JSON.parse(read(base + "/index.json"));
    assert.equal(plan.phase, dir);
    assert.ok(plan.steps.length);
    plan.steps.forEach(({step}, i) => {
      assert.equal(step, i);
      assert.match(read(base + "/step" + step + ".md"), /npm run check/);
    });
  }
});
test("Codex, Antigravity and Claude share project rules and memory routing", () => {
  assert.equal(read("AGENTS.md"), read("CLAUDE.md"));
  assert.match(read("AGENTS.md"), /<!-- ai-memory:start -->/);
  assert.match(read(".ai-memory.toml"), /usechan0528-max-docket-for-jira/);
});

test("Antigravity can discover the phase skill and its project references", () => {
  const skill = read(".agents/skills/docket-phase/SKILL.md");
  assert.match(skill, /^---\r?\nname: docket-phase\r?\ndescription: .+\r?\n---/);
  for (const file of ["AGENTS.md", "phases/index.json", "docs/DELIVERY.md",
                      ".claude/commands/harness.md", ".claude/commands/review.md"]) {
    assert.ok(skill.includes(file) && read(file).trim(), file);
  }
  assert.match(skill, /\.harness\.lock/);
  assert.match(skill, /npm run check/);
});

test("the active Codegeist plan covers all product requirements before release", () => {
  const plan = JSON.parse(read("phases/index.json"));
  assert.equal(plan.target, "full-product");
  const expected = new Set(Array.from({length: 19}, (_, i) => "P" + String(i + 1).padStart(2, "0")));
  const covered = new Set();
  for (const {dir} of plan.phases.slice(0, -1)) {
    const phase = JSON.parse(read("phases/" + dir + "/index.json"));
    for (const step of phase.steps) {
      const brief = read("phases/" + dir + "/step" + step.step + ".md");
      assert.ok(step.requirements.length);
      for (const id of step.requirements) {
        assert.ok(brief.includes(id), dir + "/" + step.name + " missing " + id);
        covered.add(id);
      }
    }
  }
  assert.deepEqual(covered, expected);
});

test("safety and accounting precede analysis and remain in the release plan", () => {
  const {phases} = JSON.parse(read("phases/index.json"));
  const steps = phases.flatMap(({dir}) => JSON.parse(read(`phases/${dir}/index.json`)).steps);
  const order = ["safety-engine", "usage-budget", "shared-analysis", "request-engine",
    "guardian", "safety-center", "full-regression"];
  let previous = -1;
  for (const name of order) {
    const index = steps.findIndex(step => step.name === name);
    assert.ok(index > previous, `Missing or out of order: ${name}`);
    previous = index;
  }
  for (const id of ["P16", "P17", "P18", "P19"]) {
    assert.ok(steps[previous].requirements.includes(id));
    assert.ok(read("docs/PRD.md").includes("### " + id + " "));
  }
});
