// failures.overload: a downstream that takes only so many requests at a time, and many clients that call it (#232).
// Not shipped to the page yet: the page part of #232 adds it (scripts/scenarios.mjs leaves these scenarios out until then).
// run(scenario, overrides?) -> engine.js run(), with this network when the scenario has failures.overload.
//
// The rules, which the Java runner's downstream follows too (ServiceLoad.java):
//   - Every request reaches the service TIMING.latencyMs after it was sent and stays in it for SERVICE_MS.
//   - The service has room for `capacity` requests at a time. One more knocks it over: it refuses that request and every
//     request it was working on, and stays down for RESTART_MS, refusing whatever arrives.
//   - `clients` clients have something to send, the claim's own sender among them. The first `event` finds the service
//     down (RESTART_MS from its arrival), and the other clients send theirs at that same moment. That is all the
//     scenario injects: from there on every refusal follows from how many requests are in the service.
//   - Every client retries by the scenario's retry limit and backoff. With safeguards.jitterSeed each wait is a random
//     part of the backoff instead of all of it.
// Nothing here depends on who comes first among requests that arrive together: either there is room for all of them, or
// none gets through.
import { run as simulate, backoffMs, EVENT_TYPES, TIMING } from './engine.js';

export const SERVICE_MS = 80;
export const RESTART_MS = 500;
// The service's own rank among things that happen at the same moment: at the moment it is back up, it is up for whatever arrives.
const SERVICE = 0;

// The wait before a retry when retries are spread out: a whole number of ms from 0 up to, not including, the backoff.
// A hash of the seed, the sender and the attempt rather than a stream of draws, so a wait does not depend on the order in
// which the clients ask, and 32-bit integers only, so Java computes the same one (Scenario.Safeguards.spreadMs).
export function spreadMs(seed, sender, attempt, backoff) {
  let h = seed + Math.imul(sender, 0x9e3779b1) + Math.imul(attempt, 0x6c8e9cf5); // the next line wraps it to 32 bits
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return Math.floor(((h ^ (h >>> 16)) >>> 0) * backoff / 2 ** 32);
}

export function run(scenario, overrides) {
  const { overload } = scenario.failures ?? {};
  return simulate(scenario, overrides, overload && (kit => overloaded(overload, kit)));
}

function overloaded({ event, clients, capacity }, { guards, at, log, receive, giveUp, send }) {
  const others = clients - 1;
  let started = false; // the storm: it starts once, with the first `event`
  let down = false;
  let refused = 0;     // since the service went down
  let served = 0;      // other clients' requests that got through
  let busy = [];       // requests in the service

  // A sender is one message and whoever sends it: the claim's events are senders 1 to 3, their seq, and the other clients
  // come after them. It is also the rank of everything the sender does, so ties go in the same order in both runtimes.

  function goDown(t, kind, note) {
    down = true;
    refused = 0;
    log(t, 'downstream', kind, null, { note });
    at(t + RESTART_MS, now => {
      down = false;
      log(now, 'downstream', 'recovered', null, { note: `The service is back up, after refusing ${refused} request${refused === 1 ? '' : 's'}` });
    }, SERVICE);
  }

  function depart(t, request) {
    if (request.e?.type === event && !started) {
      started = true;
      at(t + TIMING.latencyMs, now => goDown(now, 'outage', 'The service goes down'), SERVICE);
      for (let i = 1; i <= others; i++) depart(t, { sender: EVENT_TYPES.length + i, attempt: 1 });
    }
    at(t + TIMING.latencyMs, now => arrive(now, request), request.sender);
  }

  function arrive(t, request) {
    busy = busy.filter(r => r.until > t); // a request that is done at this very moment has left
    if (!down && busy.length < capacity) {
      request.until = t + SERVICE_MS;
      busy.push(request);
      at(request.until, now => { if (!request.refused) finish(now, request); }, request.sender);
      return;
    }
    if (!down) {
      const working = busy;
      busy = [];
      goDown(t, 'overloaded', `${capacity + 1} requests at once, room for ${capacity}: the service falls over`);
      for (const r of working) {
        r.refused = true;
        at(t, now => refuse(now, r), r.sender);
      }
    }
    refuse(t, request);
  }

  function finish(t, { e, attempt }) {
    if (e) {
      receive(t, e); // cannot fail: an overload stands alone (engine/rules.js), so every payload here is good
      log(t, 'downstream', 'ack', e, { attempt });
    } else {
      served++;
      log(t, 'downstream', 'served', null, { note: `Another client got through, ${served} of ${others}` });
    }
  }

  function refuse(t, request) {
    refused++;
    if (request.e) log(t, 'downstream', 'refused', request.e, { attempt: request.attempt, note: `${request.e.type} refused with a 503: the service is down` });
    at(t, now => retry(now, request), request.sender);
  }

  function retry(t, { e, sender, attempt }) {
    if (attempt > guards.retryLimit) {
      if (e) giveUp(t, e, attempt, `retry limit (${guards.retryLimit}) reached`);
      return;
    }
    const backoff = backoffMs(guards.backoff, attempt);
    const wait = guards.jitterSeed ? spreadMs(guards.jitterSeed, sender, attempt, backoff) : backoff;
    if (e) log(t, 'queue', 'retry-scheduled', e, { attempt, note: `retry in ${wait} ms` });
    at(t + wait, now => (e ? send(now, e, attempt + 1) : depart(now, { sender, attempt: attempt + 1 })), sender);
  }

  return (t, e, attempt) => depart(t, { e, sender: e.seq, attempt });
}
