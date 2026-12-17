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
test("both clients have memory routing and the same project rules", () => {
  assert.equal(read("AGENTS.md"), read("CLAUDE.md"));
  assert.match(read("AGENTS.md"), /<!-- ai-memory:start -->/);
  assert.match(read(".ai-memory.toml"), /usechan0528-max-docket-for-jira/);
});

test("the active Codegeist plan covers all product requirements before release", () => {
  const plan = JSON.parse(read("phases/index.json"));
  assert.equal(plan.target, "full-product");
  const expected = new Set(Array.from({length: 15}, (_, i) => "P" + String(i + 1).padStart(2, "0")));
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
