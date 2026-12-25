// 7a and 7b (#232): the part of the page that loads when one of them is opened, and the lesson it plays.
import { test, expect } from '@playwright/test';
import { STORMS } from '../../dist/storm.js';

const [storm, spread] = Object.values(STORMS);
const chip = (page, id) => page.getByRole('button', { name: new RegExp(`^${id}:`) });
const status = page => page.getByRole('status', { name: 'Replay status' });
const fits = page => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^Guided Walk/ }).click();
});

test('the storm keeps the service down, and spreading the retries out ends it', async ({ page }) => {
  const requests = [];
  page.on('request', request => { if (request.url().endsWith('/storm.js')) requests.push(request.url()); });
  for (const [id, scenario, head] of [['7a', storm, /Accepted/], ['7b', spread, /Paid/]]) {
    await chip(page, id).click();
    await expect(chip(page, id)).toBeFocused();
    await expect(page.locator('.ifl-summary')).toHaveText(scenario.summary);
    await fits(page);
    await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
    await expect(page.locator('.ifl-final-state')).toBeVisible();
    await expect(page.locator('.ifl-record')).toContainText(head);
    await expect(page.locator('.ifl-trace')).toContainText('The service goes down');
    await expect(page.locator('.ifl-output')).toContainText(scenario.lesson);
    await fits(page);
  }
  expect(requests).toHaveLength(1);
});

test('the recorded runs of 7a and 7b replay', async ({ page }) => {
  await chip(page, '7a').click();
  await page.getByRole('button', { name: /^Executed/ }).click();
  for (const [id, record] of [['7a', '$0.00'], ['7b', '$120.00']]) {
    await chip(page, id).click();
    await page.getByRole('button', { name: 'Replay real run', exact: true }).click();
    await expect(page.locator('.ifl-final-state')).toBeVisible();
    await expect(page.locator('.ifl-record tbody tr').nth(1).locator('td').last()).toHaveText(record);
    await expect(page.locator('.ifl-output')).toContainText('Recorded from a real run');
  }
});

test('when the scenario cannot load, the page says so and the others still work', async ({ page }) => {
  await page.route('**/storm.js*', route => route.fulfill({ status: 503, body: 'Synthetic unavailable module' }));
  await chip(page, '7a').click();
  await expect(status(page)).toContainText('The scenario could not be loaded.');
  await expect(chip(page, '7a')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Run scenario', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(status(page)).toContainText('The scenario could not be loaded.');
  await expect(chip(page, '7a')).toBeFocused();
  await page.getByRole('button', { name: /Previous/ }).click();
  await expect(status(page)).toBeHidden();
  await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
  await expect(page.locator('.ifl-final-state')).toBeVisible();
});

test('once the file is there again, Try again brings the scenario', async ({ page }) => {
  await page.route('**/storm.js*', route => route.fulfill({ status: 503, body: 'Synthetic unavailable module' }));
  await chip(page, '7a').click();
  await expect(status(page)).toContainText('The scenario could not be loaded.');
  await page.unroute('**/storm.js*');
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.locator('.ifl-summary')).toHaveText(storm.summary);
  await expect(status(page)).toBeHidden();
  await expect(chip(page, '7a')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Run scenario', exact: true })).toBeEnabled();
});
