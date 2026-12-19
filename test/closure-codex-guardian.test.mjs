import test from 'node:test';
import assert from 'node:assert/strict';
import { Guardian, resolvePolicy } from '../dist/domain/guardian/index.js';
import { PROJECT_A, deps, incident, installationPolicy } from './fixtures/guardian-scenario.mjs';

test('a changed shared revision cannot reuse an unchanged incident summary version', async () => {
  const guardian = new Guardian(deps());
  const event = incident();
  const policy = resolvePolicy(installationPolicy(), null, PROJECT_A);
  assert.equal((await guardian.reviewIncident(event, policy)).outcome.kind, 'reviewed');
  const evidence = event.evidence.map(e => ({...e, revision:'changed'}));
  const next = await guardian.reviewIncident({...event,evidence},policy);
  assert.equal(next.outcome.kind,'human_review');
  assert.equal(guardian.stats().modelCalls,1);
});
