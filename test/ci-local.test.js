// scripts/ci-local.mjs runs every CI job locally, keeps going after a failure and always stops the UI instance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { STEPS, STOP, runGate } from '../scripts/ci-local.mjs';

const pass = name => ({ name, command: 'node -e "process.exit(0)"' });
const fail = name => ({ name, command: 'node -e "process.exit(3)"' });

async function gate(steps, stop = pass('stop')) {
  const lines = [];
  const code = await runGate(steps, stop, line => lines.push(line));
  const summary = lines.slice(lines.indexOf('\nci:local') + 1).map(l => l.trim());
  return { code, lines, summary };
}

test('the steps are the ci.yml jobs before gate, with one Java fork and one Playwright worker', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const jobs = [...ci.matchAll(/^ {2}(\w+):$/gm)].map(m => m[1]);
  // publish runs after gate, only on main, so ci:local has no step for it.
  assert.deepEqual(STEPS.map(s => s.name).concat('gate', 'publish'), jobs);
  assert.match(STEPS[0].command, /^npm run lint && npm run test:coverage$/);
  assert.match(STEPS[1].command, /mvnw(\.cmd)? -B verify -DforkCount=1$/);
  assert.match(STEPS[2].command, /mvnw(\.cmd)? -B package -DskipTests && cd \.\. && npm run differential$/);
  assert.match(STEPS[3].command, /mvnw(\.cmd)? -B package -DskipTests && cd \.\. && npm run recordings$/);
  assert.match(STEPS[4].command, /^npm run test:ui -- --workers=1$/);
  assert.equal(STOP.command, 'npm run ui:stop');
});

test('a green run exits 0 and stops the UI instance last', async () => {
  const { code, lines, summary } = await gate([pass('a'), pass('b')]);
  assert.equal(code, 0);
  assert.deepEqual(lines.filter(l => l.startsWith('\n== ')).map(l => l.split(':')[0].slice(4)), ['a', 'b', 'stop']);
  assert.deepEqual(summary, ['a: success', 'b: success', 'stop: success']);
});

test('a failing step does not stop the later steps or the UI stop, and the run exits 1', async () => {
  const { code, summary } = await gate([fail('a'), pass('b')]);
  assert.equal(code, 1);
  assert.deepEqual(summary, ['a: failure', 'b: success', 'stop: success']);
});

test('a failing UI stop fails the run', async () => {
  const { code, summary } = await gate([pass('a')], fail('stop'));
  assert.equal(code, 1);
  assert.deepEqual(summary, ['a: success', 'stop: failure']);
});

test('Ctrl+C skips the remaining steps but still stops the UI instance', async () => {
  setTimeout(() => process.emit('SIGINT'), 50);
  const { code, summary } = await gate([{ name: 'a', command: 'node -e "setTimeout(() => {}, 500)"' }, pass('b')]);
  assert.equal(code, 1);
  assert.deepEqual(summary, ['a: success', 'b: skipped', 'stop: success']);
  assert.equal(process.listenerCount('SIGINT'), 0);
});

// Issue #240: the Node package of Debian and Ubuntu loads modules from a system folder, and coverage counted them.
test('test:coverage counts the same project files as Node does by default, and none outside the project', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ifl-coverage-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'home/project');
  const modules = ['root.mjs', 'src/deep/part.mjs', 'test/helper.mjs', 'node_modules/dep/index.mjs', '../near.mjs', '../../system/far.mjs'];
  const files = Object.fromEntries(modules.map(file => [file, 'export const x = 1;\n']));
  files['test/a.test.mjs'] = `import 'node:test';\n${modules.map(file => `import '../${file}';\n`).join('')}`;
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(project, file)), { recursive: true });
    writeFileSync(join(project, file), content);
  }

  // The script from package.json, run by this Node, not as a part of this test run.
  const { 'test:coverage': script } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  const counted = async command => {
    const line = `${command.replace(/^node /, `"${process.execPath}" `)} --test-reporter=lcov`;
    const lcov = await new Promise((resolve, reject) => {
      execFile(line, { cwd: project, env, shell: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    });
    return [...lcov.matchAll(/^SF:(.+)$/gm)].map(m => m[1].replaceAll('\\', '/')).sort();
  };

  // Whether test files count depends on the Node version, so the expected list comes from the same Node.
  const [byDefault, byScript] = await Promise.all([counted('node --test --experimental-test-coverage'), counted(script)]);
  const outside = ['../../system/far.mjs', '../near.mjs'];
  assert.deepEqual(byDefault.filter(file => file.startsWith('../')), outside);
  assert.ok(byDefault.includes('root.mjs') && byDefault.includes('src/deep/part.mjs'));
  assert.deepEqual(byScript, byDefault.filter(file => !outside.includes(file)));
});

test('no test:coverage pattern matches an absolute path or node_modules, which Node would then count', () => {
  // Node matches a pattern against the relative and the absolute path. The run above can miss that: ** skips a
  // temporary folder with a dot folder in its path.
  const { 'test:coverage': script } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
  const patterns = [...script.matchAll(/--test-coverage-include="([^"]+)"/g)].map(m => m[1]);
  const matched = (path, file) => patterns.some(pattern => path.matchesGlob(file, pattern));
  for (const file of ['lab.js', 'ui/lab.js', 'test/differential/combos.mjs']) assert.ok(matched(posix, file), file);
  for (const file of ['/usr/share/nodejs/has-flag/index.cjs', '/work/lab/node_modules/dep/index.js', '../near.js', 'node_modules/dep/index.js']) {
    assert.ok(!matched(posix, file), file);
  }
  for (const file of [String.raw`C:\lab\node_modules\dep\index.js`, String.raw`..\near.js`]) assert.ok(!matched(win32, file), file);
});
