# Architecture

## Goal

Let a visitor see why integration reliability is hard and what the standard fixes cost. The visitor picks a failure, runs it, and reads the outcome in plain language. Then they turn on a safeguard and run it again.

## Shape: one producer, one queue, one downstream

```
 Producer            Queue / retry loop            Downstream
 (claims intake) ──► (at-least-once delivery) ──► (claim status service)
       │                     │                            │
       └──────────── trace log (every hop, timestamped) ──┘
```

- **Producer:** emits a short, fixed sequence of synthetic claim events for one claim: `ClaimSubmitted`, `ClaimAccepted`, `ClaimPaid`. Each carries `eventId`, `type`, `claimId`, `seq`, `status`, and `payload`.
- **Queue / delivery:** at-least-once. On timeout or 5xx it retries with backoff, up to a configurable limit. Messages it gives up on go to a dead-letter queue (DLQ).
- **Downstream:** applies events to a claim record (status, paid amount). This is where duplicates and misordering do damage: double payment, or a claim that ends up "Accepted" after "Paid".
- **Trace log:** one row per hop (send, attempt n, ack, timeout, retry scheduled, DLQ, apply, reject) with a virtual timestamp.

## Visitor controls

| Kind | Control | Default |
| --- | --- | --- |
| Failure | Downstream timeout (which attempt(s) time out) | off |
| Failure | Duplicate delivery (ack lost, message redelivered) | off |
| Failure | Out-of-order delivery (delay one chosen event by 500 ms so it arrives after the next one) | off |
| Failure | Schema change (producer renames `paidAmount` to `amountPaid`) | off |
| Failure | Overloaded service: many clients call it at once and it has room for a few (scenarios 7a and 7b; not a Free-form control) | off |
| Safeguard | Retry limit (0–5; both runtimes refuse a scenario above 5, the most the Java runner can finish inside its run limit, 120 virtual seconds, which is 30 s at the default scale) and backoff (none / fixed / exponential) | 3, exponential |
| Safeguard | Idempotency (dedupe on `eventId`) | off |
| Safeguard | Ordering (buffer when `seq` skips; drop stale `seq`) | off |
| Safeguard | Schema validation at the consumer (reject, don't guess) | off |
| Safeguard | Dead-letter queue for messages that give up | on |
| Safeguard | Replay after the producer fix: each DLQ entry is replayed once, a fixed delay after it was parked, with a fresh attempt count (scenario 6b; not a Free-form control) | off |
| Safeguard | Spread-out retries: each wait is a random part of the backoff, drawn from a seed in the scenario (scenario 7b; not a Free-form control) | off |

## Outputs the visitor sees

1. **Timeline:** each hop on a virtual clock, retries visibly stacking up.
2. **Queue panel:** cumulative counters (attempts, retries, parked / dropped events) while the trace plays, then the final DLQ, dropped and ordering-buffer contents (see below).
3. **Final claim record vs. expected record**, with the differences highlighted, for example "paid twice: $240 instead of $120".
4. **One-sentence verdict** plus the tradeoff of the safeguard that fixed it. For example, idempotency needs a dedupe store and a retention window, and buffering for order adds latency.
5. **Compared with your previous run** (Free-form only): after the second and later Free-form runs finish playing, the settings that changed, worded like the form (for example "Idempotent consumer (dedupe on eventId): off → on"), and a Previous / This run table of verdict, status, paid and events applied with differences highlighted, or "Same settings as your previous run." The UI keeps only the last completed Free-form run, in memory: a run replaced before it finishes is not kept, and switching mode clears it. Guided mode gets the same before/after from its scenario pairs.

## Simulated vs. executed

- **The simulation is deterministic and runs in the browser.** It uses a virtual clock with fixed latencies, and its only random numbers are a hash of a seed in the scenario file (7b), so each scenario replays identically. It's plain JavaScript with no dependencies, so it embeds directly in the static site. The page says clearly that it's simulated.
- **The executed runner** in `java/` is a Spring Boot 4.1.2 / Java 21 app. Before each scenario, it posts a healthy `ClaimSubmitted` event to `POST /claims/{id}/events` with a separate 10 s read timeout and a no-fault context. This exercises the actual JSON body binding and integer `X-Attempt` conversion; a health GET would leave them cold. Only after that POST completes does it reset the store, install the scenario context, and start the trace clock. The result's `warmupMs` records setup cost without including setup rows in the scenario trace. A four-thread scheduled executor runs the three independent blocking HTTP attempts and producer/retry timers, so an injected timeout or lost ack does not hold up unrelated events. An injected reorder delay is network time, as in the engine: `send` rows mark the start of the HTTP attempt, and the controller holds the delayed request before handling it, so the client's read timeout is already running; the run's timeline, not a sleep, ends the delay. A run does not finish until the downstream has processed every delayed request, so a delay longer than the read timeout is still applied in its own run, as in the engine. If that wait runs out (5 s) or is interrupted, the run fails; each store reset starts a new epoch, and a request from an earlier epoch is dropped, so it never reaches the next run. Every POST carries its run's epoch in an `X-Run` header, so a request held up before it reached the controller, which its run never waited for, is also refused with a 409 when it arrives after its run has ended. Its timings are the simulation's, at one scale (#197): by default the runner runs the engine's `TIMING` at `lab.time-scale` (0.25) of their length, each rounded as `Math.round(engine value × scale)`, the configuration `npm run differential` checks. So the JDK `HttpClient` uses a 500 ms read timeout, the producer sends at 0, 25 and 50 ms, retries use a 250 ms backoff base, an injected reorder delay lasts 125 ms and a replay comes 1250 ms after parking. `LabProperties` holds the five engine values as named constants; an explicit `lab.*-ms` property still wins over its scaled default, which the race tests use to pin their own timings. Each recording's `timing` block carries the five timings and the `timeScale` it ran at, and `test/timing-contract.test.js` checks every `executed/` file against `TIMING` at that scale, so the two runtimes cannot change their timings apart without a red test. 422 is non-retryable, and exhausted messages are dead-lettered or dropped. The controller holds injected timeout requests without applying them, or applies events before holding a lost ack, and uses the same consumer safeguards as the engine. Warming removes one-time POST initialization from scenario timing. The run's order does not depend on the scheduler: every emission, retry, replay, end of a delay and handling of an answer or timeout is a step on a logical timeline (its `sendAtMs`, timeout, backoff or replay time). A step runs once its wall-clock wait is over, every step due before it has run, and no request is in transit or being processed; the controller reports each request (numbered in an `X-Send` header) as delayed, held or processed. No step runs until all three emissions are on the timeline, so a setup thread stalled after arming the first emissions cannot let a later step, such as a timeout, run before an emission due earlier exists. Likewise a delayed request stops holding the timeline only in the same hold that puts the end of its delay on it, so a downstream thread stalled in between cannot let a timeout run ahead of that end. So a slow healthy request is never overtaken and a late timer cannot reorder a run; only the injected faults reorder deliveries. Read timeouts stay real in normal runs: a request with no answer within the read timeout (500 ms by default) times out, injected or not, so a machine starved enough to delay a loopback request that long still changes the outcome. The export to `executed/` uses logical timeouts instead (`ScenarioRunner.Timeouts.LOGICAL`): a request times out on the timeline when the controller holds it for an injected timeout or lost ack, or delays it to or past the read timeout, and its real answer, when it comes, is ignored. Otherwise the client waits up to a 10 s transport bound, and a request with no answer by then fails the run rather than being recorded as a timeout. So a recording depends on the scenario's faults, not on how busy the machine was. The client and executor are closed after each run. `ScenarioRunnerTest` runs all fourteen scenarios over real HTTP against the shared expectations; recorded traces in `executed/` ship to the site through `build.mjs`, and `npm run recordings` (the `recordings` CI job) re-records them and fails when they no longer match what the runner does, apart from wall-clock timing.

## Engine boundaries (so the simulator and the Java runner share scenarios)

- `scenarios/*.json`: failure injections, safeguard settings, and the expected final record. Each needs a non-empty `lesson`: `scripts/build.mjs` refuses a scenario without one, because Guided mode shows it after every run. It also refuses a scenario that breaks a rule in `engine/rules.js`, naming the scenario and the field. That includes the file's own fields: `id`, `title`, `order` and `expect`.
- `engine/engine.js`: the engine runs. Pure function `run(scenario, overrides) -> { trace, record, expected, dlq, dropped, buffered, stats, guards, verdict }`. No DOM access, and no validation: it is shipped, and no browser path can give it a scenario that breaks a rule. Guided runs the shipped scenarios, which the build checks; Free-form builds its scenario from fixed select values, checkboxes and engine constants; the Free-form hint reruns it with the `SAFEGUARD_CHANGES` overrides, all valid. `test/ui.test.js` checks every Free-form control value and hint rerun against the rules.
- `engine/overload.js`: what happens to a message once it is sent to an overloaded service (`failures.overload`, #232; the rules are in [SCENARIOS.md](SCENARIOS.md)). It hands the engine a network of its own through the third argument of `run()`, so the engine's own delivery code is untouched. Its own `run()` plays any scenario, and `checkedRun()` and the tests use it. The build ships it as `dist/storm.js`, together with 7a and 7b, and the page loads that when a visitor opens one of them, so the first load stays inside its byte budget. In Java the rules are in `ServiceLoad`, which the controller asks about each request. The requests are real and are held open while the service works on them; the timeline decides which are in the service together. It counts in microseconds, because the engine's 50 ms are 12.5 ms at the default scale.
- `engine/rules.js`: the rules validate, in Node only (#196). `refusal(scenario, overrides)` returns `{ rule, reason }` for the first rule a scenario breaks, or null. `Scenario.fromMap` checks the same rules in the same order, so both runtimes name the same rule id: the field path for a single-field rule (`safeguards.backoff`) and `failures.poison+schemaChange`, `failures.overload+other` and `safeguards.jitterSeed-failures.overload` for the cross-field rules. Each words its reason its own way (#198), and a refused combination's differential outcome is `{ refused: <rule id> }`. `test/differential/refusals.json` and `non-object-sections.json` are tables both runtimes' tests read, including rows that break two rules, so the rule order cannot drift apart. `fileRefusal(file)` checks the fields only a scenario file carries, before those rules, and `Scenario.fromFile` checks the same ones in the same order (#217): `id` (lowercase letters, digits and single hyphens), `title` (a string), `order` (a number) and `expect` (an object, not a list). The last three may be absent, but not null. They are not part of `refusal()`, because the differential's combinations have ids that name no file. Both runtimes' tests read `test/differential/file-refusals.json` and `file-field-types.json`, which lists the JSON types each field accepts. `checkedRun(scenario, overrides)` throws `Scenario <id>: <reason>`, with the rule id as `rule`, or returns `run()`. The build, the tests and the differential use it; `scripts/build.mjs` does not emit it, so it adds nothing to the shipped bundle.
- `ui`: renders a trace. It can't tell whether the trace came from the simulator or from a recorded Java run.

## Visitor modes

A picker on first visit offers **Guided** (one scenario at a time, with expected vs. observed and a verdict), **Free-form** (the full control panel) or **Detective** (a wrong record and its trace with the cause hidden; `ui/detective.js` builds the cases from the scenarios and runs `engine.run()` with each safeguard to decide which choice works). The choice is remembered per browser in `localStorage` (key `ifl-mode`) and can be switched at any time. A separate toggle replays either the simulated run or the recorded Java run (`ifl-source`). Guided, Free-form and the toggle are in `ui/lab.js`.

From Guided, **Try this in Free-form** opens the current scenario in Free-form with its failures and effective safeguards (`{ ...DEFAULT_SAFEGUARDS, ...scenario.safeguards }`) filled in, so a visitor can change one thing and run it again. It saves `ifl-mode=free` like the mode switch, does not run, and focuses the first control. `toFormValues(scenario)` decides from the scenario data whether the form can express it: poison messages, replay after fix and delays other than 500 ms have no Free-form control, so 6a and 6b do not offer it. Reaching Free-form any other way shows the defaults.

## Tests

- `test/engine.test.js`: all fourteen scenarios against their `expect` blocks, determinism, and targeted trace assertions.
- `test/overload.test.js`: the overloaded service: 7a and 7b in detail, the capacity as the one thing that decides, 1,000 seeds, and the traces of the twelve earlier scenarios held to what they were (`test/differential/first-twelve.json`).
- `test/ui.test.js`: accessibility structure of the UI (heading levels, labels, focusable trace region), final queue snapshots, deferred loading of recordings, and the Guided-to-Free-form pre-fill (every expressible scenario reproduces its guided run), and the Free-form comparison with the previous run.
- `test/dist.test.js`: `dist/` matches `npm run build` output, every scenario has exactly one recording, `dist/engine.js` carries no refusal text, and the initial static import graph excludes recordings and stays under the byte baseline.
- `test/timing-contract.test.js`: every recording in `executed/` carries a `timeScale`, 0.25 for the shipped ones, and each of its five timings is the engine's `TIMING` value at that scale, rounded. It needs no Java build.
- `test/build.test.js`: `scripts/build.mjs` accepts only its fixed target names, and refuses a scenario without a lesson or one that breaks a rule, including every row of the shared scenario-file tables.
- `java/src/test/java/dev/dflippojr/lab/ScenarioRunnerTest.java`: runs all fourteen scenarios over real HTTP against the same expectations and checks that independent deliveries proceed during a timeout.
- `java/src/test/java/dev/dflippojr/lab/OverloadTest.java`: `ServiceLoad`'s rule on its own, the spread of retries against the engine's table, and crowds just within and just past the capacity over real HTTP.
- `java/src/test/java/dev/dflippojr/lab/ScenarioRunnerSlowArrivalTest.java` and `ScenarioRunnerLateTimerTest.java`: a healthy E1 held at the store past E2's emission time, and E1's emission timer fired after E2's, each keep the scenario's order.
- `java/src/test/java/dev/dflippojr/lab/ExportRunnerStallTest.java`: exports every scenario while the store holds the first E2 of each run for 600 ms, past the 500 ms read timeout, and expects the committed `executed/` apart from wall-clock fields.
- `java/src/test/java/dev/dflippojr/lab/ScenarioRunnerDelayHandoverTest.java`: stalls the downstream thread of an out-of-order delay (E2) right after the timeline stops waiting for it, until the timeline has either ended the delay or timed E1 out, and expects the run to equal an unstalled one. It runs with real and logical timeouts.
- `java/src/test/java/dev/dflippojr/lab/ScenarioRunnerStartupTest.java`: stalls the setup thread after it arms E2's emission and before it adds E3's, and expects the 4-combined export to match the committed recording.
- `java/src/test/java/dev/dflippojr/lab/ScenarioRunnerLifecycleTest.java`: failure and cleanup paths of a run, including that an emission already due when the timeline starts still runs on a scheduler worker, never on the setup thread.
- `java/src/test/java/dev/dflippojr/lab/ScenarioRunnerLogicalTimeoutTest.java`: with logical timeouts, an injected delay past the read timeout still times out, and a request held past the transport bound fails the run.
- `java/src/test/java/dev/dflippojr/lab/ScenarioRunnerOrderingTest.java`: holds the first warm-up POST beyond the scenario read timeout using latches, checks that later events wait for setup, and reports the warm-up duration.
- `java/src/test/java/dev/dflippojr/lab/ScenarioRunnerStressTest.java`: starts a fresh JVM and Spring server for every sample (one by default, opt into 30 with `-Dlab.stress.runs=30`), preserves the original outcome assertions, and closes each server and child process.

Commands: `npm test` and `cd java && ./mvnw -DforkCount=1 verify`. For 30 cold samples: `./mvnw -DforkCount=1 -Dtest=ScenarioRunnerStressTest -Dlab.stress.runs=30 test`.

## Not built

- No timing or load measurements. Nothing here claims how long a visit takes.

## History

Planning notes, kept for context. The sections above describe the current system.

- First drafted on 2026-09-29. The goal then was that a visitor could see the point "in under a minute"; this was never measured.
- The browser simulation came first and Java/Spring second, following the career plan. The stack was open and Spring was a natural fit rather than a requirement.
- The claims domain uses three events (`ClaimSubmitted`, `ClaimAccepted`, `ClaimPaid`) because duplicates and misordering have obvious costs and it is familiar from EDI work.
- A virtual clock, not real waiting, so a 30-second retry storm plays in about 3 seconds.
- Decided with Daniel (2026-09-29): the v2 stack is a Java/Spring Boot producer and consumer that run the same `scenarios/*.json` and export traces in the engine's trace format; the schema change is in v1 (scenarios 5a/5b); Guided/Free-form mode picker. All three are implemented.
- The repo is public and MIT licensed.

### Final queue snapshots

The UI displays the result's final `dlq`, `dropped`, and `buffered` snapshots after
trace playback finishes, in both Guided sources and Free-form simulation. These
are final contents, not live in-flight counts. DLQ and dropped entries include
event ID, type, reason and delivery attempts; buffered entries include ID, type
and sequence. Empty groups explicitly show zero and Empty. The animated trace's
Parked / dropped events counter remains cumulative: a successful replay can leave
one historical parked event and an empty final DLQ.
