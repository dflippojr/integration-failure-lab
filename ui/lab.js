// Browser UI for the integration failure lab. Mount with mountLab(element, { headingLevel, scenario }).
// headingLevel (2-6, default 3) sets the scenario title's heading so it nests under the host page's outline.
// scenario (a full ID such as '2a-duplicate' or its chip prefix '2a', any case) opens Guided on that scenario
// without running it, moving focus or saving the mode; an unknown or non-string value is ignored.
// Uses the pure engine; everything runs client-side on a virtual clock.
import { run, judge, suggestSafeguards, dollars, BACKOFFS, CLAIM_ID, DEFAULT_SAFEGUARDS, EVENT_TYPES, EXPECTED_RECORD, RETRY_LIMITS, TIMING } from './engine.js';
import { SCENARIOS, RECORDING_IDS } from './scenarios.js';

// Loads a file that the first visit does not need, once for every mount. A failed load can be repeated, at a new address:
// older Chromium never asks again for one that failed (#236). What the file imports itself keeps its plain address.
function lazy(retryAddress, load) {
  let module;
  return () => module ??= load().catch(error => {
    module = null;
    load = () => import(retryAddress += 1); // ?1, ?11, ...
    throw error;
  });
}
const loadRecordings = lazy('./executed.js?', () => import('./executed.js'));
const loadCases = lazy('./detective.js?', () => import('./detective.js'));
const loadStorm = lazy('./storm.js?', () => import('./storm.js'));

// storm.js: the scenarios with an overloaded service, and the run() that plays them. Loads when one of them is opened.
let storm;

const MODE_KEY = 'ifl-mode';
const SOURCE_KEY = 'ifl-source';
const TIMEOUT_ATTEMPTS = { first: [1], two: [1, 2], all: 'all' };
const ATTEMPT_TEXT = { first: 'the first attempt', two: 'the first two attempts', all: 'every attempt' };
// Free-form controls in form order, with the label the form shows; the run comparison reuses the wording.
const FREE_LABELS = {
  timeout: 'Downstream times out on', duplicate: 'Ack lost for', reorder: 'Delay', schemaChange: 'Producer renames paidAmount on ClaimPaid',
  retryLimit: 'Retries', backoff: 'Backoff', deadLetter: 'Dead-letter queue', idempotency: 'Idempotent consumer (dedupe on eventId)',
  ordering: 'Ordered consumer (buffer early events)', schemaValidation: 'Validate the payload schema',
};
const TIP_TEXT = {
  idempotency: 'turn on the idempotent consumer',
  ordering: 'turn on the ordered consumer',
  schemaValidation: 'validate the payload schema, so the bad message fails loudly',
  deadLetter: 'turn on the dead-letter queue, so lost messages are at least visible',
  retryLimit: 'allow more retries',
};
const FORM_BACKOFFS = [...BACKOFFS].sort((a, b) => a.localeCompare(b)); // the form lists them alphabetically: exponential, fixed, none
const secs = ms => (ms >= 1000 ? `${(ms / 1000).toFixed(ms % 1000 ? 2 : 0)} s` : `${ms} ms`);

function readPref(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function savePref(key, value) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable: choice lasts for this page view */ }
}

const SIM_NOTE = `Simulated in your browser with synthetic data on a virtual clock (${TIMING.timeoutMs / 1000} s ack timeout, ${TIMING.latencyMs} ms delivery). Not a real payer or claims system.`;

function executedResult(x) {
  const verdict = judge(x.record, { dlq: x.dlq, buffered: x.buffered });
  const note = `Recorded from a real run: Spring Boot ${x.runtime.springBoot} on Java ${x.runtime.java.split('+')[0]}, ${x.runtime.transport}. `
    + `It ran at ${scaleText(x.timing.timeScale)} of the simulation's timings (${x.timing.timeoutMs} ms ack timeout, ${x.timing.backoffBaseMs} ms backoff base), replayed here. Synthetic data.`;
  return { ...x, expected: EXPECTED_RECORD, verdict, note };
}
// The Java runner runs the engine's TIMING at one scale factor (lab.time-scale, #197), which each recording carries.
export function scaleText(timeScale) {
  return { 0.25: 'a quarter', 0.5: 'half' }[timeScale] ?? `${+(timeScale * 100).toFixed(1)}%`;
}
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

// Free-form control values that reproduce a scenario, or null when a failure or safeguard has no Free-form control.
export function toFormValues({ failures, safeguards }) {
  // Null means absent, as in the engine's run().
  const { timeout, duplicate, reorder, schemaChange, ...otherFailures } = failures ?? {};
  const { replayAfterFix, ...guards } = { ...DEFAULT_SAFEGUARDS, ...safeguards };
  const attempts = timeout ? Object.keys(TIMEOUT_ATTEMPTS).find(k => `${TIMEOUT_ATTEMPTS[k]}` === `${timeout.attempts}`) : 'first';
  if (Object.keys(otherFailures).length || replayAfterFix || !attempts || (reorder && reorder.delayMs !== TIMING.reorderDelayMs)
    || (schemaChange && schemaChange.event !== 'ClaimPaid') || !RETRY_LIMITS.includes(guards.retryLimit) || !FORM_BACKOFFS.includes(guards.backoff)) return null;
  return {
    ...guards, timeout: !!timeout, timeoutEvent: timeout?.event ?? 'ClaimPaid', timeoutAttempts: attempts,
    duplicate: !!duplicate, duplicateEvent: duplicate?.event ?? 'ClaimPaid', reorder: !!reorder, reorderEvent: reorder?.event ?? 'ClaimAccepted', schemaChange: !!schemaChange,
  };
}
const FREE_DEFAULTS = toFormValues({});

// The scenario a submitted Free-form describes; get(name) reads a form field as FormData does.
export function formScenario(get) {
  const on = name => get(name) === 'on';
  const failures = {};
  if (on('timeout')) failures.timeout = { event: get('timeoutEvent'), attempts: TIMEOUT_ATTEMPTS[get('timeoutAttempts')] ?? [1] };
  if (on('duplicate')) failures.duplicate = { event: get('duplicateEvent') };
  if (on('reorder')) failures.reorder = { event: get('reorderEvent'), delayMs: TIMING.reorderDelayMs };
  if (on('schemaChange')) failures.schemaChange = { event: 'ClaimPaid' };
  return { failures, safeguards: {
    retryLimit: Number(get('retryLimit')), backoff: get('backoff'), deadLetter: on('deadLetter'),
    idempotency: on('idempotency'), ordering: on('ordering'), schemaValidation: on('schemaValidation'),
  } };
}

// One Free-form setting as the visitor would read it off the form, for the run comparison.
function settingText(v, name) {
  switch (name) {
    case 'timeout': return v.timeout ? `${v.timeoutEvent}, ${ATTEMPT_TEXT[v.timeoutAttempts]}` : 'off';
    case 'duplicate': return v.duplicate ? v.duplicateEvent : 'off';
    case 'reorder': return v.reorder ? `${v.reorderEvent} by ${TIMING.reorderDelayMs} ms` : 'off';
    case 'retryLimit': case 'backoff': return String(v[name]);
    default: return v[name] ? 'on' : 'off';
  }
}

export function describe(row, timeoutMs = TIMING.timeoutMs) {
  const e = row.eventType;
  switch (row.kind) {
    case 'emit': return `Producer emits ${e} (seq ${row.seq})`;
    case 'send': return row.attempt === 1 ? `Queue delivers ${e}` : `Queue retries ${e} (attempt ${row.attempt})`;
    case 'timeout': return `No ack for ${e} within ${secs(timeoutMs)}`;
    case 'retry-scheduled': return `Backing off: ${row.note}`;
    case 'dead-letter': return `${e} parked in the dead-letter queue (${row.note})`;
    case 'drop': return `${e} dropped (${row.note})`;
    case 'apply': return `Claim updated: status ${row.status}, paid ${dollars(row.paidCents)}`;
    case 'ack': return `Ack for ${e} received`;
    case 'ack-lost': return `${e} was applied, but its ack was lost`;
    case 'dedupe': return `${e} already seen: skipped`;
    case 'stale': return `${e} is stale: skipped`;
    case 'buffer': return `${e} arrived early: buffered (${row.note})`;
    case 'release': return `${e} released from the buffer`;
    case 'replay': return `Operator replays ${e} from the dead-letter queue (${row.note})`;
    case 'reject': return `${e} rejected (${row.note})`;
    default: return row.note; // an overloaded service (engine/overload.js) words its entries itself
  }
}

const TONE = {
  timeout: 'warn', 'retry-scheduled': 'warn', 'ack-lost': 'bad', 'dead-letter': 'bad', drop: 'bad', reject: 'bad', replay: 'guard',
  apply: 'good', dedupe: 'guard', stale: 'guard', buffer: 'guard', release: 'guard',
};

// One trace entry. Detective passes its own text and tone while the entry is still hidden.
const traceRow = (row, text = describe(row), tone = TONE[row.kind]) => h('li', { class: `ifl-${row.actor} ifl-${tone ?? 'plain'}` },
  h('span', { class: 'ifl-t' }, secs(row.t)),
  h('span', { class: 'ifl-actor' }, row.actor),
  h('span', { class: 'ifl-msg' }, text));
// The trace scrolls, so its container must be reachable and named for keyboard and screen reader users.
const traceBox = (list, label = 'Event trace') => h('div', { class: 'ifl-trace-scroll', role: 'region', 'aria-label': label, tabindex: '0' }, list);

function failureTags(failures) {
  const f = failures ?? {};
  const tags = [];
  if (f.timeout) tags.push(`${f.timeout.event} times out ${f.timeout.attempts === 'all' ? 'on every attempt' : `on attempt ${f.timeout.attempts.join(' and ')}`}`);
  if (f.duplicate) tags.push(`ack lost for ${f.duplicate.event}`);
  if (f.reorder) tags.push(`${f.reorder.event} delayed ${f.reorder.delayMs} ms`);
  if (f.poison) tags.push(`${f.poison.event}: amount shipped as text (poison message)`);
  if (f.schemaChange) tags.push(`${f.schemaChange.event}: paidAmount renamed`);
  return tags.length ? tags : ['no failures'];
}

function guardTags(g) {
  const s = { ...DEFAULT_SAFEGUARDS, ...g };
  return [
    s.retryLimit ? `${s.retryLimit} retries, ${s.backoff} backoff` : 'no retries',
    s.jitterSeed && 'retries spread out',
    s.deadLetter ? 'dead-letter queue' : 'no dead-letter queue',
    s.idempotency && 'idempotent consumer',
    s.ordering && 'ordered consumer',
    s.schemaValidation && 'schema validation',
    s.replayAfterFix && 'replay after fix',
  ].filter(Boolean);
}

export function mountLab(root, { headingLevel = 3, scenario } = {}) {
  const level = Math.min(6, Math.max(2, Math.trunc(Number(headingLevel)) || 3));
  const wanted = typeof scenario === 'string' && scenario.toLowerCase();
  const start = wanted ? SCENARIOS.findIndex(sc => [sc.id, sc.id.split('-')[0]].some(id => id.toLowerCase() === wanted)) : -1;
  root.classList.add('ifl');
  root.replaceChildren();
  // lastFree holds the last completed Free-form run ({ values, result }) until the mode changes.
  // A deep-linked scenario sets this mount's mode without saving it over the visitor's preference.
  const state = { mode: start < 0 ? readPref(MODE_KEY) : 'guided', source: readPref(SOURCE_KEY) === 'exec' ? 'exec' : 'sim', index: Math.max(start, 0), playing: null, pending: null, lastFree: null };

  const header = h('div', { class: 'ifl-bar' });
  const body = h('div', { class: 'ifl-body' });
  const output = h('div', { class: 'ifl-output', hidden: true });
  const status = h('div', { class: 'ifl-status', role: 'status', 'aria-label': 'Replay status', hidden: true });
  // One wrapper keeps the DOM order (bar, controls, status, output); lab.css makes it two panes when the lab is wide.
  const frame = h('div', { class: 'ifl-console' }, header, body, status, output);
  root.append(frame);

  // values pre-fills Free-form for this render only; every other way into Free-form shows FREE_DEFAULTS.
  function setMode(mode, values) {
    state.mode = mode;
    savePref(MODE_KEY, mode);
    render(values, true);
    body.querySelector('button, input, select')?.focus();
  }

  // Re-rendering replaces the clicked control, so move focus to its replacement instead of losing it to <body>.
  function refocus(...selectors) {
    for (const sel of selectors) {
      const el = body.querySelector(sel);
      if (el) { el.focus(); return; }
    }
  }

  function renderPicker() {
    header.replaceChildren(h('p', { class: 'ifl-kicker' }, 'How do you want to explore?'));
    const card = (mode, title, text) => h('button', { type: 'button', class: 'ifl-pick', onclick: () => setMode(mode) },
      h('strong', {}, title), h('span', {}, text));
    body.replaceChildren(h('div', { class: 'ifl-picker' },
      card('guided', 'Guided', `Walk through ${SCENARIOS.length} failures one at a time. Each shows what broke and which safeguard fixes it.`),
      card('free', 'Free-form', 'Pick the failures and the safeguards yourself, then see what happens to the claim.'),
      card('detective', 'Detective', 'The claim record is wrong. Read the trace, say what happened and pick the safeguard that helps.'),
    ));
    output.hidden = true;
  }

  function modeSwitch() {
    const others = Object.entries({ detective: 'detective', guided: 'guided', free: 'free-form' }).filter(([mode]) => mode !== state.mode);
    return h('span', { class: 'ifl-modes' }, others.map(([mode, name]) =>
      h('button', { type: 'button', class: 'ifl-link', onclick: () => setMode(mode) }, `Switch to ${name}`)));
  }

  // focus: the visitor chose the mode, so the case takes the focus once it is there. A page that opens in it does not.
  function renderDetective(focus) {
    header.replaceChildren(h('p', { class: 'ifl-kicker' }, 'Detective'), modeSwitch());
    body.replaceChildren();
    void whenLoaded('cases', loadCases, ({ detective }) =>
      detective({ h, traceRow, traceBox, recordTable, recordRows, subHeading, level, body, output })(0, focus ? undefined : null),
    () => render(undefined, true), focus);
  }

  // Loads a part of the lab that the first visit does not need and hands it to use(). Reports its own failure, with a
  // button that calls again() (a failed import can be repeated). Leaving for something else meanwhile drops the request.
  async function whenLoaded(what, load, use, again, focus) {
    const request = {};
    state.pending = request;
    status.hidden = false;
    status.replaceChildren(`Loading the ${what}...`);
    try {
      const module = await load();
      if (state.pending !== request) return;
      status.hidden = true;
      use(module);
      state.pending = null;
    } catch {
      if (state.pending !== request) return;
      status.replaceChildren(`The ${what} could not be loaded. `, h('button', { type: 'button', onclick: again }, 'Try again'));
      if (focus) status.querySelector('button').focus();
    }
  }

  function renderGuided() {
    const listed = SCENARIOS[state.index];
    const s = storm?.STORMS[listed.id] ?? listed;
    header.replaceChildren(
      h('p', { class: 'ifl-kicker' }, `Guided · scenario ${state.index + 1} of ${SCENARIOS.length}`),
      modeSwitch(),
    );
    // Re-renders on scenario i and gives the focus to the first of these controls, or to the scenario's chip.
    const go = (i, control = '.ifl-chip[aria-current]') => () => { state.index = i; render(); refocus(control, '.ifl-chip[aria-current]'); };
    const chips = h('div', { class: 'ifl-chips', role: 'group', 'aria-label': 'Scenarios' },
      SCENARIOS.map((sc, i) => h('button', {
        type: 'button', class: 'ifl-chip', 'aria-current': i === state.index ? 'step' : null,
        'aria-label': `${sc.id.split('-')[0]}: ${sc.title}`, title: sc.title,
        onclick: go(i),
      }, sc.id.split('-')[0])));
    const prev = h('button', { type: 'button', class: 'ifl-link ifl-prev', disabled: state.index === 0, onclick: go(state.index - 1, '.ifl-prev:not([disabled])') }, '← Previous');
    const next = h('button', { type: 'button', class: 'ifl-link ifl-next', disabled: state.index === SCENARIOS.length - 1, onclick: go(state.index + 1, '.ifl-next:not([disabled])') }, 'Next →');
    const about = h('div');
    const actions = h('div', { class: 'ifl-actions' }, h('span', { class: 'ifl-nav' }, prev, next));
    body.replaceChildren(chips, h(`h${level}`, { class: 'ifl-title' }, s.title), about, actions);
    output.hidden = true;
    if (s.lesson) fillGuided(s, about, actions);
    // The rest of the scenario comes in around the chips and Previous/Next, which stay usable and keep the focus.
    else void whenLoaded('scenario', loadStorm, loaded => {
      storm = loaded;
      Object.assign(TONE, storm.TONES);
      fillGuided(storm.STORMS[s.id], about, actions);
    }, go(state.index));
  }

  function fillGuided(s, about, actions) {
    const values = toFormValues(s);
    about.append(
      h('p', { class: 'ifl-summary' }, s.summary),
      h('div', { class: 'ifl-tags' },
        h('span', { class: 'ifl-tag-label' }, 'Failures'), (s.tags ?? failureTags(s.failures)).map(t => h('span', { class: 'ifl-tag ifl-tag-fail' }, t))),
      h('div', { class: 'ifl-tags' },
        h('span', { class: 'ifl-tag-label' }, 'Safeguards'), guardTags(s.safeguards).map(t => h('span', { class: 'ifl-tag' }, t))),
      sourceToggle(s.id) ?? '',
    );
    actions.prepend(
      h('button', { type: 'button', class: 'button ifl-run', onclick: () => runGuided(s) },
        state.source === 'exec' && RECORDING_IDS.includes(s.id) ? 'Replay real run ' : 'Run scenario ', h('span', { 'aria-hidden': 'true' }, '→')),
      values ? h('button', { type: 'button', class: 'ifl-link ifl-try', onclick: () => setMode('free', values) }, 'Try this in Free-form') : '',
    );
  }

  async function runGuided(s) {
    if (state.pending) return;
    if (state.source !== 'exec' || !RECORDING_IDS.includes(s.id)) {
      play((storm ?? { run }).run(s), s.lesson, SIM_NOTE);
      return;
    }
    const request = {};
    state.pending = request;
    const button = body.querySelector('.ifl-run');
    button.setAttribute('disabled', '');
    if (state.playing) { clearInterval(state.playing); state.playing = null; }
    output.replaceChildren();
    output.hidden = true;
    status.hidden = false;
    status.replaceChildren('Loading recorded replay...');
    try {
      const module = await loadRecordings();
      if (state.pending !== request) return;
      const result = executedResult(module.EXECUTED[s.id]); // throws for a missing recording, which counts as unavailable
      status.hidden = true;
      play(result, s.lesson, result.note);
    } catch {
      if (state.pending !== request) return;
      status.replaceChildren('Recorded replay unavailable. You can still simulate this scenario. ',
        h('button', { type: 'button', onclick: () => runGuided(s) }, 'Retry replay'));
    } finally {
      if (state.pending === request) {
        state.pending = null;
        button.removeAttribute('disabled');
      }
    }
  }

  function sourceToggle(id) {
    if (!RECORDING_IDS.includes(id)) return null;
    const option = (value, label) => h('button', {
      type: 'button', class: 'ifl-seg', 'aria-pressed': String(state.source === value),
      onclick: () => { state.source = value; savePref(SOURCE_KEY, value); render(); refocus('.ifl-seg[aria-pressed="true"]'); },
    }, label);
    return h('div', { class: 'ifl-source', role: 'group', 'aria-label': 'Run source' },
      h('span', { class: 'ifl-tag-label' }, 'Engine'),
      option('sim', 'Simulated in browser'),
      option('exec', 'Executed: Java / Spring'));
  }

  function renderFree(v = FREE_DEFAULTS) {
    header.replaceChildren(h('p', { class: 'ifl-kicker' }, 'Free-form'), modeSwitch());
    const eventSelect = (name, selected, label) => h('select', { name, 'aria-label': label },
      EVENT_TYPES.map(t => h('option', { value: t, selected: t === selected }, t)));
    const check = name => h('label', { class: 'ifl-check' },
      h('input', { type: 'checkbox', name, checked: v[name] }), h('span', {}, FREE_LABELS[name]));

    const submit = ev => {
      ev.preventDefault();
      const f = new FormData(form);
      const scenario = formScenario(name => f.get(name));
      play(run(scenario), null, SIM_NOTE, scenario);
    };
    const form = h('form', { class: 'ifl-form', onsubmit: submit },
      h('fieldset', {}, h('legend', {}, 'Break something'),
        h('div', { class: 'ifl-row' }, check('timeout'), eventSelect('timeoutEvent', v.timeoutEvent, 'Event that times out'),
          h('select', { name: 'timeoutAttempts', 'aria-label': 'Which attempts time out' },
            Object.entries(ATTEMPT_TEXT).map(([value, text]) => h('option', { value, selected: value === v.timeoutAttempts }, text)))),
        h('div', { class: 'ifl-row' }, check('duplicate'), eventSelect('duplicateEvent', v.duplicateEvent, 'Event whose ack is lost')),
        h('div', { class: 'ifl-row' }, check('reorder'), eventSelect('reorderEvent', v.reorderEvent, 'Event to delay'), h('span', {}, `by ${TIMING.reorderDelayMs} ms`)),
        h('div', { class: 'ifl-row' }, check('schemaChange'))),
      h('fieldset', {}, h('legend', {}, 'Protect it'),
        h('div', { class: 'ifl-row' },
          h('label', { class: 'ifl-inline' }, `${FREE_LABELS.retryLimit} `,
            h('select', { name: 'retryLimit' }, RETRY_LIMITS.map(n => h('option', { value: n, selected: n === v.retryLimit }, n)))),
          h('label', { class: 'ifl-inline' }, `${FREE_LABELS.backoff} `,
            h('select', { name: 'backoff' }, FORM_BACKOFFS.map(b => h('option', { value: b, selected: b === v.backoff }, b))))),
        check('deadLetter'), check('idempotency'), check('ordering'), check('schemaValidation')),
      h('div', { class: 'ifl-actions' }, h('button', { type: 'submit', class: 'button ifl-run' }, 'Run ', h('span', { 'aria-hidden': 'true' }, '→'))),
    );
    body.replaceChildren(form);
    output.hidden = true;
  }

  // scenario marks a Free-form run: once it finishes it is compared with, then replaces, state.lastFree.
  function play(result, lesson, note, scenario) {
    const settings = scenario && toFormValues(scenario);
    if (state.playing) clearInterval(state.playing);
    output.hidden = false;
    const list = h('ol', { class: 'ifl-trace' });
    const scroller = traceBox(list);
    const counters = { attempts: 0, retries: 0, timeouts: 0, parked: 0 };
    const counterEls = Object.fromEntries(Object.keys(counters).map(k => [k, h('strong', {}, '0')]));
    const clock = h('span', { class: 'ifl-clock' }, '0 ms');
    const stats = h('div', { class: 'ifl-stats' },
      h('span', {}, result.timing ? 'Wall-clock time ' : 'Virtual time ', clock),
      h('span', {}, 'Attempts ', counterEls.attempts),
      h('span', {}, 'Retries ', counterEls.retries),
      h('span', {}, 'Timeouts ', counterEls.timeouts),
      h('span', {}, 'Parked / dropped events ', counterEls.parked));
    const verdictBox = h('div', { class: 'ifl-verdict', role: 'status' });
    const compareBox = h('section', { class: 'ifl-compare', 'aria-label': 'Compared with your previous run', hidden: true });
    const finalState = h('div', { class: 'ifl-final-state', hidden: true });
    output.replaceChildren(
      h('p', { class: 'ifl-kicker' }, 'Trace'),
      stats, scroller, verdictBox, compareBox, finalState,
      h('p', { class: 'ifl-note' }, note));

    const rows = result.trace;
    const addRow = row => {
      if (row.kind === 'send') { counters.attempts++; if (row.attempt > 1) counters.retries++; }
      if (row.kind === 'timeout') counters.timeouts++;
      if (row.kind === 'dead-letter' || row.kind === 'drop') counters.parked++;
      for (const k of Object.keys(counters)) counterEls[k].textContent = counters[k];
      clock.textContent = secs(row.t);
      list.append(traceRow(row, describe(row, result.timing?.timeoutMs)));
      scroller.scrollTop = scroller.scrollHeight;
    };
    const finish = () => {
      state.playing = null;
      renderVerdict(verdictBox, result, lesson, scenario);
      if (settings) {
        if (state.lastFree) renderCompare(compareBox, state.lastFree, { values: settings, result });
        state.lastFree = { values: settings, result };
      }
      renderFinalState(finalState, result);
    };

    if (reducedMotion()) { rows.forEach(addRow); finish(); return; }
    let i = 0;
    const step = Math.max(40, Math.min(160, 2800 / rows.length));
    state.playing = setInterval(() => {
      if (i < rows.length) addRow(rows[i++]);
      else { clearInterval(state.playing); finish(); }
    }, step);
    output.scrollIntoView?.({ block: 'nearest' });
  }

  const subHeading = (...text) => h(`h${Math.min(6, level + 1)}`, {}, ...text);

  // The claim record as rows of [label, left, right]; recordTable marks the right cell when the two differ.
  const appliedText = applied => applied.length ? applied.join(' → ') : 'none';
  const recordRows = (left, right) => [
    ['Status', left.status ?? '—', right.status ?? '—'],
    ['Paid', dollars(left.paidCents), dollars(right.paidCents)],
    ['Events applied', appliedText(left.applied), appliedText(right.applied)],
  ];
  const recordTable = (columns, rows) => h('table', { class: 'ifl-record' },
    h('thead', {}, h('tr', {}, h('th', {}, `Claim ${CLAIM_ID}`), columns.map(title => h('th', {}, title)))),
    h('tbody', {}, rows.map(([label, left, right]) =>
      h('tr', {}, h('th', {}, label), h('td', {}, left), h('td', { class: left === right ? '' : 'ifl-diff' }, right)))));

  function renderCompare(box, before, after) {
    const changed = Object.entries(FREE_LABELS).map(([name, label]) => [label, settingText(before.values, name), settingText(after.values, name)])
      .filter(([, was, now]) => was !== now);
    const row = (label, value) => [label, value(before.result), value(after.result)];
    box.replaceChildren(
      subHeading('Compared with your previous run'),
      changed.length ? h('ul', {}, changed.map(([label, was, now]) => h('li', {}, `${label}: ${was} → ${now}`)))
        : h('p', {}, 'Same settings as your previous run.'),
      recordTable(['Previous', 'This run'], [
        row('Verdict', r => r.verdict.summary),
        ...recordRows(before.result.record, after.result.record),
      ]),
    );
    box.hidden = false;
  }

  function renderFinalState(box, result) {
    const field = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
    const group = (name, entries, buffered = false) => h('section', { class: 'ifl-final-group', 'aria-label': name },
      subHeading(name, ' (', entries.length, ')'),
      entries.length ? h('ul', {}, entries.map(entry => h('li', {}, h('dl', {},
        field('Event ID', entry.eventId), field('Event type', entry.eventType),
        buffered ? field('Sequence', entry.seq) : [field('Reason', entry.reason), field('Delivery attempts', entry.attempts)],
      )))) : h('p', { class: 'ifl-empty' }, 'Empty'),
    );
    box.replaceChildren(
      h('p', { class: 'ifl-kicker' }, 'Final state'),
      h('p', { class: 'ifl-note' }, 'Snapshots after the run. Trace counters above count historical events.'),
      group('Dead-letter queue', result.dlq),
      group('Dropped messages', result.dropped),
      group('Ordering buffer', result.buffered, true),
    );
    box.hidden = false;
  }

  function renderVerdict(box, result, lesson, scenario) {
    const { record, expected, verdict } = result;
    box.className = `ifl-verdict ${verdict.ok ? 'ifl-ok' : verdict.visible ? 'ifl-visible' : 'ifl-silent'}`;
    box.replaceChildren(...[
      h('p', { class: 'ifl-verdict-head' }, verdict.summary),
      verdict.problems.length ? h('ul', {}, verdict.problems.map(p => h('li', {}, p))) : null,
      recordTable(['Expected', 'Observed'], recordRows(expected, record)),
      lesson ? h('p', { class: 'ifl-lesson' }, h('strong', {}, 'Lesson: '), lesson) : null,
      !lesson && !verdict.ok ? hint(result, scenario) : null,
    ].filter(Boolean));
  }

  function hint({ verdict }, scenario) {
    const tips = suggestSafeguards(scenario).map(({ safeguard }) => TIP_TEXT[safeguard]);
    if (verdict.problems.some(p => p.includes('stuck in the ordering buffer'))) {
      tips.push('an ordered consumer needs a timeout for gaps that never fill; this demo leaves it stuck on purpose');
    }
    if (!tips.length) return null;
    return h('p', { class: 'ifl-lesson' }, h('strong', {}, 'Try: '), tips.join('; '), '.');
  }

  function render(values, focus) {
    state.pending = null;
    state.lastFree = null;
    status.hidden = true;
    status.replaceChildren();
    output.replaceChildren();
    output.hidden = true;
    if (state.playing) { clearInterval(state.playing); state.playing = null; }
    // The picker stays one column at any width; guided and free-form share the two-pane layout.
    frame.className = state.mode === 'guided' || state.mode === 'free' ? 'ifl-console ifl-panes' : 'ifl-console';
    if (state.mode === 'guided') renderGuided();
    else if (state.mode === 'free') renderFree(values);
    else if (state.mode === 'detective') renderDetective(focus);
    else renderPicker();
  }

  render();
  return { setMode };
}
