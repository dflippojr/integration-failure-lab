# Scenario matrix

The expected record for every scenario is: claim `C-1001`, status `Paid`, paid amount `$120.00`, three events applied exactly once in order.

## Built scenarios

| # | Failure injected | Safeguards | Expected observed outcome | Lesson |
| --- | --- | --- | --- | --- |
| 1a | Downstream times out on attempts 1–2 of `ClaimPaid` | Retry limit 3, exponential backoff | Delivered on attempt 3; final record correct; about 7 s of virtual delay | Retries with backoff absorb transient failures. |
| 1b | Same, but the downstream stays down for 5 attempts | Retry limit 3 | `ClaimPaid` goes to the DLQ; the record stays `Accepted` and unpaid, but the DLQ shows it | A retry limit trades completeness for bounded load. Somebody has to watch the DLQ. |
| 1c | Same as 1b | Retry limit 0 (fire and forget) | Event silently lost; no DLQ entry | With no retries, a hiccup becomes data loss. |
| 2a | Ack for `ClaimPaid` lost, so the queue redelivers it | Idempotency off | `ClaimPaid` applied twice; paid amount `$240.00` | At-least-once delivery means duplicates will happen. |
| 2b | Same as 2a | Idempotency on (dedupe by `eventId`) | Second delivery recognized and skipped; record correct | Idempotency fixes it, at the cost of a dedupe store and a retention window. |
| 3a | `ClaimAccepted` delayed past `ClaimPaid` (arrives out of order) | Ordering off | Final status `Accepted` after payment; record wrong | Last-write-wins is wrong when events can arrive late. |
| 3b | Same as 3a | Ordering on (buffer until `seq` gap fills) | `ClaimPaid` held until `ClaimAccepted` arrives; record correct; extra latency shown | Ordering guarantees add latency and need a timeout for gaps that never fill. |
| 4 | Combined: timeout on `ClaimAccepted` + retry makes it arrive after `ClaimPaid` + ack lost on `ClaimPaid` | All safeguards on | Correct record; trace shows each safeguard firing | Real incidents are combinations of failures. |
| 5a | Producer renames `paidAmount` to `amountPaid` on `ClaimPaid` | Schema validation off | Consumer reads a missing amount as zero; status `Paid` but paid `$0.00` | Lenient parsing turns a contract break into bad data. |
| 5b | Same as 5a | Schema validation on | `ClaimPaid` rejected as non-retryable and sent to the DLQ; status stays `Accepted`, loudly | Fail at the boundary; a rejected message is fixable, a wrong record may not be noticed. |
| 6a | Poison message: the producer ships `ClaimPaid` with the amount as text, so the consumer fails on every delivery | Retry limit 3, DLQ, no replay | Four failed attempts, then `ClaimPaid` sits in the DLQ; status stays `Accepted` and unpaid, visibly | Retrying a message that can never work only delays the failure; the DLQ holds it but nothing repairs the record. |
| 6b | Same as 6a | Replay after the producer fix | The fix ships and `ClaimPaid` is replayed 5 s after it was parked, with a fresh attempt count; the DLQ drains and the record is correct | Separate "retry later" from "never going to work": park it, fix the cause, replay. |
| 7a | The service goes down for half a second just as 12 clients send it something, `ClaimPaid` among it. It has room for 3 requests at a time | Retry limit 3, exponential backoff | Every client is refused, waits equally long and comes back with all the others; each return knocks the recovered service over again. Nobody gets through, and `ClaimPaid` ends in the DLQ | Backoff alone keeps clients in step, so more retries only repeat the pile-up. |
| 7b | Same as 7a | The same, with each wait a random part of the backoff (`jitterSeed`) | The retries arrive spread out, the service never has more than it has room for, and all 12 get through; record correct after about 1.5 s | Random spread (jitter) costs nothing and lets the service come back. It lowers the odds of a pile-up; it does not rule one out. |

### The overloaded service (7a, 7b)

`failures.overload` is `{ event, clients, capacity }`. Nothing in a scenario says which request is refused. The first `event` finds the service down, and the other clients send theirs at the same moment. From there on the outcome follows from these rules, which `engine/overload.js` and `ServiceLoad.java` both have:

- A request reaches the service 50 ms after it was sent and stays in it for 80 ms.
- The service has room for `capacity` requests at a time. One more knocks it over: it answers 503 to that request and to every request it was working on, and to whatever arrives in the 500 ms until it is back up.
- Every client has the scenario's retry limit and backoff. The other clients write to claims of their own, never to `C-1001`, and are not replayed.

When requests arrive together, either there is room for all of them or none gets through, so it does not matter who asks first. The same crowd with room for 12 gets through on its first retry; with room for 11 it never does.

`safeguards.jitterSeed` (a whole number from 1 to 2147483647; leave it out for no spread) replaces each wait by a random part of it, from 0 up to the whole backoff. The part is a hash of the seed, the client and the attempt, so a scenario file always gives the same trace, and both runtimes compute the same waits (`test/differential/spread.json`). 7b does not hang on its seed: with 7a's crowd, 984 of the seeds 1 to 1000 deliver the claim. The other 16 are why the retry limit and the DLQ stay on.

`clients` is a whole number from 2 to 20 and `capacity` one from 1 to 20. An overloaded service cannot be combined with another failure, and `jitterSeed` needs one: both runtimes refuse anything else.

Payload faults (`poison`, `schemaChange`) change what the producer sends. They only have an effect on `ClaimPaid`, the one event with an amount. On `ClaimSubmitted` and `ClaimAccepted` they are accepted and change nothing. A replay after the fix (`replayAfterFix`) sends the original payload for either fault. A scenario that sets both on the same event is refused, because the two runtimes would otherwise compose them differently: by `refusal()` in `engine/rules.js`, which `npm run build` and the tests run, and by `Scenario.fromMap` in Java. `run()` itself does not check, so a host page that passes it such a scenario gets a wrong record instead of an error. Each dead-lettered message is replayed once, on its own timer, a fixed delay after it was parked (`TIMING.replayAfterMs` in the engine, `lab.replay-delay-ms` in Java); a replay that gives up again stays in the DLQ.

Schema validation (5b) rejects a `ClaimPaid` with no numeric `paidAmount` as non-retryable. A wrongly typed amount, such as the text `"120.00"`, is still handled as poison (6a) when schema validation is on: the poison check runs before the schema check, so the message is retried to the retry limit and dead-lettered, the same as with validation off. Both runtimes keep this order (`receive()` in `engine/engine.js`, `ClaimStore.receive` in `java/`), and `test/engine.test.js` and `ScenarioRunnerTest` pin the outcome.

## Acceptance criteria for v1

Scenario files are `scenarios/<id>-*.json`. Tests: `npm test` and `cd java && ./mvnw verify`.

- [x] Every scenario above replays identically, with engine unit tests asserting the final record and the key trace rows. Covered by `test/engine.test.js` (an expectation test and a determinism test per scenario, plus trace assertions for 1a, 1b, 2a, 2b, 3a, 3b, 4, 5b, 6a, 6b) and `test/overload.test.js` (7a, 7b). The Java runner asserts the same records in `ScenarioRunnerTest.java`.
- [x] Each run shows expected vs. observed and a one-sentence verdict. `judge` in `engine/engine.js` produces the verdict (tested in `test/engine.test.js`); `ui/lab.js` renders the comparison table. The rendered table itself has no automated test.
- [ ] Works with a keyboard: partly automated. `test/ui.test.js` checks control labels and that the trace region is focusable; full keyboard operation is manual.
- [ ] Works at 390 px width: manual. `ui/lab.css` has a `max-width: 640px` rule, but no test checks the layout.
- [ ] Respects `prefers-reduced-motion` by showing the timeline without animation: implemented in `ui/lab.js`, not covered by a test.
- [x] Labeled "Simulated in your browser with synthetic data." The note is `SIM_NOTE` in `ui/lab.js`, which extends that wording with the timing; no test asserts the text.
