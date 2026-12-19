import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { catalog } from './qa.mjs';

const root = new URL('../docs/qa/results/', import.meta.url);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const baseline = read(new URL('development/results.json', root)).results;
const owners = {
  A: ['TC-A-M02', 'TC-A-M10', 'TC-A-T01', 'TC-A-T03', 'TC-A-T06', 'TC-B-M03'],
  B: ['TC-B-M05', 'TC-B-M07', 'TC-B-T04', 'TC-B-T07', 'TC-C-M06']
};
const assigned = Object.values(owners).flat().sort();
const statuses = ['Pass', 'Fail', 'Blocked'];
const observationsAllowed = [...statuses, 'Partial'];
const installCases = ['TC-A-M10', 'TC-A-T01'];
const count = rows => Object.fromEntries(statuses.map(s => [s, rows.filter(r => r.status === s).length]));
const present = value => typeof value === 'string' && value.trim().length > 0;

function gaps(row) {
  const missing = ['build', 'role', 'expected', 'actual', 'evidence'].filter(k => !present(row[k]));
  if (/unconfirmed|unknown|pending|local/i.test(row.build)) missing.push('confirmedBuild');
  if (row.executionCounts && !(row.executionCounts.liveRuns > 0)) missing.push('liveRuns');
  if (!/^[0-9a-f]{40}$/.test(row.revision ?? '')) missing.push('revision');
  if (row.restored !== true) missing.push('restored');
  for (const site of ['QA', 'Dev']) if (row.sites?.[site] !== 'Pass') missing.push(site);
  if (installCases.includes(row.id)) {
    if (row.sites?.Clean !== undefined && row.sites.Clean !== 'Pass') missing.push('Clean');
    for (const k of ['independentTester', 'cleanInstall']) if (row[k] !== true) missing.push(k);
  }
  return missing;
}

// Bind the report-level revision and builds to the reviewed row as well. Missing
// evidence on either site must not be filled by the other site's observation.
function reviewEntry(owner, report, entry) {
  if (owner !== 'B' || !entry.observations) return entry;
  const sites = ['QA', 'Dev'];
  const join = field => sites.every(site => present(entry.observations[site]?.[field]))
    ? sites.map(site => site + ' ' + entry.observations[site][field]).join(', ') : undefined;
  const builds = report.environment?.builds;
  const confirmed = sites.every(site => Array.isArray(builds?.[site]) && builds[site].length && builds[site].every(present));
  return { ...entry, revision: report.revision,
    build: confirmed ? sites.map(site => site + ' ' + builds[site].join('/')).join(', ') : undefined,
    role: join('role'), actual: join('actual'), evidence: join('evidence') };
}

function normalize(entry) {
  const sites = entry.sites;
  const labels = { 'docket-jira-qa-2026': 'QA', 'docket-jira-dev-2026': 'Dev' };
  let named = sites;
  if (sites && typeof sites === 'object' && !Array.isArray(sites)) {
    named = Object.fromEntries(Object.entries(sites).map(([key, value]) =>
      [Object.hasOwn(labels, key) ? labels[key] : key, value]));
    assert.equal(Object.keys(named).length, Object.keys(sites).length, 'Duplicate site');
  }
  const evidence = entry.evidence ?? entry.evidenceReferences;
  return { ...entry, sites: named, revision: entry.revision ?? entry.sourceSha,
    expected: entry.expected ?? entry.expectedResult, actual: entry.actual ?? entry.actualResult,
    evidence: Array.isArray(evidence) ? evidence.filter(present).join(', ') : evidence };
}

// Agent reports are untrusted observations. Only a separately reviewed snapshot can promote a pass.
export function rollup(reports, reviews = {}) {
  const cases = catalog();
  assert.equal(cases.length, 180);
  assert.deepEqual(cases.map(c => c.id).sort(), baseline.map(r => r.id).sort());
  assert.deepEqual(assigned, baseline.filter(r => r.status === 'Blocked').map(r => r.id).sort());
  const observations = new Map();
  const candidates = [];
  const approved = [];
  for (const [owner, report] of Object.entries(reports)) {
    const entries = report.results ?? report.cases;
    assert.ok(Object.hasOwn(owners, owner) && Array.isArray(entries), 'Invalid report');
    assert.ok(!(report.results && report.cases), 'Ambiguous report');
    for (const raw of entries) {
      const entry = reviewEntry(owner, report, raw);
      const row = normalize(entry);
      assert.ok(owners[owner].includes(row.id), 'Unassigned case');
      assert.ok(!observations.has(row.id), 'Duplicate case');
      assert.ok(observationsAllowed.includes(row.status), 'Invalid status');
      if (row.sites !== undefined) {
        assert.ok(row.sites && typeof row.sites === 'object' && !Array.isArray(row.sites)
          && Object.entries(row.sites).every(([key, value]) =>
            (['QA', 'Dev'].includes(key) || (key === 'Clean' && installCases.includes(row.id))) &&
            observationsAllowed.includes(value)), 'Invalid site results');
      }
      const digest = createHash('sha256').update(JSON.stringify(entry)).digest('hex');
      const missing = gaps(row);
      const failed = row.status === 'Fail' || Object.values(row.sites ?? {}).includes('Fail');
      let status = failed ? 'Fail' : 'Blocked';
      if (!failed && row.status === 'Pass' && !missing.length) {
        if (Object.hasOwn(reviews, row.id) && reviews[row.id] === digest) {
          status = 'Pass';
          approved.push(row.id);
        } else candidates.push(row.id);
      }
      observations.set(row.id, { status, owner, digest, missing, reported: row.status });
    }
  }
  assert.deepEqual(Object.keys(reviews).sort(), approved.sort(), 'Stale or invalid review');
  const results = cases.map(({ id, prd, mode, priority, automation }) => {
    const previous = baseline.find(r => r.id === id).status;
    return { id, prd, mode, priority, automation, previous, status: previous, ...observations.get(id) };
  });
  const prd = {};
  for (let i = 1; i <= 19; i++) {
    const key = 'P' + String(i).padStart(2, '0');
    const group = results.filter(r => r.prd === key);
    prd[key] = { ...count(group), local: group.filter(r => r.mode === '로컬').length,
      model: group.filter(r => r.mode === '모델 평가').length,
      live: group.filter(r => r.mode === '실사이트').length };
  }
  return { counts: count(results), missing: assigned.filter(id => !observations.has(id)),
    candidates, approved, prd, results };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const reports = {};
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const paths = args.filter(arg => arg !== '--json');
  assert.ok(paths.length <= 3, 'Expected [A.json B.json reviews.json] [--json]');
  for (const [index, owner] of ['A', 'B'].entries()) {
    if (paths[index] === '-') continue;
    const file = paths[index] ?? new URL('round-5-live-' + owner.toLowerCase() + '/results.json', root);
    if (paths[index] || existsSync(file)) reports[owner] = read(file);
  }
  const result = rollup(reports, paths[2] ? read(paths[2]) : {});
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.table(result.prd);
    console.log('Historical and reviewed results', result.counts);
    console.log('Missing reports', result.missing, 'Awaiting review', result.candidates);
    console.table(result.results.filter(row => row.owner).map(({ id, owner, reported, status, missing }) =>
      ({ id, owner, reported, status, missing: missing.join(', ') })));
    console.log('Not a same-build release certification.');
  }
}
