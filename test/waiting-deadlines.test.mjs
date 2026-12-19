import test from "node:test";
import assert from "node:assert/strict";
import { waitingOn } from "../dist/domain/requests/index.js";

const midnight = "2026-12-17T15:00:00.000Z";
const request = (id, date, account = "jin-1", hour = "10") => ({
  id, state: "waiting", requesterId: "mina", responderIds: [account], displayName: "Jin",
  due: date ? { date, kind: "explicit" } : null, risks: [],
  requestedAt: "2026-12-16T" + hour + ":00:00Z"
});
const rows = [
  request("undated", null), request("today", "2026-12-18"),
  request("later", "2026-12-17", "jin-1", "11"), request("b", "2026-12-17"),
  request("earliest", "2026-12-16", "jin-2"), request("a", "2026-12-17"),
  request("future", "2026-12-19"), { ...request("review", "2026-12-15"), state: "needs_review" }
];

test("TC-C-M06: calendar rollover respects account groups and stable ties on all waiting tabs", () => {
  for (const tab of ["others", "team", "me"]) {
    const view = (now, timeZone) => waitingOn(rows, tab === "me" ? "jin-1" : "mina", tab, { now, timeZone });
    const groups = view(midnight, "Asia/Seoul");
    assert.deepEqual(groups.map(g => g.accountId), tab === "me" ? ["mina"] : ["jin-2", "jin-1"]);
    assert.deepEqual(groups.at(-1).requests.map(r => [r.id, r.bucket]), [
      ["a", "overdue"], ["b", "overdue"], ["later", "overdue"], ["today", "today"],
      ["future", "future"], ["undated", "none"]
    ]);
    for (const [now, zone] of [["2026-12-17T14:59:59.999Z", "Asia/Seoul"], [midnight, "America/Los_Angeles"]]) {
      const first = view(now, zone).at(-1).requests[0];
      assert.equal(first.bucket, "today");
      assert.ok(!first.risks.includes("overdue"));
    }
  }
});

test("TC-C-M06: waiting rows signal when their bucket relies on the UTC fallback", () => {
  for (const timeZone of [undefined, "Invalid/Zone", "UTC", "Asia/Seoul"]) {
    const first = waitingOn(rows, "mina", "others", { now: midnight, timeZone }).at(-1).requests[0];
    assert.equal(first.assumedUtc, !timeZone || timeZone === "Invalid/Zone");
    assert.equal(first.bucket, timeZone === "Asia/Seoul" ? "overdue" : "today");
  }
});
