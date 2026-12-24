// A lazily loaded file whose first request failed (#236). Older Chromium (seen in 155, gone in 158) remembers a failed
// import() of an address for as long as the page lives, so every retry must ask at an address that has not failed. The
// Chromium that Playwright pins recovers either way: here the addresses, not the recovery, show a retry that would hang.
import { test, expect } from '@playwright/test';

const PARTS = [
  { file: 'detective.js', failed: 'The cases could not be loaded.', again: 'Try again',
    open: page => page.getByRole('button', { name: /^Detective/ }).click(),
    leave: page => page.getByRole('button', { name: 'Switch to guided', exact: true }).click(),
    reopen: page => page.getByRole('button', { name: 'Switch to detective', exact: true }).click(),
    loaded: page => expect(page.getByRole('heading', { name: /^Case 1 of / })).toBeVisible() },
  { file: 'storm.js', failed: 'The scenario could not be loaded.', again: 'Try again',
    open: async page => {
      await page.getByRole('button', { name: /^Guided Walk/ }).click();
      await page.getByRole('button', { name: /^7a:/ }).click();
    },
    leave: page => page.getByRole('button', { name: /^1a:/ }).click(),
    reopen: page => page.getByRole('button', { name: /^7b:/ }).click(),
    loaded: page => expect(page.getByRole('button', { name: 'Run scenario', exact: true })).toBeVisible() },
  { file: 'executed.js', failed: 'Recorded replay unavailable.', again: 'Retry replay',
    open: async page => {
      await page.getByRole('button', { name: /^Guided Walk/ }).click();
      await page.getByRole('button', { name: /^Executed/ }).click();
      await page.getByRole('button', { name: 'Replay real run', exact: true }).click();
    },
    leave: page => page.getByRole('button', { name: /^2a:/ }).click(),
    reopen: page => page.getByRole('button', { name: 'Replay real run', exact: true }).click(),
    loaded: page => expect(page.locator('.ifl-final-state')).toBeVisible() },
];

for (const { file, failed, again, open, leave, reopen, loaded } of PARTS) {
  for (const failures of [1, 2]) {
    test(`${file}: the button loads it after ${failures} failed request${failures > 1 ? 's' : ''}, once and for good`, async ({ page }) => {
      const scripts = [];
      page.on('request', request => { if (request.resourceType() === 'script') scripts.push(new URL(request.url())); });
      await page.route(url => url.pathname === `/${file}`, route => route.fulfill({ status: 503, body: 'Synthetic outage' }), { times: failures });
      await page.goto('/');
      await open(page);
      const status = page.getByRole('status', { name: 'Replay status' });
      const button = page.getByRole('button', { name: again, exact: true });
      const requests = name => scripts.filter(url => url.pathname === `/${name}`);
      for (let n = 1; n <= failures; n++) {
        await expect(status).toContainText(failed);
        await expect.poll(() => requests(file).length).toBe(n);
        await button.click();
      }
      await loaded(page);
      await expect(status).toBeHidden();
      // Opening it again uses the copy that loaded: no failure remembered from before, and no second copy.
      await leave(page);
      await reopen(page);
      await loaded(page);
      await expect(status).toBeHidden();
      expect(requests(file)).toHaveLength(failures + 1);
      expect(new Set(requests(file).map(String)).size, 'a new address after each failure').toBe(failures + 1);
      // The page's own files, which the late one imports too, exist once. Everything comes from this origin.
      for (const shared of ['lab.js', 'engine.js', 'scenarios.js']) expect(requests(shared), shared).toHaveLength(1);
      expect(new Set(scripts.map(url => url.origin))).toEqual(new Set([new URL(page.url()).origin]));
    });
  }
}
