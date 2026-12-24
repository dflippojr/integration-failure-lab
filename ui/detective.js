// Detective mode: the visitor sees a wrong claim record and its trace with the injected failure hidden, says what
// happened and picks one safeguard. lab.js imports this module when the mode opens and passes in its own helpers.
// Nothing here says which safeguard solves a case: each case is a shipped scenario, and the engine runs every safeguard
// that is off in it. The ones with the best outcome solve it (more than one can).
import { run, claimEvents, DEFAULT_SAFEGUARDS } from './engine.js';
import { SCENARIOS } from './scenarios.js';

// What each safeguard is and does, whatever the case: `what` labels the choice, `how` explains it after a run, and `idle`
// says why it had nothing to do when the run with it is the run without it. Retries always act on a lost message.
const SAFEGUARDS = [
  { key: 'retryLimit', name: 'Retries', what: 'Send a message again when nobody acknowledges it.',
    how: 'Retries send an unacknowledged message again, waiting longer each time, which carries it over a short outage.' },
  { key: 'deadLetter', name: 'Dead-letter queue', what: 'Park a message that could not be delivered, where people can see it.',
    how: 'A dead-letter queue keeps a message the queue gave up on instead of dropping it, so somebody can find it.',
    idle: 'Here the queue never gave up on a message.' },
  { key: 'idempotency', name: 'Idempotent consumer', what: 'Remember the ID of every message and skip one that was already handled.',
    how: 'An idempotent consumer remembers message IDs and skips a repeat of one it has handled.',
    idle: 'Here no message came back after it had been handled.' },
  { key: 'ordering', name: 'Ordered consumer', what: 'Apply messages by number: hold early ones back, skip old ones.',
    how: 'An ordered consumer applies messages strictly by number: an early one waits for the gap to fill, and one it is already past is skipped.',
    idle: 'Here every message that got through arrived in order.' },
  { key: 'schemaValidation', name: 'Payload validation', what: 'Check that the contents of a message have the fields they need, and reject it if not.',
    how: 'Payload validation rejects a message without a usable amount at the door, instead of recording it as $0.00.',
    idle: 'Here no payment without an amount got into the record.' },
  { key: 'replayAfterFix', name: 'Replay after a fix', what: 'Once the sender is fixed, send the parked messages again.',
    how: 'A replay takes parked messages out of the dead-letter queue once the sender is fixed, and delivers them corrected.',
    idle: 'Here no message was parked, so there was nothing to replay.' },
];
const override = ({ key }) => ({ [key]: key === 'retryLimit' ? DEFAULT_SAFEGUARDS.retryLimit : true });

// The four readings of a trace, and whether each is true of a case. A late message counts however it came to be late.
const typeOf = Object.fromEntries(claimEvents().map(e => [e.eventId, e.type]));
const DIAGNOSES = [
  { key: 'timeout', text: 'The claim system never answered a delivery.', holds: f => f.timeout },
  { key: 'duplicate', text: 'The claim system did the work, but its acknowledgement got lost.', holds: f => f.duplicate },
  { key: 'late', text: 'A message arrived late, after a newer one.', holds: (f, { record }) => record.applied.some((id, i, all) => id < all[i - 1]) },
  { key: 'payload', text: 'A message arrived, but the claim system could not use the amount in it.', holds: f => f.schemaChange || f.poison },
];

// What each failure kind did, told once a case is over. A scenario with a kind that is not here makes no case.
const CAUSES = {
  timeout: ({ event, attempts }) => `The claim system did not answer ${attempts === 'all' ? 'any delivery' : attempts.length > 1 ? `the first ${attempts.length} deliveries` : 'the first delivery'} of ${event}.`,
  duplicate: ({ event }) => `The claim system applied ${event}, but the acknowledgement got lost, so the queue took it for undelivered.`,
  reorder: ({ event, delayMs }) => `${event} was held up for ${delayMs} ms on the way, and a newer message overtook it.`,
  schemaChange: ({ event }) => `The producer renamed the amount field on ${event}, so the claim system could not find the amount.`,
  poison: ({ event }) => `The producer sent the amount on ${event} as text, which the claim system can never read, however often it is sent.`,
};

// Entries a visitor may read before the case is over, and those told without the simulator's note, which names a cause or
// a setting. Everything else, including a kind added later, is hidden.
const SHOWN = new Set(['emit', 'send', 'timeout', 'retry-scheduled', 'apply', 'ack', 'dedupe', 'stale', 'buffer', 'release', 'replay']);
const deliveries = n => (n === 1 ? '1 delivery' : `${n} deliveries`);
const WITHOUT_NOTE = {
  reject: ({ eventType }) => `${eventType} rejected (reason hidden)`,
  'dead-letter': ({ eventType, attempt }) => `${eventType} parked in the dead-letter queue after ${deliveries(attempt)}`,
  drop: ({ eventType, attempt }) => `${eventType} dropped after ${deliveries(attempt)}`,
};
const HIDDEN = '[hidden entry]';

const rank = ({ verdict }) => (verdict.ok ? 2 : verdict.visible ? 1 : 0);

// The setups to try for a scenario, in order: its own safeguards, the defaults, then the defaults without one of the two
// that are on. The first that goes wrong, and that a single further safeguard improves, makes the case.
const setups = ({ safeguards }) => [safeguards, {}, { retryLimit: 0 }, { deadLetter: false }];
function caseFrom({ failures }, safeguards) {
  const setup = { failures, safeguards };
  const before = run(setup);
  if (before.verdict.ok) return null;
  const options = SAFEGUARDS.filter(({ key }) => !before.guards[key]).map(guard => ({ ...guard, result: run(setup, override(guard)) }));
  const best = Math.max(...options.map(o => rank(o.result)));
  if (best <= rank(before)) return null;
  const rated = options.map(o => ({ ...o, works: rank(o.result) === best }));
  // Without retries the trace cannot show that an outage would outlast them, so nobody could rule them out.
  if (rated.some(o => o.key === 'retryLimit' && !o.works)) return null;
  return { failures, before, options: rated };
}
export function detectiveCases(scenarios = SCENARIOS) {
  const cases = new Map(); // two scenarios that come down to the same setup make one case
  for (const scenario of scenarios) {
    if (!Object.keys(scenario.failures ?? {}).every(kind => CAUSES[kind])) continue;
    const found = setups(scenario).map(guards => caseFrom(scenario, guards)).find(Boolean);
    const key = found && JSON.stringify([found.failures, found.before.guards]);
    if (found && !cases.has(key)) cases.set(key, found);
  }
  return [...cases.values()];
}

// kit: lab.js's own h, traceRow, traceBox, recordTable, recordRows and subHeading, the title's heading level,
// and the body and output elements of this mount. Returns show(index), which draws a case and puts the focus on it.
export function detective({ h, traceRow, traceBox, recordTable, recordRows, subHeading, level, body, output }) {
  const cases = detectiveCases();

  const traceRows = (result, open) => result.trace.map(row => (open || SHOWN.has(row.kind) ? traceRow(row)
    : traceRow(row, WITHOUT_NOTE[row.kind]?.(row) ?? HIDDEN, 'plain')));
  // Events by name, as the trace has them, instead of E1 to E3.
  const named = record => ({ ...record, applied: record.applied.map(id => typeOf[id].replace('Claim', '')) });
  const table = (title, result) => recordTable(['Expected', title], recordRows(named(result.expected), named(result.record)));

  function choices(name, legend, note, items) {
    return h('fieldset', {}, h('legend', {}, legend), h('p', { class: 'ifl-note' }, note),
      items.map(({ key, name: title, text }) => h('label', { class: 'ifl-check' },
        h('input', { type: 'radio', name, value: key, required: true }),
        h('span', {}, title && h('strong', {}, title, ': '), text))));
  }

  function show(index, focus = '.ifl-title') {
    const { failures, before, options } = cases[index];
    let open = false; // solved, or the answer shown: nothing stays hidden after that
    const evidence = h('ol', { class: 'ifl-trace' }, traceRows(before, false));
    const on = SAFEGUARDS.filter(({ key }) => before.guards[key]).map(({ name }) => name.toLowerCase());

    // Shows the run with this safeguard. said is the visitor's reading of the trace, or null when they asked for the answer.
    function answer(option, said) {
      const { name, how, idle, works, result } = option;
      const same = JSON.stringify(result.trace) === JSON.stringify(before.trace);
      const right = said && said.holds(failures, before);
      const several = DIAGNOSES.filter(d => d.holds(failures, before)).length > 1;
      open ||= works;
      if (works) evidence.replaceChildren(...traceRows(before, true));
      const others = options.filter(o => o.works && o !== option).map(o => o.name.toLowerCase());
      const why = works
        ? [...Object.entries(failures).map(([kind, failure]) => CAUSES[kind](failure)), how,
          result.verdict.ok ? 'This time the record comes out right.' : 'Nothing on the list could get this record right, but now the failure is in plain sight and can be repaired.',
          others.length && `Also works here: ${others.join(', ')}.`]
        : [how, same ? `${idle} The run went exactly as before.` : `It changed the run, but not enough: ${result.verdict.problems.join('; ')}.`];
      const heading = subHeading(said ? (works ? 'Case solved: ' : 'Not this one: ') : 'The answer: ', name.toLowerCase());
      heading.setAttribute('tabindex', '-1');
      output.replaceChildren(...[heading,
        said && h('p', { class: 'ifl-summary' }, right ? 'You read the trace right: ' : 'You misread the trace: ', right ? said.text : works ? 'the reason is below.' : 'look at it again.',
          right && works && several && ' More than one thing went wrong here.'),
        h('div', { class: `ifl-verdict ${result.verdict.ok ? 'ifl-ok' : result.verdict.visible ? 'ifl-visible' : 'ifl-silent'}` },
          h('p', { class: 'ifl-verdict-head' }, result.verdict.summary),
          table(`With ${name.toLowerCase()}`, result),
          h('p', { class: 'ifl-lesson' }, h('strong', {}, 'Why: '), why.filter(Boolean).join(' '))),
        h('div', { class: 'ifl-actions' }, open
          ? index + 1 < cases.length
            ? h('button', { type: 'button', class: 'button ifl-next', onclick: () => show(index + 1) }, 'Next case ', h('span', { 'aria-hidden': 'true' }, '→'))
            : h('p', { class: 'ifl-summary' }, 'That was the last case.')
          : h('button', { type: 'button', class: 'ifl-link ifl-answer', onclick: () => answer(options.find(o => o.works), null) }, 'Show me the answer')),
        h('p', { class: 'ifl-kicker' }, 'The same case, with ', name.toLowerCase()),
        traceBox(h('ol', { class: 'ifl-trace' }, traceRows(result, open)), `Event trace with ${name.toLowerCase()}`),
      ].filter(Boolean)); // replaceChildren would print a missing line as "null"
      output.hidden = false;
      heading.focus();
    }

    const form = h('form', {
      class: 'ifl-form',
      onsubmit: ev => {
        ev.preventDefault();
        const picked = new FormData(form);
        answer(options.find(o => o.key === picked.get('safeguard')), DIAGNOSES.find(d => d.key === picked.get('diagnosis')));
      },
    },
    choices('diagnosis', '1. What happened?', 'If several things went wrong, pick any one of them.', DIAGNOSES),
    choices('safeguard', '2. Which one safeguard would have helped most?', 'Look for one that gets the record right. If none can, pick the one that at least makes the failure visible. Sometimes two work equally well. Already on: ' + (on.join(', ') || 'none') + '.',
      options.map(({ key, name, what }) => ({ key, name, text: what }))),
    h('div', { class: 'ifl-actions' }, h('button', { type: 'submit', class: 'button ifl-run' }, 'Test my answer ', h('span', { 'aria-hidden': 'true' }, '→'))));

    body.replaceChildren(
      h('div', { class: 'ifl-chips', role: 'group', 'aria-label': 'Cases' }, cases.map((_, i) => h('button', {
        type: 'button', class: 'ifl-chip', 'aria-current': i === index ? 'step' : null, 'aria-label': `Case ${i + 1}`,
        onclick: () => show(i, '.ifl-chip[aria-current]'),
      }, i + 1))),
      h(`h${level}`, { class: 'ifl-title', tabindex: '-1' }, `Case ${index + 1} of ${cases.length}: what went wrong?`),
      h('p', { class: 'ifl-summary' }, 'A producer sends three messages about one insurance claim: submitted, accepted, paid. A queue delivers each one to the claim system (“downstream”) and waits for an acknowledgement (“ack”). This time the record came out wrong.'),
      h('div', { class: 'ifl-case' },
        h('div', {},
          h('p', { class: 'ifl-kicker' }, 'The final record'), table('Observed', before),
          h('p', { class: 'ifl-kicker' }, 'The trace'),
          h('p', { class: 'ifl-note' }, 'Entries that would name the cause are hidden until the case is over. “seq” is a message’s number in line.'),
          traceBox(evidence)),
        form));
    output.replaceChildren();
    output.hidden = true;
    if (focus) body.querySelector(focus)?.focus();
  }
  return show;
}
