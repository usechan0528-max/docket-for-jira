import assert from "node:assert/strict";
import test from "node:test";
import { readWithSchema } from "../dist/forge/bootstrap.js";

test("first storage read repairs a missing schema once without retrying mutations", async () => {
  const calls = [];
  const value = await readWithSchema(async () => {
    calls.push("read");
    if (calls.length === 1) throw {code:"SQL_EXECUTION_ERROR",context:{debug:{sqlState:"42S02",errno:1146}}};
    return 12;
  }, async () => {calls.push("schema");});
  assert.equal(value,12);
  assert.deepEqual(calls,["read","schema","read"]);
});

test("permission and timeout errors do not trigger schema changes", async () => {
  for (const code of ["APP_NOT_ENABLED","QUERY_TIMED_OUT","INVALID_SQL_QUERY","FORBIDDEN"]) {
    let created = false;
    await assert.rejects(readWithSchema(async () => {throw {code};}, async () => {created=true;}));
    assert.equal(created,false);
  }
});
