// Combinations for differential testing, covering Free-form and the poison failure and replayAfterFix that
// Guided scenarios reach: each failure setting under each single safeguard change, each pair of failure kinds
// under the defaults, every four-failure Free-form setting under two safeguard sets, the longest runs around the
// retry limit, a seeded sample of three-kind runs, and the overloaded service of scenarios 7a and 7b. Not every Free-form run: the form has 92,160. Pure and
// seeded, so every run sees the same list.
//
// The strata, in the order combinations() adds them (the counts are what it produces today; the README gives only the
// total, and test/docs.test.js checks that total against combinations().length):
//   - 21 failure settings (kind, target event and timeout attempts, poison included) and 12 single safeguard changes
//     (each other retry limit and backoff, each toggle flipped, replay after the fix among the toggles);
//   - no failure and each failure setting under the defaults and under each single safeguard change: 286;
//   - each pair of failure settings of different kinds under the defaults: 162;
//   - every four-failure Free-form setting under the defaults and with idempotency, ordering and schema validation
//     on: 81 settings, 162 runs;
//   - the longest runs around the retry limit: 16 runs;
//   - a seeded sample of 150 three-kind runs with random safeguards;
//   - an overloaded service (#232): 7a's crowd on each target event, in step and spread out, under the defaults and each
//     single safeguard change; crowds just within and just past the capacity; and a seeded sample of 60 crowds, capacities
//     and jitter seeds with random safeguards: 144.
// Total: 920.
// combinations() -> [{ id, failures, safeguards }], shaped like scenarios/*.json for engine.run() and the Java runner.
import { BACKOFFS, DEFAULT_SAFEGUARDS, EVENT_TYPES, RETRY_LIMITS, TIMING } from '../../engine/engine.js';

export { EVENT_TYPES };
// The Free-form timeout choices in ui/lab.js (TIMEOUT_ATTEMPTS). Copied, not imported:
// ui/lab.js imports its neighbours as they sit in dist/, so Node cannot load it from here.
const TIMEOUT_ATTEMPTS = { first: [1], two: [1, 2], all: 'all' };
const MAX_RETRY_LIMIT = RETRY_LIMITS.at(-1);
// The form's backoff order (ui/lab.js FORM_BACKOFFS); the seeded sample picks by index, so the order matters.
const FORM_BACKOFFS = [...BACKOFFS].sort((a, b) => a.localeCompare(b));
const TOGGLES = ['idempotency', 'ordering', 'schemaValidation', 'deadLetter', 'replayAfterFix'];
// The safeguard sets the four-failure stratum runs under: the defaults, and the consumer safeguards on.
const FOUR_FAILURE_SAFEGUARDS = [{}, { idempotency: true, ordering: true, schemaValidation: true }];
export const SEED = 93;
export const RANDOM_SAMPLE = 150;
// The overload stratum: 7a's crowd, 7b's seed, and a sample with a seed of its own, so it leaves the three-kind sample alone.
const STORM = { clients: 12, capacity: 3 };
const STORM_JITTER = 232;
export const STORM_SAMPLE = 60;

const SHORT = { ClaimSubmitted: 'submitted', ClaimAccepted: 'accepted', ClaimPaid: 'paid' };

// Every single-failure setting, grouped by kind: one entry per (kind, target event[, attempts]).
export function failureSettings() {
  const settings = [];
  for (const event of EVENT_TYPES) {
    for (const [name, attempts] of Object.entries(TIMEOUT_ATTEMPTS)) {
      settings.push({ kind: 'timeout', label: `timeout-${SHORT[event]}-${name}`, value: { event, attempts } });
    }
  }
  for (const event of EVENT_TYPES) settings.push({ kind: 'duplicate', label: `ackloss-${SHORT[event]}`, value: { event } });
  for (const event of EVENT_TYPES) settings.push({ kind: 'reorder', label: `reorder-${SHORT[event]}`, value: { event, delayMs: TIMING.reorderDelayMs } });
  for (const event of EVENT_TYPES) settings.push({ kind: 'schemaChange', label: `schema-${SHORT[event]}`, value: { event } });
  for (const event of EVENT_TYPES) settings.push({ kind: 'poison', label: `poison-${SHORT[event]}`, value: { event } });
  return settings;
}

// Every single-safeguard change from DEFAULT_SAFEGUARDS: each other retry limit and backoff, and each toggle flipped.
export function safeguardToggles() {
  const toggles = [];
  for (const n of RETRY_LIMITS) if (n !== DEFAULT_SAFEGUARDS.retryLimit) toggles.push({ retryLimit: n });
  for (const b of FORM_BACKOFFS) if (b !== DEFAULT_SAFEGUARDS.backoff) toggles.push({ backoff: b });
  for (const t of TOGGLES) toggles.push({ [t]: !DEFAULT_SAFEGUARDS[t] });
  return toggles;
}

function safeguardLabel(safeguards) {
  const parts = [];
  for (const [k, v] of Object.entries(safeguards)) {
    if (v === DEFAULT_SAFEGUARDS[k]) continue;
    if (k === 'retryLimit') parts.push(`retry${v}`);
    else if (k === 'backoff') parts.push(`backoff-${v}`);
    else if (k === 'jitterSeed') parts.push(`jitter${v}`);
    else parts.push(v ? k : `no-${k}`);
  }
  return parts.length ? parts.join('+') : 'defaults';
}

function combo(settings, safeguards) {
  const failures = {};
  for (const s of settings) failures[s.kind] = s.value;
  const full = { ...DEFAULT_SAFEGUARDS, ...safeguards };
  const label = settings.length ? settings.map(s => s.label).join('+') : 'no-failures';
  return { id: `${label}__${safeguardLabel(full)}`, failures, safeguards: full };
}

// Not one of failureSettings(): a scenario may not combine an overloaded service with another failure.
const storm = (event, clients, capacity) => ({ kind: 'overload', label: `overload-${SHORT[event]}-${clients}clients-room${capacity}`, value: { event, clients, capacity } });

// mulberry32: small, fast and reproducible across Node versions.
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function combinations({ seed = SEED, sample = RANDOM_SAMPLE } = {}) {
  const settings = failureSettings();
  const toggles = safeguardToggles();
  const out = new Map();
  const add = c => { if (!out.has(c.id)) out.set(c.id, c); };

  // Baselines: no failure under the defaults and under each safeguard change.
  add(combo([], {}));
  for (const t of toggles) add(combo([], t));
  // All pairs of (failure kind x target event) x safeguard change, plus each failure under the defaults.
  for (const s of settings) {
    add(combo([s], {}));
    for (const t of toggles) add(combo([s], t));
  }
  // All pairs of failure settings of different kinds, under the defaults.
  for (let i = 0; i < settings.length; i++) {
    for (let j = i + 1; j < settings.length; j++) {
      if (settings[i].kind !== settings[j].kind) add(combo([settings[i], settings[j]], {}));
    }
  }
  // Every Free-form run with all four failure kinds: each timeout, ack-loss and delay target, with the
  // rename (Free-form renames on ClaimPaid only), under each FOUR_FAILURE_SAFEGUARDS set.
  const of = kind => settings.filter(s => s.kind === kind);
  const rename = of('schemaChange').find(s => s.value.event === 'ClaimPaid');
  for (const timeout of of('timeout')) {
    for (const duplicate of of('duplicate')) {
      for (const reorder of of('reorder')) {
        for (const t of FOUR_FAILURE_SAFEGUARDS) add(combo([timeout, duplicate, reorder, rename], t));
      }
    }
  }
  // The longest runs around the retry limit (#160), read from the engine so they move with it. A timeout on every
  // attempt, at every accepted limit and backoff, and at the limit with a replay that does it all again. One past the
  // limit, both sides must refuse. Raise the limit past what the Java runner can finish, or on one side only, and these differ.
  const everyAttempt = of('timeout').find(s => s.label === 'timeout-paid-all');
  for (const backoff of FORM_BACKOFFS) {
    for (const retryLimit of RETRY_LIMITS) add(combo([everyAttempt], { retryLimit, backoff }));
    add(combo([everyAttempt], { retryLimit: MAX_RETRY_LIMIT, backoff, replayAfterFix: true }));
    add(combo([everyAttempt], { retryLimit: MAX_RETRY_LIMIT + 1, backoff }));
  }
  // Seeded 3-way sample: three failure kinds on random targets, with every safeguard drawn at random.
  const random = prng(seed);
  const pick = list => list[Math.floor(random() * list.length)];
  const kinds = [...new Set(settings.map(s => s.kind))];
  for (let n = 0; n < sample; n++) {
    const shuffled = [...kinds];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const chosen = shuffled.slice(0, 3).map(kind => pick(settings.filter(s => s.kind === kind)));
    const safeguards = { retryLimit: pick(RETRY_LIMITS), backoff: pick(FORM_BACKOFFS) };
    for (const t of TOGGLES) safeguards[t] = random() < 0.5;
    add(combo(chosen.sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)), safeguards));
  }
  // The overloaded service, last, so the combinations above keep their places.
  for (const event of EVENT_TYPES) {
    const crowd = storm(event, STORM.clients, STORM.capacity);
    for (const spread of [{}, { jitterSeed: STORM_JITTER }]) for (const t of [{}, ...toggles]) add(combo([crowd], { ...t, ...spread }));
  }
  for (const clients of [2, STORM.clients, 20]) for (const capacity of [clients - 1, clients]) add(combo([storm('ClaimPaid', clients, capacity)], {}));
  const drawn = prng(seed + 1);
  const from = list => list[Math.floor(drawn() * list.length)];
  for (let n = 0; n < STORM_SAMPLE; n++) {
    const crowd = storm(from(EVENT_TYPES), 2 + Math.floor(drawn() * 19), 1 + Math.floor(drawn() * 6));
    const safeguards = { retryLimit: from(RETRY_LIMITS), backoff: from(FORM_BACKOFFS) };
    for (const t of TOGGLES) safeguards[t] = drawn() < 0.5;
    add(combo([crowd], { ...safeguards, jitterSeed: 1 + (Math.floor(drawn() * 2 ** 31) % (2 ** 31 - 1)) }));
  }
  return [...out.values()];
}
