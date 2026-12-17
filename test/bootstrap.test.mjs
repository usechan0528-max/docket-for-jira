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
