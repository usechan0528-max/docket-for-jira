// Forge CLI ships an npm shrinkwrap. npm ci may ignore overrides in that subtree.
import { cpSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const pkg = dir => JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8"));
for (const [name, version] of Object.entries(pkg(".").overrides)) {
  assert.ok(["cross-spawn", "websocket-driver"].includes(name));
  const source = resolve("node_modules", name);
  const target = resolve("node_modules/@forge/cli/node_modules", name);
  assert.equal(realpathSync(target), target);
  assert.equal(pkg(source).version, version);
  assert.equal(pkg(target).name, name);
  if (pkg(target).version !== version && !process.argv.includes("--check")) {
    assert.deepEqual(pkg(source).dependencies, pkg(target).dependencies);
    cpSync(source, target, { recursive: true, filter: path => !path.endsWith("node_modules") });
  }
  assert.equal(pkg(target).version, version);
  console.log(name, version);
}
