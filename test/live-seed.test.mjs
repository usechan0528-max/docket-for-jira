import assert from "node:assert/strict";
import { test } from "node:test";
import { ALLOWED_SITES, SETS, createClient, readConfig, runAccess, runCheck, runSeed } from "../scripts/live-seed.mjs";

const SITE = ALLOWED_SITES[0];
const ADMIN = { email: "mina@example.test", token: "admin-secret-token" };
const MEMBER = { email: "jin@example.test", token: "member-secret-token" };
const basic = ({ email, token }) => `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
const json = (status, data) => new Response(data === undefined ? null : JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

function fakeJira() {
  const users = {
    admin: { accountId: "acc-admin", displayName: "Mina Park" },
    member: { accountId: "acc-member", displayName: "Jin Kim" }
  };
  const callers = new Map([[basic(ADMIN), "admin"], [basic(MEMBER), "member"]]);
  const state = {
    issues: [],
    requests: [],
    roles: { "10001": { name: "Administrator", actors: ["acc-admin"] }, "10002": { name: "Member", actors: ["acc-member"] } }
  };
  const memberCanBrowse = () => Object.values(state.roles).some(role => role.actors.includes("acc-member"));
  const findIssue = key => state.issues.find(issue => issue.key === key);
  async function fetchImpl(url, init = {}) {
    const parsed = new URL(url);
    const method = init.method ?? "GET";
    const who = callers.get(init.headers?.Authorization);
    const body = init.body ? JSON.parse(init.body) : undefined;
    state.requests.push({ method, path: parsed.pathname, who, body });
    if (!who) return json(401, {});
    const path = parsed.pathname;
    if (path === "/rest/api/3/myself") return json(200, users[who]);
    if (path === "/rest/api/3/project/DSEED") return who === "member" && !memberCanBrowse() ? json(404, {}) : json(200, { id: "100", key: "DSEED" });
    if (path === "/rest/api/3/project/DSEED/role") {
      return json(200, Object.fromEntries(Object.entries(state.roles).map(([id, role]) => [role.name, `${SITE}/rest/api/3/project/100/role/${id}`])));
    }
    let match = path.match(/^\/rest\/api\/3\/project\/DSEED\/role\/(\d+)$/);
    if (match) {
      const role = state.roles[match[1]];
      if (method === "GET") return json(200, { id: Number(match[1]), name: role.name, actors: role.actors.map(accountId => ({ actorUser: { accountId } })) });
      if (method === "DELETE") { role.actors = role.actors.filter(id => id !== parsed.searchParams.get("user")); return json(204); }
      if (method === "POST") { role.actors.push(...body.user); return json(200, {}); }
    }
    if (path === "/rest/api/3/issue/createmeta/DSEED/issuetypes") {
      return json(200, { issueTypes: [{ id: "1", name: "Subtask", subtask: true }, { id: "2", name: "Task", subtask: false }] });
    }
    if (path === "/rest/api/3/search/jql") {
      const issues = state.issues.filter(issue => issue.labels.includes("docket-seed"));
      return json(200, { issues: issues.map(issue => ({ key: issue.key, fields: { summary: issue.summary, status: { statusCategory: { key: issue.category } } } })), isLast: true });
    }
    if (path === "/rest/api/3/issue" && method === "POST") {
      const issue = { key: `DSEED-${state.issues.length + 1}`, summary: body.fields.summary, labels: body.fields.labels, issuetype: body.fields.issuetype, category: "new", comments: [] };
      state.issues.push(issue);
      return json(201, { id: String(state.issues.length), key: issue.key });
    }
    match = path.match(/^\/rest\/api\/3\/issue\/(DSEED-\d+)(\/transitions|\/comment)?$/);
    if (match) {
      const issue = findIssue(match[1]);
      if (!issue || (who === "member" && !memberCanBrowse())) return json(404, {});
      if (!match[2]) return json(200, { key: issue.key });
      if (match[2] === "/transitions" && method === "GET") {
        return json(200, { transitions: [{ id: "11", to: { statusCategory: { key: "indeterminate" } } }, { id: "31", to: { statusCategory: { key: "done" } } }] });
      }
      if (match[2] === "/transitions") { if (body.transition.id === "31") issue.category = "done"; return json(204); }
      if (method === "GET") {
        const visible = issue.comments.filter(comment => who === "admin" || !comment.visibility);
        return json(200, { comments: visible.map(comment => ({ body: comment.body })), total: visible.length });
      }
      issue.comments.push({ author: who, body: body.body, visibility: body.visibility });
      return json(201, { id: String(issue.comments.length) });
    }
    return json(404, {});
  }
  return { state, fetchImpl };
}

function setup() {
  const jira = fakeJira();
  const config = readConfig({
    DOCKET_SEED_SITE: SITE,
    DOCKET_SEED_PROJECT: "DSEED",
    DOCKET_SEED_ADMIN_EMAIL: ADMIN.email,
    DOCKET_SEED_ADMIN_TOKEN: ADMIN.token,
    DOCKET_SEED_MEMBER_EMAIL: MEMBER.email,
    DOCKET_SEED_MEMBER_TOKEN: MEMBER.token
  });
  const clients = {
    admin: createClient({ site: config.site, ...config.admin, fetchImpl: jira.fetchImpl }),
    member: createClient({ site: config.site, ...config.member, fetchImpl: jira.fetchImpl })
  };
  const lines = [];
  return { jira, config, clients, log: line => lines.push(line), lines };
}

const writes = requests => requests.filter(request => request.method !== "GET" && request.path !== "/rest/api/3/search/jql");
const plain = adf => adf.content.flatMap(block => block.content).map(node => node.type === "mention" ? node.attrs.text : node.text).join("");

test("only the two approved test sites and a dedicated seed project are accepted", () => {
  const env = {
    DOCKET_SEED_SITE: "https://customer.atlassian.net",
    DOCKET_SEED_PROJECT: "DSEED",
    DOCKET_SEED_ADMIN_EMAIL: ADMIN.email,
    DOCKET_SEED_ADMIN_TOKEN: ADMIN.token,
    DOCKET_SEED_MEMBER_EMAIL: MEMBER.email,
    DOCKET_SEED_MEMBER_TOKEN: MEMBER.token
  };
  assert.throws(() => readConfig(env), /DOCKET_SEED_SITE/);
  assert.throws(() => readConfig({ ...env, DOCKET_SEED_SITE: SITE, DOCKET_SEED_PROJECT: "KAN" }), /dedicated/);
  assert.throws(() => readConfig({ ...env, DOCKET_SEED_SITE: SITE, DOCKET_SEED_MEMBER_TOKEN: "" }), error => {
    assert.match(error.message, /DOCKET_SEED_MEMBER_TOKEN/);
    assert.doesNotMatch(error.message, /secret-token/);
    return true;
  });
  assert.equal(readConfig({ ...env, DOCKET_SEED_SITE: `${ALLOWED_SITES[1]}/` }).site, ALLOWED_SITES[1]);
});

test("a dry run reads the site but writes nothing", async () => {
  const { jira, config, clients, log, lines } = setup();
  const result = await runSeed({ config, clients, set: "approval", step: "1", apply: false, log });
  assert.equal(result.writes, 0);
  assert.deepEqual(writes(jira.state.requests), []);
  assert.ok(lines.some(line => line.includes("would create")));
});

test("step 1 creates the Done issue and posts Mina's request with a real mention", async () => {
  const { jira, config, clients, log } = setup();
  await runSeed({ config, clients, set: "approval", step: "1", apply: true, log });
  const [issue] = jira.state.issues;
  assert.equal(jira.state.issues.length, 1);
  assert.match(issue.summary, /^\[seed:approval\/s5\] /);
  assert.deepEqual(issue.labels, ["docket-seed"]);
  assert.deepEqual(issue.issuetype, { id: "2" });
  assert.equal(issue.category, "done");
  assert.equal(issue.comments.length, 1);
  assert.equal(issue.comments[0].author, "admin");
  assert.equal(plain(issue.comments[0].body), "@Jin Kim, share security and QA results and approve the release.");
  const mention = issue.comments[0].body.content[0].content[0];
  assert.deepEqual(mention, { type: "mention", attrs: { id: "acc-member", text: "@Jin Kim" } });
});

test("rerunning a step is idempotent and later comments use the member's own account", async () => {
  const { jira, config, clients, log } = setup();
  await runSeed({ config, clients, set: "approval", step: "1", apply: true, log });
  const again = await runSeed({ config, clients, set: "approval", step: "1", apply: true, log });
  assert.equal(again.writes, 0);
  await runSeed({ config, clients, set: "approval", step: "2", apply: true, log });
  const comments = jira.state.issues[0].comments;
  assert.equal(comments.length, 2);
  assert.equal(comments[1].author, "member");
  assert.equal(plain(comments[1].body), "Security passed. QA passed. I'll review the release on Friday.");
});

test("a step cannot run before the earlier steps of its set", async () => {
  const { jira, config, clients, log } = setup();
  await runSeed({ config, clients, set: "approval", step: "1", apply: true, log });
  const before = writes(jira.state.requests).length;
  await assert.rejects(runSeed({ config, clients, set: "approval", step: "4", apply: true, log }), /approval step 2 first/);
  assert.equal(writes(jira.state.requests).length, before);
});

test("issue keys are resolved and the restricted comment is limited to the admin role", async () => {
  const { jira, config, clients, log } = setup();
  for (const step of ["1", "2", "3"]) await runSeed({ config, clients, set: "korean", step, apply: true, log });
  const pay142 = jira.state.issues.find(issue => issue.summary.startsWith("[seed:korean/pay142]"));
  assert.equal(plain(pay142.comments.at(-1).body), `방금 한 ${pay142.key} 배포 승인을 철회합니다.`);

  await runSeed({ config, clients, set: "restricted", step: "1", apply: true, log });
  const restricted = jira.state.issues.find(issue => issue.summary.startsWith("[seed:restricted/"));
  const hidden = restricted.comments.filter(comment => comment.visibility);
  assert.deepEqual(hidden.map(comment => comment.visibility), [{ type: "role", value: "Administrator" }]);
  assert.match(plain(hidden[0].body), /^PRIVATE-55/);
});

test("the bulk set creates 25 issues, then a late excluded issue in step 2", async () => {
  const { jira, config, clients, log } = setup();
  await runSeed({ config, clients, set: "bulk", step: "1", apply: true, log });
  assert.equal(jira.state.issues.length, 25);
  assert.equal(jira.state.issues.filter(issue => issue.category === "done").length, 3);
  await runSeed({ config, clients, set: "bulk", step: "2", apply: true, log });
  assert.equal(jira.state.issues.length, 26);
  assert.deepEqual(jira.state.issues.at(-1).labels, ["docket-seed", "docket-exclude"]);
  assert.equal(jira.state.issues[0].comments.length, 1);
});

test("every set step names known issues and authors", () => {
  for (const [name, set] of Object.entries(SETS)) {
    const slots = new Set(set.issues.map(issue => issue.slot));
    assert.ok(set.tcs.length > 0, name);
    for (const step of set.steps) {
      for (const slot of step.issues ?? []) assert.ok(slots.has(slot), `${name}/${step.id}/${slot}`);
      for (const comment of step.comments) {
        assert.ok(slots.has(comment.issue), `${name}/${step.id}/${comment.issue}`);
        assert.ok(["admin", "member"].includes(comment.author));
      }
    }
  }
});

test("access revoke removes the member from every project role and restore brings it back", async () => {
  const { jira, config, clients, log, lines } = setup();
  await runSeed({ config, clients, set: "restricted", step: "1", apply: true, log });
  await runAccess({ config, clients, action: "revoke", apply: true, log });
  assert.deepEqual(jira.state.roles["10002"].actors, []);
  assert.ok(lines.some(line => line.includes("member can browse the project: no")));
  await runAccess({ config, clients, action: "restore", apply: true, log });
  assert.deepEqual(jira.state.roles["10002"].actors, ["acc-member"]);
  assert.ok(lines.some(line => line.includes("member can browse the project: yes")));
});

test("check reads both accounts and never prints credentials", async () => {
  const { jira, config, clients, log, lines } = setup();
  await runCheck({ config, clients, log });
  assert.deepEqual(writes(jira.state.requests), []);
  const output = lines.join("\n");
  assert.match(output, /Mina Park/);
  assert.match(output, /Jin Kim/);
  assert.doesNotMatch(output, /secret-token|example\.test/);
});
