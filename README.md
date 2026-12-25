# Integration Failure Lab

Break a small healthcare-style integration on purpose, then watch what happens: traces, retries, queue state, and final outcomes. Flip on deduplication, retry limits, or ordering guarantees and run the same failure again.

Try it on [dflippojr.dev](https://dflippojr.dev/#lab), where it's the site's playground.

[![45-second demo: lose the ack for ClaimPaid, watch the retry pay the claim twice, then turn on the idempotent consumer and rerun](demo/out/lab-demo-poster.png)](demo/out/lab-demo.mp4)

*45-second silent demo ([MP4](demo/out/lab-demo.mp4), 1.8 MB): break the claims integration, see the failure, fix it. Captions are burned in. See [Re-rendering the demo](#re-rendering-the-demo).*

**Status:** v1 simulation engine and all fourteen scenarios built and tested (`npm test`, Node 22.8+, no runtime dependencies). Browser UI built (`ui/`): a first-visit picker for **Guided**, **Free-form** or **Detective** (read a failure from its trace and pick the safeguard; the engine checks the choice by running it), animated trace, expected-vs-observed record, verdict, and final Dead-letter queue, Dropped messages, and Ordering buffer contents. Each final group shows its count and either entry details or an explicit empty state. Trace counters (including Parked / dropped events) are cumulative history, not current queue occupancy: replay can drain the final DLQ while leaving historical parked events counted. Snapshots appear when playback finishes, including with reduced motion, and clear on a new run or mode, scenario, or source switch. **v2 (Java 21 / Spring Boot)** in `java/` executes the same scenario files over real HTTP (a delivery queue with read timeouts, retries, and a dead-letter queue posting to an embedded-Tomcat claim-status service with server-side fault injection) and exports traces to `executed/`. Guided mode on the site can replay those recorded runs next to the simulation.

- [Architecture](docs/ARCHITECTURE.md): components, event model, what's simulated vs. executed
- [Scenarios](docs/SCENARIOS.md): the v1 scenario matrix with expected outcomes
- `engine/engine.js`: pure, deterministic simulator: `run(scenario, overrides) -> { trace, record, dlq, dropped, buffered, stats, verdict }`
- `engine/overload.js` (ships as `storm.js`, which the page loads when 7a or 7b is opened): the overloaded service and the spread-out retries of scenarios 7a and 7b. Its `run()` plays every scenario.
- `engine/rules.js` (Node-only, not shipped): the scenario rules the Java runner enforces. `refusal(scenario, overrides)` gives the reason a scenario would be refused, and `checkedRun()` refuses before running. `fileRefusal(file)` does the same for the fields only a scenario file carries: `id` (lowercase letters, digits and single hyphens), `title` (a string), `order` (a number) and `expect` (an object). The tests, the differential and the build use it, so a scenario file that breaks a rule fails `npm run build`.
- `scenarios/*.json`: the scenarios, shared by the engine and the Java/Spring runner in `java/`

## Develop

```sh
npm ci            # first: installs esbuild (the build minifies dist/) and Playwright
npm test          # engine and UI tests
cd java && ./mvnw verify   # executes all fourteen scenarios over real HTTP (Java 21)
java -jar target/integration-failure-lab-0.1.0-SNAPSHOT.jar --lab.export-dir=../executed   # from java/, after verify: re-record traces
npm run build     # from the repo root: assemble minified dist/ (engine, UI, CSS, generated scenarios.js and executed.js)
# the tests fail if dist/ or executed/ drift from their sources, so run npm run build and commit dist/ after changing them
python -m http.server 4180 --directory dist   # open http://127.0.0.1:4180
```

The runner reads scenarios from `../scenarios` relative to where it starts, so run the jar from `java/`.

### Recording drift

**Replay real run** plays `executed/`, so the recordings must be what the current Java runner does, not what an older build did. `npm run recordings` (after `cd java && ./mvnw -B package -DskipTests`) re-records every scenario into a temp directory and compares it with the committed `executed/`. It leaves out `generatedAt`, `warmupMs`, `runtime` (the JDK build) and each trace row's wall-clock `t`, and ignores key order. Any other difference fails the run with a line diff per file: trace order and contents, `record`, `dlq`, `dropped`, `buffered`, the guards and configured timings, `index.json`, or a missing or extra recording. On a failure the temp directory is kept and its path printed. The `recordings` CI job runs it on every push. The recordings use the simulation's timings at one scale: by default the runner runs the engine's `TIMING` at `lab.time-scale` = 0.25 (a 500 ms ack timeout, a 250 ms backoff base, sends at 0/25/50 ms, a 125 ms reorder delay and a 1250 ms replay), the configuration the differential checks. Each recording's `timing` block carries those five timings and its `timeScale`, and `test/timing-contract.test.js` (part of `npm test`, no Java build needed) fails when a recorded timing is not `Math.round(TIMING value × timeScale)`, so the engine and the runner cannot change their timings apart. When a Java change is meant to alter behaviour, re-record from the repository root and commit `executed/` and the rebuilt `dist/`:

```sh
cd java && ./mvnw -B package -DskipTests && java -jar target/integration-failure-lab-0.1.0-SNAPSHOT.jar --lab.export-dir=../executed
cd .. && npm run build
```

The export mode runs the first scenario once and discards it before recording, so a cold JVM cannot reorder the first recording. Its requests are real HTTP, but it judges timeouts on each run's logical timeline instead of by the wall clock: a request times out only when the scenario injects a timeout or a lost ack, or delays it to or past the read timeout (500 ms by default). So a busy machine or a paused JVM slows the export down but cannot add a timeout to a recording. A request with no answer within a 10 s transport bound fails the export as an infrastructure problem instead of being recorded as a timeout. Normal runs and the differential keep real read timeouts.

### Differential testing

The fourteen scenarios only pin down fourteen points of what Free-form can reach. `npm run differential` (after `cd java && ./mvnw -B package -DskipTests`) checks a generated subset of it, 920 combinations, not the whole Free-form space. `test/differential/combos.mjs` generates them and gives each stratum and its count in its header comment. The script runs each through `engine.run()` and, in one JVM, through the Java runner's batch mode (`--lab.differential-in=<file> --lab.differential-out=<file>`, `DifferentialRunner`, four combinations at a time, each worker with its own store and port) over real loopback HTTP. Java runs on its default timings, which are the engine's own timing model at a quarter of its speed (`lab.time-scale`, `TIME_SCALE` in `scripts/differential.mjs`), so the differential checks the same configuration that records `executed/` and passes the runner no timing arguments. `--scale <f>` runs Java at another fraction, as `--lab.time-scale=<f>`. The runner's limit for one run follows the scale: 120 s at 1, 60 s at 0.5, 30 s at the default 0.25 and below. Both sides write the same normalised outcome: the record and the DLQ, dropped and buffered event ids, without timings. The verdict is not compared: `judge()` derives it from those fields, and the site judges recorded runs with the engine's own `judge()`. A refused combination's outcome is `{ refused: <rule id> }`, the first rule it breaks, so both sides must refuse by the same rule while each words its reason its own way. None of the generated combinations breaks two rules, so the run also takes every row of the two shared refusal tables, `test/differential/refusals.json` and `non-object-sections.json`, through both sides as refusal cases with a summary line of their own (`--only` takes their ids too). That is what holds both runtimes to the same rule order. Any combination whose outcomes differ fails the run with both outcomes and a repro line (`npm run differential -- --only <id>`, with `--scale <f>` when the run used another scale). Owner-decided divergences go in `test/differential/known.json`: at most three, each with an issue link and the exact combination ids it explains. A listed combination whose outcomes agree again fails the run as stale, so the file only shrinks.

For `--scale`, 0.25 is the scale the checks use. Very small scales are a smoke test only: send times can fall together (0, 1 and 1 ms at 0.005, the smallest accepted scale), and real read timeouts get as short as 10 ms, so scheduling delays on the machine could decide a run.

An optional `lab.send-at-ms` override must supply exactly three emission times, one each for E1, E2, and E3 (for example, `--lab.send-at-ms=10,50,90`). Omitting it or supplying an empty list uses `0,40,80`; incomplete lists fail configuration binding before delivery starts.

The website vendors the bundle into `public/lab/` (`node scripts/build.mjs site`, which writes to `../personal-website/public/lab`, so the website checkout must sit next to this repo). The build takes a fixed target name, not a path: `dist` (the default), `site`, or `test` (the git-ignored `dist-test/` the UI tests use); anything else exits with an error.

Every build writes `build.json` beside the bundle: `{ "gitCommit": "<sha>", "builtFrom": "integration-failure-lab" }`. `gitCommit` is HEAD, with `-dirty` appended when the checkout has uncommitted or untracked changes (`unknown` outside a git checkout); the `site` target refuses both, so a vendored copy always names a clean commit. `dist/build.json` is git-ignored because a commit cannot contain its own SHA; every other file in `dist/` is committed and checked against a fresh build.

Each `main` commit that passes the `gate` check is published as the rolling **lab-bundle** pre-release (`releases/tag/lab-bundle`): `lab-bundle.zip` holds `dist/` with its `build.json`, and `build.json` is also attached on its own. To check whether a site copy has fallen behind, run `node scripts/site-freshness.mjs ../personal-website/public/lab [ref]` from an up-to-date checkout of this repo (`ref` defaults to `main`; pass `origin/main` in a fresh clone). It prints `current: ...` and exits 0 when the stamp names `ref`'s commit. It exits 1 with `stale by N commits (M changed dist/)`, or with `stale: ...` when `build.json` is missing, unreadable, unstamped, `-dirty` or from a commit that is not on `ref`. Usage errors exit 2.

Mount with `mountLab(element, { headingLevel, scenario })`: the scenario title is an `h3` by default, for a lab placed under an `h2`; pass the level that fits your page (2-6). To link to a failure, pass `scenario` as a full ID (`2a-duplicate`) or its chip prefix (`2a`), in any case: the lab opens Guided on that scenario without running it, moving focus or scrolling, and without saving Guided as the visitor's mode (the saved run source still applies). An unknown, empty or non-string value is ignored.

Guided mode loads `executed.js` only when **Replay real run** is activated. Selecting Executed or restoring a saved `ifl-source=exec` preference does not fetch recordings. A small `RECORDING_IDS` manifest in generated `scenarios.js` comes from actual recording keys (derived from `SCENARIOS` when every scenario has one), so scenarios without recordings remain simulation-only. Pending loads share one import across mounts and disable repeated Run requests; changing mode, scenario, or source discards the old playback request. Successful imports stay cached. Loading and failures appear in the named **Replay status** region; failures offer **Retry replay**, and simulation remains usable.

The build minifies each shipped file on its own with esbuild (pinned in `devDependencies`): no bundling, no source maps, and the same export names, so `executed.js` stays a separate lazy import. The readable sources are `engine/engine.js`, `ui/lab.js`, `ui/detective.js` and `ui/lab.css`, and `engine/overload.js` for `storm.js`; `engine/rules.js` is not shipped. Output is byte-identical on Windows and Linux, apart from the commit in `build.json`.

The initial static JS graph is now `lab.js ? engine.js, scenarios.js`; `executed.js`, `detective.js` (Detective mode) and `storm.js` (scenarios 7a and 7b) are dynamically imported on demand. When one of these requests fails, the page's retry button asks for the same file with a query on its address (`storm.js?1`, then `?11`), because older Chromium (155, for one) never asks again for an address that failed. The host must therefore ignore a query on these names, as static file servers do; a file that loaded is kept and never loaded twice. Generated `scenarios.js` carries only the six fields the browser reads (`id`, `title`, `summary`, `failures`, `safeguards`, `lesson`); the `expect` oracle and the `order` sort key stay in `scenarios/*.json`. For 7a and 7b it carries only `id` and `title`; the rest is in `storm.js`.

The budget and its history live in `test/dist.test.js`. To measure the current figures from the repository root (normalize generated LF and checked-out CRLF consistently):

```sh
node --input-type=module -e 'import {readFileSync} from "node:fs"; import {gzipSync} from "node:zlib"; for (const f of ["lab.js","engine.js","scenarios.js","executed.js","detective.js","storm.js","lab.css"]) { const b=Buffer.from(readFileSync("dist/"+f,"utf8").replace(/\r?\n/g,"\r\n")); console.log(f,b.length,gzipSync(b,{level:9}).length); }'
```

The drift tests also traverse the static imports, check that recordings are absent, and verify both normalized totals stay under the minified budget, whose values and history live in `test/dist.test.js`.

All data is synthetic. No real payers, patients, or PHI.

### Re-rendering the demo

The clip is rendered with [HyperFrames](https://github.com/heygen-com/hyperframes) (Apache-2.0). After a UI change, run `npm run demo:render` from the repository root (Node 22+, after `npm ci` and `npx playwright install chromium`), check the new clip, and commit `demo/out/`. The command:

1. builds the current `engine/`, `ui/` and `scenarios/` into the git-ignored `dist-test/` and drives the real lab with Playwright (`demo/capture.mjs`): Free-form, **Ack lost for** ClaimPaid, **Run**, then **Idempotent consumer** and **Run** again. Captures go to the git-ignored `demo/scenes/captures/`, and the script stops if the lab no longer pays $240.00 and then $120.00.
2. renders the committed scenes in `demo/scenes/index.html` (camera moves, highlights and captions over those captures) to `demo/out/lab-demo.mp4` (H.264, 1920x1080, 30 fps, 45 s) and takes `demo/out/lab-demo-poster.png` from 22 s. It fails if the clip is over 5 MB.

HyperFrames, FFmpeg (`ffmpeg-static`) and GSAP are pinned in `demo/package.json` with their own lockfile, and the first run installs them into `demo/node_modules/`. They are not part of the root install, CI or `dist/`. HyperFrames downloads its own headless Chrome (about 270 MB) into `~/.cache/hyperframes` on first use. Renders use two workers and software GL. With the same machine and inputs, they are byte-identical. Another OS or font set can differ by a few pixels. To change the story or captions, edit `demo/scenes/index.html` and `demo/capture.mjs`. To check the composition, run `node demo/node_modules/hyperframes/bin/hyperframes.mjs check demo/scenes` after a render.

### Disposable UI testing

See [the UI testing contract](docs/ui-testing.md) for isolated startup, synthetic journeys, device coverage and cleanup. Run `npm ci`, then `npx playwright install chromium webkit`, and `npm run test:ui -- --workers=1`. The test runner owns its loopback server; finish with `npm run ui:stop`, including after failures. For manual exploration use `npm run ui:start` and the printed local URL. No backend or credentials are required.

### Manual requests

While the app is up, you can post to `POST /claims/{claimId}/events` yourself, with an integer `X-Attempt` header. The endpoint checks the body's shape only: `eventId`, `type` and `status` must be strings, `seq` a 32-bit integer and `payload`, if present, an object. Anything else gets a 400, which is not retryable, rather than the 500 that means "processing error, retry" in this lab. It does not validate event ids or amounts: it accepts unknown events, a negative or fractional `paidAmount` and any `{claimId}`. A text `paidAmount` on a `ClaimPaid` event still gets the poison 500. This endpoint is a teaching toy, not a real downstream.

### CI

Run the five test jobs locally with `npm run ci:local` (see [AGENTS.md](AGENTS.md)); `gate-guard`, `publish` and SonarCloud run only on GitHub.

GitHub Actions runs four workflows. `ci.yml` runs on pushes and pull requests, `sonar.yml` on pushes to `main` and on pull requests, `gate-guard-target.yml` on pull requests, and `review.yml` when a pull request opens and when it is dispatched by hand:

- `.github/workflows/ci.yml`: five test jobs, a `gate-guard` job, a `gate` job and a `publish` job. `gate` is the one check to require, next to the `gate-guard` check from `gate-guard-target.yml` below.
  - `engine`: `npm run lint` (ESLint recommended rules, `eslint.config.js`), then `npm run test:coverage` (on the Node version pinned in `.nvmrc`, which every `setup-node` step reads), which is `npm test` with line and branch coverage floors. The two `--test-coverage-include` patterns keep files outside the repository, such as the system modules a Linux distribution's Node loads, out of the total.
  - `java`: `./mvnw -B verify` in `java/` (Java 21), including a JaCoCo line-coverage floor.
  - `differential`: `npm run differential` against a freshly built runner jar (see [Differential testing](#differential-testing)).
  - `recordings`: `npm run recordings` against a freshly built runner jar (see [Recording drift](#recording-drift)).
  - `playwright`: isolated desktop/Pixel 7 Playwright journeys in light, a host-token and Guided/Free-form smoke test on both dark projects, plus desktop-light breakpoint and live-resize checks on GitHub-hosted runners with one worker.
  - `gate-guard`: an early signal that calls the shared gate guard described below from this pull request's head. It only prints a notice on pushes. It is not the judge: `gate-guard-target.yml` posts the `gate-guard` check that the ruleset requires.
  - `gate`: runs after `engine`, `java`, `differential`, `recordings`, `playwright` and `gate-guard` even when one fails, and passes only when all six succeed.
  - `publish`: runs on pushes to `main` after `gate` succeeds, and publishes the rolling `lab-bundle` pre-release.
- `.github/workflows/sonar.yml`: SonarCloud analysis with coverage (lcov from the Node test runner, JaCoCo from the Java module). It runs on pushes to `main` and on pull requests from this repo, and fails when the quality gate fails. A newer push cancels a PR's running analysis, but runs on `main` are never cancelled. Project keys are in `sonar-project.properties`. Automatic analysis must be off in SonarCloud, because this workflow is the analysis.
- `.github/workflows/gate-guard-target.yml`: the shared gate guard from dflippojr/.github, pinned by full commit SHA. It posts the `gate-guard` check, which fails a pull request that deletes or skips tests, adds or raises retries, or edits workflows, coverage floors or Sonar config, unless the owner's `gate-change-approved` label was applied after the newest push. It runs under `pull_request_target`, so GitHub reads it from `main` and a pull request can't rewrite the check that judges it; it reads the pull request's diff as data and never checks out or runs its code. The `main` ruleset requires `gate-guard` next to `gate`, both from GitHub Actions.
- `.github/workflows/review.yml`: the automated code review, a thin caller of the shared review workflow in dflippojr/agent-harness. It reviews a pull request once, when the pull request opens, if the pull request comes from this repository and is not from Dependabot. To re-review after later commits, dispatch the workflow by hand with the pull request number.

Dependabot checks weekly for Maven updates in `/java`, npm updates at `/`, and GitHub Actions updates at `/`, as configured in `.github/dependabot.yml`. The root npm entry covers the Playwright, esbuild and ESLint dev dependencies.

SonarCloud requires an authorized analysis token named `SONAR_TOKEN` in repository **Actions** secrets for ordinary runs and separately in **Dependabot** secrets for Dependabot PRs (Settings → Secrets and variables → Dependabot → New repository secret). GitHub supplies the appropriate secret store through the same workflow reference; Actions secrets are unavailable to Dependabot-triggered runs. Fork PRs remain excluded. If the token is absent, the SonarCloud workflow emits a notice and a job summary and skips analysis cleanly; this is not a successful analysis or a passing quality gate. The `ci` workflow still runs.

## License

MIT. See [LICENSE](LICENSE).
