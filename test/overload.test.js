// The overloaded service (#232, scenarios 7a and 7b): engine/overload.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { EXPECTED_RECORD, TIMING } from '../engine/engine.js';
import { run, spreadMs, RESTART_MS } from '../engine/overload.js';
import { refusal, JITTER_ALONE_RULE, MAX_CLIENTS, OVERLOAD_ALONE_RULE } from '../engine/rules.js';
import { browserScenarios, stormScenarios } from '../scripts/scenarios.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const inStep = read('../scenarios/7a-retry-storm.json');
const spreadOut = read('../scenarios/7b-retry-storm-jitter.json');
const rows = (result, kind) => result.trace.filter(row => row.kind === kind);
const crowd = (clients, capacity, safeguards = {}) => run({ failures: { overload: { event: 'ClaimPaid', clients, capacity } }, safeguards });

test('7a and 7b are the same failure and safeguards, apart from the jitter seed', () => {
  assert.deepEqual(spreadOut.failures, inStep.failures);
  assert.deepEqual(spreadOut.safeguards, { ...inStep.safeguards, jitterSeed: spreadOut.safeguards.jitterSeed });
  assert.deepEqual(run(inStep, { jitterSeed: spreadOut.safeguards.jitterSeed }).trace, run(spreadOut).trace);
});

test('7a: every return of the crowd knocks the recovered service over, and nobody gets through', () => {
  const r = run(inStep);
  assert.equal(rows(r, 'outage').length, 1);
  assert.equal(rows(r, 'overloaded').length, inStep.safeguards.retryLimit, 'once per retry');
  assert.equal(rows(r, 'recovered').length, 1 + inStep.safeguards.retryLimit);
  assert.ok(rows(r, 'recovered').every(row => row.note === 'The service is back up, after refusing 12 requests'));
  assert.deepEqual(rows(r, 'served'), []);
  assert.deepEqual(rows(r, 'refused').map(row => row.attempt), [1, 2, 3, 4]);
  // It had recovered before each retry: the service is only down because the crowd came back.
  const overloads = rows(r, 'overloaded').map(row => row.t);
  const recoveries = rows(r, 'recovered').map(row => row.t);
  overloads.forEach((t, i) => assert.ok(recoveries[i] < t && recoveries[i + 1] === t + RESTART_MS));
  assert.deepEqual(r.dlq.map(({ eventId, attempts, reason }) => ({ eventId, attempts, reason })), [{ eventId: 'E3', attempts: 4, reason: 'retry limit (3) reached' }]);
});

test('7a: more retries do not help while the crowd stays in step', () => {
  for (const retryLimit of [0, 1, 2, 4, 5]) for (const backoff of ['none', 'fixed', 'exponential']) {
    assert.deepEqual(run(inStep, { retryLimit, backoff }).dlq.map(e => e.eventId), ['E3'], `${retryLimit} retries, ${backoff}`);
  }
});

test('7b: with spread-out retries the claim and every other client get through', () => {
  const r = run(spreadOut);
  assert.deepEqual(r.record, EXPECTED_RECORD);
  assert.equal(rows(r, 'served').length, spreadOut.failures.overload.clients - 1);
  assert.deepEqual(rows(r, 'overloaded'), []);
});

// Criterion 1: nothing says who is refused. The same scenario comes out right when the service has room for the crowd,
// and wrong as soon as it has room for one less.
test('the outcome turns on the capacity alone, at the size of the crowd', () => {
  for (let clients = 2; clients <= MAX_CLIENTS; clients++) {
    const enough = crowd(clients, clients);
    assert.equal(enough.verdict.ok, true, `${clients} clients, room for all`);
    assert.equal(rows(enough, 'served').length, clients - 1);
    assert.equal(rows(enough, 'overloaded').length, 0);
    const short = crowd(clients, clients - 1);
    assert.equal(short.verdict.ok, false, `${clients} clients, room for one less`);
    assert.equal(rows(short, 'served').length, 0, 'nobody gets through, so it does not matter who asks first');
  }
});

test('7b does not hang on its seed: 984 of the first 1,000 deliver the claim', () => {
  let delivered = 0;
  for (let jitterSeed = 1; jitterSeed <= 1000; jitterSeed++) if (run(inStep, { jitterSeed }).verdict.ok) delivered++;
  // Not all of them: spread lowers the odds of a pile-up, it does not rule one out (the lesson of 7b). docs/SCENARIOS.md has the number.
  assert.equal(delivered, 984);
});

test('the same seed gives the same trace, and another seed another one', () => {
  assert.deepEqual(run(spreadOut), run(spreadOut));
  assert.notDeepEqual(run(spreadOut, { jitterSeed: 233 }).trace, run(spreadOut).trace);
});

// OverloadTest.spreadIsTheEngines (Java) reads the same table.
test('the spread of a retry is the one recorded for both runtimes, below its backoff, and even', () => {
  for (const { seed, sender, attempt, backoff, wait } of read('./differential/spread.json')) {
    assert.equal(spreadMs(seed, sender, attempt, backoff), wait, JSON.stringify({ seed, sender, attempt, backoff }));
  }
  const tenths = Array(10).fill(0);
  for (let seed = 1; seed <= 1000; seed++) for (let sender = 1; sender <= 10; sender++) {
    const wait = spreadMs(seed, sender, 1, 1000);
    assert.ok(Number.isInteger(wait) && wait >= 0 && wait < 1000);
    tenths[Math.floor(wait / 100)]++;
  }
  for (const n of tenths) assert.ok(n > 850 && n < 1150, `about 1000 in each tenth: ${tenths}`);
});

test('a claim event that meets no storm passes through the service in its own time', () => {
  const r = run(inStep);
  const sent = TIMING.sendAt[0] + TIMING.latencyMs;
  assert.deepEqual(rows(r, 'apply').map(row => [row.eventId, row.t]), [['E1', sent + 80], ['E2', sent + 180]]);
});

test('the replay after the storm goes through', () => {
  const r = run(inStep, { replayAfterFix: true });
  assert.deepEqual(r.record, EXPECTED_RECORD);
  assert.deepEqual(r.dlq, []);
});

test('the rules name the bad field, and word the two rules that span fields', () => {
  const overload = inStep.failures.overload;
  assert.deepEqual(refusal({ failures: { overload: { ...overload, clients: 21 } } }),
    { rule: 'failures.overload.clients', reason: 'Unsupported failures.overload.clients "21"; expected a whole number from 2 to 20' });
  assert.deepEqual(refusal({ failures: { overload: { ...overload, capacity: 0 } } }),
    { rule: 'failures.overload.capacity', reason: 'Unsupported failures.overload.capacity "0"; expected a whole number from 1 to 20' });
  assert.deepEqual(refusal({ failures: { overload }, safeguards: { jitterSeed: 0 } }),
    { rule: 'safeguards.jitterSeed', reason: 'Unsupported safeguards.jitterSeed "0"; expected a whole number from 1 to 2147483647' });
  assert.deepEqual(refusal({ failures: { overload, duplicate: { event: 'ClaimPaid' } } }),
    { rule: OVERLOAD_ALONE_RULE, reason: 'failures.overload cannot be combined with another failure (duplicate)' });
  assert.deepEqual(refusal({ safeguards: { jitterSeed: 232 } }),
    { rule: JITTER_ALONE_RULE, reason: 'safeguards.jitterSeed needs failures.overload' });
  assert.equal(refusal({ failures: { overload: { ...overload, clients: 20, capacity: 20 } }, safeguards: { jitterSeed: 2 ** 31 - 1 } }), null);
});

// Criterion 4. first-twelve.json holds a hash of each trace and verdict as main had them before #232.
test('the twelve scenarios before #232 give the traces and verdicts they gave', () => {
  const before = read('./differential/first-twelve.json');
  const now = Object.fromEntries(readdirSync(new URL('../scenarios/', import.meta.url)).filter(f => /^[1-6]/.test(f)).sort()
    .map(f => read(`../scenarios/${f}`)).map(scenario => {
      const { trace, verdict } = run(scenario);
      return [scenario.id, createHash('sha256').update(JSON.stringify({ trace, verdict })).digest('hex').slice(0, 16)];
    }));
  assert.equal(Object.keys(before).length, 12);
  assert.deepEqual(now, before);
});

test('the first load lists a scenario with an overloaded service by id and title only, after checking it', () => {
  const one = { id: 'one', title: 'T', summary: 'S', lesson: 'L', failures: {}, safeguards: {} };
  assert.deepEqual(browserScenarios([one, inStep, spreadOut]), [one, { id: inStep.id, title: inStep.title }, { id: spreadOut.id, title: spreadOut.title }]);
  const { id, title, summary, failures, safeguards, lesson } = inStep;
  assert.deepEqual(stormScenarios([one, inStep]), { [id]: { id, title, summary, failures, safeguards, lesson, tags: ['service down for half a second', '12 clients call at once', 'room for 3 requests at a time'] } });
  assert.throws(() => browserScenarios([one, { ...inStep, safeguards: { jitterSeed: 0 } }]), /Scenario 7a-retry-storm: Unsupported safeguards\.jitterSeed/);
});
