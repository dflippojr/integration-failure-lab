// Issue #199: the README repeats numbers that the code owns. These tests keep the README's copies equal to the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { run } from '../engine/engine.js';
import { combinations } from './differential/combos.mjs';

const root = new URL('../', import.meta.url);
const read = f => readFileSync(new URL(f, root), 'utf8');
const readme = read('README.md');
const pages = ['README.md', 'AGENTS.md', ...readdirSync(new URL('docs/', root)).filter(f => f.endsWith('.md')).map(f => `docs/${f}`)];
const pkg = JSON.parse(read('package.json'));
// The engines floor is a bare ">=major.minor" or ">=major.minor.patch".
const floor = pkg.engines.node.match(/^>=(\d+)\.(\d+)(?:\.(\d+))?$/);

test('the README combination total is combinations().length', () => {
  const m = readme.match(/checks a generated subset of it, ([\d,]+) combinations\b/);
  assert.ok(m, 'README states the differential combination total');
  assert.equal(Number(m[1].replaceAll(',', '')), combinations().length);
});

test('the README Node floor is the major and minor of package.json engines.node', () => {
  assert.ok(floor, `engines.node is a >= floor, got ${pkg.engines.node}`);
  const status = readme.split('\n').find(line => line.startsWith('**Status:**'));
  const m = status?.match(/Node (\d+\.\d+)\+/);
  assert.ok(m, 'the README status line states its Node floor');
  assert.equal(m[1], `${floor[1]}.${floor[2]}`);
});

test('.nvmrc satisfies the engines.node floor', () => {
  assert.ok(floor, `engines.node is a >= floor, got ${pkg.engines.node}`);
  const pinned = read('.nvmrc').trim().split('.').map(Number);
  const minimum = [floor[1], floor[2], floor[3] ?? 0].map(Number);
  const cmp = [0, 1, 2].map(i => pinned[i] - minimum[i]).find(d => d !== 0) ?? 0;
  assert.ok(cmp >= 0, `.nvmrc pins ${pinned.join('.')}, below the floor ${minimum.join('.')}`);
});

// #219: run() stopped validating with #196, but this sentence still said it refuses the scenario.
test('SCENARIOS.md names where a scenario with both payload faults on one event is refused, and not run()', () => {
  const sentences = read('docs/SCENARIOS.md').split(/(?<=\.)\s+/);
  const at = sentences.findIndex(s => s.startsWith('A scenario that sets both on the same event'));
  assert.notEqual(at, -1, 'docs/SCENARIOS.md has the sentence about both faults on the same event');
  assert.match(sentences[at], /`refusal\(\)` in `engine\/rules\.js`/);
  assert.match(sentences[at], /`Scenario\.fromMap` in Java/);
  assert.doesNotMatch(sentences[at], /`run` in the engine/);
  assert.match(sentences[at + 1], /^`run\(\)` itself does not check/);
});

// The same slip anywhere else: only refusal(), checkedRun() and Scenario.fromMap refuse a scenario, so a sentence that
// names the engine's run next to a refusal must deny it. The first assertion ties the words to what run() does.
test('no page says that run() refuses a scenario, and it does not', () => {
  const both = { id: 'x', failures: { poison: { event: 'ClaimPaid' }, schemaChange: { event: 'ClaimPaid' } } };
  assert.doesNotThrow(() => run(both));
  const claims = pages.flatMap(page => read(page).split(/(?<=\.)\s+|\n{2,}/).map(sentence => ({ page, sentence })))
    .filter(({ sentence }) => /`(?:engine\.)?run(?:\([^`]*\))?`/.test(sentence)
      && /\b(?:refuse|reject|validate|throw|check)(?:s|es|ed)?\b/.test(sentence) && !/\b(?:not|no|never)\b|`checkedRun\(/.test(sentence));
  assert.deepEqual(claims, []);
});

// #220: two quirks the code keeps on purpose. test/engine.test.js shows that the first statement is true.
test('SCENARIOS.md says payload faults only matter on ClaimPaid, and the README says very small scales are a smoke test', () => {
  assert.match(read('docs/SCENARIOS.md'), /only have an effect on `ClaimPaid`, the one event with an amount\. On `ClaimSubmitted` and `ClaimAccepted` they are accepted and change nothing\./);
  assert.match(readme, /0\.25 is the scale the checks use\. Very small scales are a smoke test only/);
});

// #238: both numbers had gone stale. The version is java/pom.xml's to state, and "earlier scenarios" is history, not a count.
test('no page names a Spring Boot version', () => {
  assert.deepEqual(pages.filter(page => /Spring Boot v?\d/.test(read(page))), []);
});

test('every page that counts the scenarios counts the files in scenarios/', () => {
  const words = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
  const total = readdirSync(new URL('scenarios/', root)).filter(f => f.endsWith('.json')).length;
  const counts = pages.flatMap(page => [...read(page).matchAll(new RegExp(`\\b(${words.join('|')}|\\d+) (?:shipped )?(?:scenarios?|chips)\\b`, 'gi'))]
    .map(([text, n]) => ({ page, text, count: words.includes(n.toLowerCase()) ? words.indexOf(n.toLowerCase()) + 10 : Number(n) })));
  assert.ok(counts.length > 0, 'the pages count the scenarios');
  assert.deepEqual(counts.filter(({ count }) => count !== total), []);
});
