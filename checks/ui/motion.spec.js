import { test, expect } from '@playwright/test';
import { SCENARIOS } from '../../dist/scenarios.js';
import { run } from '../../engine/engine.js';

// Animated playback (no reduced-motion preference), driven by Playwright's fake clock so mid-run states are exact.
// Every other spec uses reduced motion, which renders the whole trace at once.
test.use({ reducedMotion: 'no-preference' });

const scenario4 = SCENARIOS.find(scenario => scenario.id.startsWith('4-'));
const rows = page => page.locator('.ifl-trace li');

test.beforeEach(async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await page.getByRole('button', { name: /^Guided Walk/ }).click();
  await page.getByRole('button', { name: /^4:/ }).click();
});

test('animated run plays row by row, then shows the verdict and final state', async ({ page }) => {
  const result = run(scenario4);
  await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
  await page.clock.runFor(400);
  const partial = await rows(page).count();
  expect(partial).toBeGreaterThan(0);
  expect(partial).toBeLessThan(result.trace.length);
  await expect(page.locator('.ifl-final-state')).toBeHidden();
  await expect(page.locator('.ifl-verdict-head')).toHaveCount(0);
  await page.clock.runFor(5000);
  await expect(page.locator('.ifl-final-state')).toBeVisible();
  await expect(rows(page)).toHaveCount(result.trace.length);
  await expect(page.locator('.ifl-verdict-head')).toHaveText(result.verdict.summary);
});

test('changing scenario mid-run cancels playback and nothing renders afterwards', async ({ page }) => {
  await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
  await page.clock.runFor(400);
  await expect(rows(page).first()).toBeVisible();
  await page.getByRole('button', { name: /^5a:/ }).click();
  await expect(page.locator('.ifl-output')).toBeHidden();
  await page.clock.runFor(5000);
  await expect(page.locator('.ifl-output')).toBeHidden();
  await expect(rows(page)).toHaveCount(0);
});

test('switching mode mid-run cancels playback and free-form starts clean', async ({ page }) => {
  await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
  await page.clock.runFor(400);
  await page.getByRole('button', { name: 'Switch to free-form', exact: true }).click();
  await page.clock.runFor(5000);
  await expect(page.locator('.ifl-output')).toBeHidden();
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByLabel('Dead-letter queue', { exact: true })).toBeChecked();
});

test('switching source mid-replay cancels the recorded playback', async ({ page }) => {
  await page.getByRole('button', { name: 'Executed: Java / Spring', exact: true }).click();
  await page.getByRole('button', { name: 'Replay real run', exact: true }).click();
  await expect(page.locator('.ifl-output')).toBeVisible();
  await page.clock.runFor(400);
  await page.getByRole('button', { name: 'Simulated in browser', exact: true }).click();
  await expect(page.locator('.ifl-output')).toBeHidden();
  await page.clock.runFor(5000);
  await expect(page.locator('.ifl-output')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Run scenario', exact: true })).toBeEnabled();
});

test('running again mid-playback restarts with a single trace that completes', async ({ page }) => {
  const result = run(scenario4);
  const runButton = page.getByRole('button', { name: 'Run scenario', exact: true });
  await runButton.click();
  await page.clock.runFor(400);
  await runButton.click();
  await page.clock.runFor(5000);
  await expect(page.locator('.ifl-trace')).toHaveCount(1);
  await expect(rows(page)).toHaveCount(result.trace.length);
  await expect(page.locator('.ifl-final-state')).toBeVisible();
});

test('a free-form run cancelled by the mode switch never becomes the previous run', async ({ page }) => {
  await page.getByRole('button', { name: 'Switch to free-form', exact: true }).click();
  const runButton = page.getByRole('button', { name: 'Run', exact: true });
  await page.getByLabel('Ack lost for', { exact: true }).check();
  await runButton.click();
  await page.clock.runFor(400);
  await page.getByRole('button', { name: 'Switch to guided', exact: true }).click();
  await page.getByRole('button', { name: 'Switch to free-form', exact: true }).click();
  // Let the cancelled playback's schedule run out; it must not record itself for the comparison.
  await page.clock.runFor(5000);
  await runButton.click();
  await page.clock.runFor(5000);
  await expect(page.locator('.ifl-final-state')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Compared with your previous run', exact: true })).toHaveCount(0);
});
