// Detective mode (#231): the engine decides every case, and nothing gives an answer away before the visitor has one.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { run } from '../engine/engine.js';

// Just enough DOM for lab.js: a tree of tags, attributes and text, with one focused element. As in a browser, a null child
// becomes the text "null".
let focused;
class El {
  constructor(tag) { Object.assign(this, { tag, attrs: {}, nodes: [], on: {}, className: '', hidden: false, classList: { add() {} } }); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
  addEventListener(type, fn) { this.on[type] = fn; }
  append(...nodes) { this.nodes.push(...nodes); }
  prepend(...nodes) { this.nodes.unshift(...nodes); }
  replaceChildren(...nodes) { this.nodes = nodes; }
  focus() { focused = this; }
  all() { return this.nodes.flatMap(n => (n instanceof El ? [n, ...n.all()] : [])); }
  querySelector(sel) { return this.all().find(e => sel.split(',').some(s => e.matches(s.trim()))) ?? null; }
  matches(sel) {
    const [, tag, cls, attr] = sel.match(/^(\w+)?(?:\.([\w-]+))?(?:\[([\w-]+)\])?$/);
    return (!tag || this.tag === tag) && (!cls || this.className.split(' ').includes(cls)) && (!attr || attr in this.attrs);
  }
  get text() { return this.nodes.map(n => (n instanceof El ? n.text : String(n))).join(''); }
  // Everything a visitor or their tools could read: tags, classes, attributes and text.
  get html() { return `<${this.tag} class="${this.className}" ${JSON.stringify(this.attrs)}>${this.nodes.map(n => (n instanceof El ? n.html : String(n))).join('')}</${this.tag}>`; }
}

const { SCENARIOS } = await import('../dist/scenarios.js');
const { STORMS } = await import('../dist/storm.js');
let mountLab, detectiveCases, cases, stored;
before(async () => {
  globalThis.Node = El;
  globalThis.document = { createElement: tag => new El(tag) };
  globalThis.window = { matchMedia: () => ({ matches: false }) }; // motion allowed: Detective still shows a run at once
  globalThis.localStorage = { getItem: key => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } };
  register('./lab-loader.mjs', { parentURL: import.meta.url, data: { built: '../dist/' } });
  ({ mountLab } = await import('../ui/lab.js'));
  ({ detectiveCases } = await import('../ui/detective.js'));
  cases = detectiveCases();
});
beforeEach(() => { stored = {}; focused = null; });

// The page's import of the cases has been answered: this one, asked for later, is answered after it.
async function loaded() {
  await import('../ui/detective.js');
  await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
}
async function open(index = 0) {
  const root = new El('div');
  const lab = mountLab(root);
  lab.setMode('detective');
  await loaded();
  if (index) root.all().filter(e => e.matches('.ifl-chip'))[index].on.click();
  return { root, lab, find: sel => root.querySelector(sel) };
}
function submit({ find }, diagnosis, safeguard) {
  const Original = globalThis.FormData;
  globalThis.FormData = class { get(name) { return { diagnosis, safeguard }[name]; } };
  try { find('form').on.submit({ preventDefault() {} }); } finally { globalThis.FormData = Original; }
}
const traces = page => page.root.all().filter(e => e.matches('.ifl-trace'));
const rank = ({ verdict: { ok, visible } }) => (ok ? 2 : visible ? 1 : 0);

test('there are at least six cases, each a shipped failure that goes wrong, and each different', () => {
  assert.ok(cases.length >= 6, `${cases.length} cases`);
  const shipped = SCENARIOS.map(s => JSON.stringify(s.failures));
  for (const { failures, before: observed, options } of cases) {
    assert.ok(shipped.includes(JSON.stringify(failures)));
    assert.equal(observed.verdict.ok, false);
    assert.ok(options.some(o => o.works) && options.some(o => !o.works), 'a case has a right and a wrong choice');
  }
  assert.equal(new Set(cases.map(c => JSON.stringify([c.failures, c.before.guards]))).size, cases.length);
});

test('a safeguard solves a case exactly when running the case with it gives the best outcome', () => {
  for (const { failures, before: { guards }, options } of cases) {
    const off = ['retryLimit', 'deadLetter', 'idempotency', 'ordering', 'schemaValidation', 'replayAfterFix'].filter(key => !guards[key]);
    assert.deepEqual(options.map(o => o.key), off, 'every safeguard that is off can be chosen');
    const outcomes = off.map(key => run({ failures, safeguards: guards }, { [key]: key === 'retryLimit' ? 3 : true }));
    const best = Math.max(...outcomes.map(rank));
    assert.ok(best > rank(run({ failures, safeguards: guards })));
    assert.deepEqual(options.map(o => o.works), outcomes.map(o => rank(o) === best));
    assert.deepEqual(options.map(o => o.result), outcomes);
  }
});

test('the answer follows the scenario file, not a list in the page', () => {
  const solving = scenario => detectiveCases([scenario]).map(c => c.options.filter(o => o.works).map(o => o.key));
  const [duplicate, renamed] = ['2a', '5a'].map(id => SCENARIOS.find(s => s.id.startsWith(`${id}-`)));
  assert.deepEqual(solving(duplicate), [['idempotency', 'ordering']]);
  assert.deepEqual(solving({ ...duplicate, failures: renamed.failures }), [['schemaValidation']]);
  const source = readFileSync(new URL('../ui/detective.js', import.meta.url), 'utf8');
  for (const { id, title } of SCENARIOS) assert.ok(!source.includes(id) && !source.includes(title), id);
});

test('a scenario that cannot go wrong, or has a failure Detective cannot explain, makes no case', () => {
  assert.deepEqual(detectiveCases([{ failures: null }]), []);
  assert.deepEqual(detectiveCases([{ failures: { duplicate: { event: 'ClaimPaid' }, solarFlare: {} } }]), []);
});

// What only the simulator, or the scenario file, knows.
const SECRETS = [
  ...SCENARIOS.map(s => STORMS[s.id] ?? s).flatMap(({ id, title, summary, lesson }) => [id, title, summary, lesson]),
  'was lost', 'poison', 'schema:', 'retry limit', 'non-retryable', 'renamed', 'amountPaid', 'as text', 'held up', 'did not answer', 'overtook', 'took it for', 'Also works', 'Case solved',
];
const assertNoSecret = (html, where) => {
  for (const secret of SECRETS) assert.ok(!html.toLowerCase().includes(secret.toLowerCase()), `${where} contains "${secret}"`);
};

test('before an answer the page holds no title, cause or mark on the right choice', async () => {
  for (const i of cases.keys()) {
    const page = await open(i);
    const where = `case ${i + 1}`;
    assertNoSecret(page.root.html, where);
    assert.equal(page.find('.ifl-output').hidden, true);
    assert.equal(page.find('.ifl-output').nodes.length, 0);
    // The choices differ in name and value only, and their order is the same in every case.
    for (const input of page.root.all().filter(e => e.tag === 'input')) {
      assert.deepEqual({ ...input.attrs, name: '', value: '' }, { type: 'radio', name: '', value: '', required: '' }, where);
    }
    assert.deepEqual(new Set(page.root.all().filter(e => e.tag === 'label').map(e => e.className)), new Set(['ifl-check']));
    assert.deepEqual(stored, { 'ifl-mode': 'detective' });
  }
});

test('no case leaves out retries unless they solve it, since its trace could not rule them out', () => {
  for (const { options } of cases) for (const { key, works } of options) if (key === 'retryLimit') assert.ok(works);
  const outage = cases.find(({ failures }) => failures.timeout?.attempts === 'all');
  assert.equal(outage.before.trace.filter(row => row.kind === 'timeout').length, 4, 'the trace shows every retry fail');
});

test('a hidden entry looks the same whatever it hides, and says that it is hidden', async () => {
  for (const [i, { before: { trace } }] of cases.entries()) {
    const rows = traces(await open(i))[0].nodes;
    assert.equal(rows.length, trace.length);
    for (const [j, row] of trace.entries()) {
      if (row.kind === 'ack-lost') assert.deepEqual([rows[j].className, rows[j].nodes[2].text], ['ifl-downstream ifl-plain', '[hidden entry]']);
      if (row.kind === 'reject') assert.deepEqual([rows[j].className, rows[j].nodes[2].text], ['ifl-downstream ifl-plain', 'ClaimPaid rejected (reason hidden)']);
      if (row.kind === 'dead-letter' || row.kind === 'drop') assert.match(rows[j].nodes[2].text, new RegExp(`after ${row.attempt} deliver(y|ies)$`));
    }
  }
});

test('every wrong choice runs, shows its own outcome, says why, and still hides the cause', async () => {
  for (const [i, { options }] of cases.entries()) {
    for (const option of options.filter(o => !o.works)) {
      const page = await open(i);
      submit(page, 'timeout', option.key);
      const output = page.find('.ifl-output');
      assert.equal(output.hidden, false);
      assert.match(output.text, /^Not this one: /);
      assert.equal(page.find('.ifl-verdict-head').text, option.result.verdict.summary);
      assert.ok(output.text.includes(`$${(option.result.record.paidCents / 100).toFixed(2)}`));
      assert.equal(traces(page)[1].nodes.length, option.result.trace.length);
      const why = page.find('.ifl-lesson').text;
      assert.ok(why.startsWith(`Why: ${option.how} `));
      const { trace, dlq, record } = option.result;
      if (JSON.stringify(trace) !== JSON.stringify(cases[i].before.trace)) {
        for (const problem of option.result.verdict.problems) assert.ok(why.includes(problem), why);
      } else {
        // The reason it had nothing to do must be true of this run.
        assert.ok(why.endsWith(`${option.idle} The run went exactly as before.`), why);
        const arrivals = trace.filter(row => row.kind === 'apply').map(row => row.eventId);
        assert.ok({
          idempotency: () => new Set(arrivals).size === arrivals.length,
          ordering: () => arrivals.join() === [...arrivals].sort().join(),
          schemaValidation: () => record.paidCents > 0 || !arrivals.includes('E3'),
          replayAfterFix: () => !dlq.length && !trace.some(row => row.kind === 'dead-letter'),
          deadLetter: () => !trace.some(row => row.kind === 'drop'),
        }[option.key](), `case ${i + 1}: ${option.idle}`);
      }
      assert.equal(focused, output.nodes[0], 'the result heading takes the focus');
      assertNoSecret(page.root.html, `case ${i + 1} after ${option.key}`);
      assert.ok(page.find('.ifl-answer'));
      assert.equal(page.find('.ifl-next'), null);
    }
  }
});

test('every right choice solves the case, uncovers the first trace and names the others that work', async () => {
  for (const [i, { options }] of cases.entries()) {
    const right = options.filter(o => o.works);
    for (const option of right) {
      const page = await open(i);
      submit(page, 'late', option.key);
      assert.match(page.find('.ifl-output').text, /^Case solved: /);
      assert.ok(!/\[hidden entry\]|reason hidden/.test(page.root.html));
      const why = page.find('.ifl-lesson').text;
      assert.ok(why.includes(option.how));
      for (const other of right) if (other !== option) assert.ok(why.includes(other.name.toLowerCase()), why);
      assert.equal(why.includes('Also works here'), right.length > 1);
      const next = page.find('.ifl-next');
      assert.equal(Boolean(next), i + 1 < cases.length, 'the last case has no next one');
      if (next) {
        next.on.click();
        assert.match(focused.text, new RegExp(`^Case ${i + 2} of ${cases.length}`));
        assert.equal(page.find('.ifl-output').hidden, true);
        assertNoSecret(page.root.html, `case ${i + 2} after case ${i + 1}`);
      }
    }
  }
});

test('the reading of the trace is judged by what the run did', async () => {
  const truths = [];
  for (const [i, { options }] of cases.entries()) {
    const right = options.find(o => o.works).key;
    const row = [];
    for (const key of ['timeout', 'duplicate', 'late', 'payload']) {
      const page = await open(i);
      submit(page, key, right);
      if (page.find('.ifl-output').text.includes('You read the trace right')) row.push(key);
    }
    truths.push([Object.keys(cases[i].failures).join('+'), row.join('+')]);
  }
  assert.deepEqual(new Map(truths), new Map([
    ['timeout', 'timeout'], ['duplicate', 'duplicate'], ['reorder', 'late'], ['timeout+duplicate', 'timeout+duplicate+late'],
    ['schemaChange', 'payload'], ['poison', 'payload'],
  ]));
});

test('Show me the answer runs a safeguard that works and ends the case', async () => {
  const { options } = cases[0];
  const page = await open();
  submit(page, 'late', options.find(o => !o.works).key);
  page.find('.ifl-answer').on.click();
  assert.equal(page.find('.ifl-output').nodes[0].text, `The answer: ${options.find(o => o.works).name.toLowerCase()}`);
  assert.ok(!page.find('.ifl-output').text.includes('the trace right') && !page.find('.ifl-output').text.includes('misread'));
  assert.ok(page.find('.ifl-next'));
  assert.doesNotMatch(page.root.text, /null|undefined|false|your pick/, 'no stray value, and no claim that this was a pick');
});

test('a saved Detective mode opens without taking the focus; choosing it moves the focus to the case', async () => {
  stored = { 'ifl-mode': 'detective' };
  const root = new El('div');
  mountLab(root);
  await loaded();
  assert.ok(root.querySelector('form'));
  assert.equal(focused, null);
  await open();
  assert.match(focused.text, /^Case 1 of /);
});

test('leaving the mode while its cases load leaves nothing behind', async () => {
  const root = new El('div');
  const lab = mountLab(root);
  lab.setMode('detective');
  assert.equal(root.all().find(e => e.attrs.role === 'status').text, 'Loading the cases...');
  lab.setMode('guided');
  await loaded();
  assert.equal(root.querySelector('.ifl-case'), null);
  assert.ok(root.querySelector('.ifl-run').text.startsWith('Run scenario'));
});
