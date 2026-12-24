import { test, expect } from '@playwright/test';
import { SCENARIOS } from '../../dist/scenarios.js';
import { STORMS } from '../../dist/storm.js';
import { run } from '../../engine/engine.js';

// Detective (#231) in real browsers. test/detective.test.js covers every case and choice; this covers what needs a browser:
// loading, the accessibility tree, the keyboard, layout, touch sizes, large text, themes and motion.
const start = page => page.getByRole('button', { name: /^Detective/ }).click();
const heading = (page, name) => page.getByRole('heading', { name });
const noOverflow = (page, label) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label).toBe(true);
const check = page => page.getByRole('button', { name: 'Test my answer', exact: true });
async function answer(page, diagnosis, safeguard) {
  await page.getByRole('radio', { name: diagnosis }).check();
  await page.getByRole('radio', { name: safeguard }).check();
  await check(page).click();
}
// The lost acknowledgement is the third case.
const LOST_ACK = /^The claim system did the work/;

test.beforeEach(async ({ page, colorScheme }) => {
  await page.goto('/');
  await expect(page.locator('#lab')).toHaveCSS('--ifl-paper', colorScheme === 'dark' ? '#18251f' : '#f6f3eb');
});

test('nothing in the page, its address, title, storage or accessibility tree gives a case away', async ({ page }) => {
  // A slow network: the cases arrive well after the mode opens.
  await page.route('**/detective.js*', async route => { await new Promise(resolve => setTimeout(resolve, 300)); await route.continue(); });
  await start(page);
  const cases = page.getByRole('group', { name: 'Cases', exact: true }).getByRole('button');
  await expect(heading(page, /^Case 1 of /)).toBeVisible();
  expect(await cases.count()).toBeGreaterThanOrEqual(6);
  const secrets = [...SCENARIOS.map(s => STORMS[s.id] ?? s).flatMap(({ id, title, summary, lesson }) => [id, title, summary, lesson]),
    'was lost', 'poison', 'retry limit', 'renamed', 'amountPaid', 'as text', 'held up', 'did not answer', 'Also works'].map(s => s.toLowerCase());
  for (let i = 0; i < await cases.count(); i++) {
    await cases.nth(i).click();
    await expect(heading(page, new RegExp(`^Case ${i + 1} of `))).toBeVisible();
    const seen = [
      await page.evaluate(() => document.documentElement.outerHTML), await page.locator('body').ariaSnapshot(),
      page.url(), await page.title(), JSON.stringify(await page.evaluate(() => ({ ...localStorage, ...sessionStorage }))),
    ].join('\n').toLowerCase();
    expect(secrets.filter(secret => seen.includes(secret)), `case ${i + 1}`).toEqual([]);
    expect(page.url()).toBe('http://127.0.0.1:4193/');
  }
});

test('a wrong choice shows its own run, the right one solves the case, and the next case starts clean', async ({ page }) => {
  await start(page);
  await page.getByRole('button', { name: 'Case 3', exact: true }).click();
  const duplicate = { failures: { duplicate: { event: 'ClaimPaid' } } };
  await answer(page, /^A message arrived late/, /^Payload validation/);
  await expect(heading(page, 'Not this one: payload validation')).toBeFocused();
  await expect(page.locator('.ifl-verdict-head')).toHaveText(run(duplicate, { schemaValidation: true }).verdict.summary);
  await expect(page.locator('.ifl-output .ifl-diff').first()).toHaveText('$240.00');
  await expect(page.getByText('[hidden entry]')).toHaveCount(2);
  await answer(page, LOST_ACK, /^Idempotent consumer/);
  await expect(heading(page, 'Case solved: idempotent consumer')).toBeFocused();
  await expect(heading(page, 'Case solved: idempotent consumer')).toBeInViewport();
  await expect(page.locator('.ifl-verdict-head')).toHaveText('The claim record is correct.');
  await expect(page.getByText('[hidden entry]')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Event trace', exact: true })).toContainText('its ack was lost');
  await expect(page.locator('.ifl-lesson')).toContainText('Also works here: ordered consumer.');
  await page.getByRole('button', { name: 'Next case' }).click();
  await expect(heading(page, /^Case 4 of /)).toBeFocused();
  await expect(page.locator('.ifl-output')).toBeHidden();
  expect(await page.getByRole('radio', { checked: true }).count()).toBe(0);
});

test('an incomplete answer runs nothing', async ({ page }) => {
  await start(page);
  await check(page).click();
  await expect(page.locator('.ifl-output')).toBeHidden();
  await page.getByRole('radio', { name: LOST_ACK }).check();
  await check(page).click();
  await expect(page.locator('.ifl-output')).toBeHidden();
});

test('keyboard only: open the mode, answer, ask for the answer and go on', async ({ page }) => {
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /^Detective/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading(page, /^Case 1 of /)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('region', { name: 'Event trace', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  const radio = n => page.getByRole('radio').nth(n);
  await expect(radio(0)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(radio(0)).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(radio(4)).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await expect(radio(5)).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.locator('.ifl-output').getByRole('heading')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Show me the answer', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading(page, /^The answer: /)).toBeFocused();
  await expect(page.locator('.ifl-output')).not.toContainText(/null|your pick/);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Next case' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading(page, /^Case 2 of /)).toBeFocused();
});

test('a screen reader gets named groups, tables, traces and choices', async ({ page }) => {
  await start(page);
  await expect(page.getByRole('group', { name: '1. What happened?', exact: true }).getByRole('radio')).toHaveCount(4);
  await expect(page.getByRole('group', { name: /^2\. Which one safeguard/ }).getByRole('radio').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Case 1', exact: true })).toHaveAttribute('aria-current', 'step');
  await expect(page.getByRole('columnheader')).toHaveText(['Claim C-1001', 'Expected', 'Observed']);
  await answer(page, LOST_ACK, /^Ordered consumer/);
  await expect(page.locator('.ifl-output').getByRole('columnheader')).toHaveText(['Claim C-1001', 'Expected', 'With ordered consumer']);
  await expect(page.getByRole('region', { name: 'Event trace with ordered consumer', exact: true })).toBeVisible();
  const levels = await page.locator('h1, h2, h3, h4').evaluateAll(all => all.map(el => el.tagName));
  expect(levels).toEqual(['H1', 'H2', 'H3']);
});

test('the mode persists, switches to the other two, and the cases load only when it opens', async ({ page }) => {
  const requests = [];
  page.on('request', request => { if (request.url().endsWith('/detective.js')) requests.push(request.url()); });
  await page.getByRole('button', { name: /^Guided Walk/ }).click();
  await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
  expect(requests).toEqual([]);
  await page.getByRole('button', { name: 'Switch to detective', exact: true }).click();
  await expect(heading(page, /^Case 1 of /)).toBeFocused();
  await expect(page.locator('.ifl-output')).toBeHidden();
  expect(requests).toHaveLength(1);
  await page.reload();
  await expect(heading(page, /^Case 1 of /)).toBeVisible();
  await expect(heading(page, /^Case 1 of /)).not.toBeFocused();
  await page.getByRole('button', { name: 'Switch to free-form', exact: true }).click();
  await expect(page.getByLabel('Downstream times out on', { exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Switch to detective', exact: true }).click();
  await page.getByRole('button', { name: 'Switch to guided', exact: true }).click();
  await expect(page.getByRole('button', { name: /^1a:/ })).toBeFocused();
});

test('when the cases cannot load, the page says so and the other modes still work', async ({ page }) => {
  await page.route('**/detective.js*', route => route.fulfill({ status: 503, body: 'Synthetic unavailable module' }));
  await start(page);
  await expect(page.getByRole('status', { name: 'Replay status' })).toContainText('The cases could not be loaded.');
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status', { name: 'Replay status' })).toContainText('The cases could not be loaded.');
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Switch to guided', exact: true }).click();
  await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
  await expect(page.locator('.ifl-final-state')).toBeVisible();
});

async function reflows(page, label) {
  await start(page);
  await expect(heading(page, /^Case 1 of /)).toBeVisible();
  for (const answered of [false, true]) {
    if (answered) await answer(page, LOST_ACK, /^Ordered consumer/);
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      const where = `${label}, ${answered ? 'answered' : 'open'}, ${width}px`;
      await noOverflow(page, where);
      const spilling = await page.locator('.ifl-trace li > *, .ifl-check, .ifl-record').evaluateAll(all => all
        .filter(el => getComputedStyle(el).display !== 'none' && el.scrollWidth > el.clientWidth + 1).map(el => el.textContent));
      expect(spilling, where).toEqual([]);
      const [evidence, form] = [await page.locator('.ifl-case > div').boundingBox(), await page.locator('.ifl-case > form').boundingBox()];
      if (width === 1440) expect(form.x, where).toBeGreaterThanOrEqual(evidence.x + evidence.width);
      else expect(form.y, where).toBeGreaterThanOrEqual(evidence.y + evidence.height);
    }
  }
}

test('a case reflows at 320/375/768/1440 CSS pixels', ({ page }) => reflows(page, 'default text'));
test('a case reflows with a 200% root font size', async ({ page }) => {
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await reflows(page, '200% text');
});

test.describe('dark theme', () => {
  test.use({ colorScheme: 'dark' });
  test('a case reflows, and its hidden entries, notes and results keep a readable contrast', async ({ page }) => {
    await reflows(page, 'dark');
    const low = await page.evaluate(() => {
      const rgb = color => { const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); c.fillStyle = color; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data]; };
      const light = ([r, g, b]) => { const [x, y, z] = [r, g, b].map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * x + 0.7152 * y + 0.0722 * z; };
      const behind = el => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c[3] === 255) return c; } return [255, 255, 255]; };
      return [...document.querySelectorAll('.ifl-msg, .ifl-note, .ifl-kicker, .ifl-check span, .ifl-lesson, .ifl-summary, .ifl-title, .ifl-output h3, .ifl legend')].filter(el => {
        const [a, b] = [light(rgb(getComputedStyle(el).color)), light(behind(el))];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5;
      }).map(el => el.textContent);
    });
    expect(low).toEqual([]);
  });
});

test('phone touch targets are at least 44px with 8px gaps, before and after an answer', async ({ page }, testInfo) => {
  // A phone context where the project has one; the desktop project checks the same rules at a phone's width.
  if (!testInfo.project.use.isMobile) await page.setViewportSize({ width: 375, height: 667 });
  await start(page);
  await expect(check(page)).toBeVisible();
  for (const answered of [false, true]) {
    if (answered) await answer(page, LOST_ACK, /^Ordered consumer/);
    const targets = await page.locator('.ifl button:enabled, .ifl-check').evaluateAll(all => all.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { name: el.textContent, x, y, width, height };
    }));
    for (const [i, a] of targets.entries()) {
      expect(Math.min(a.width, a.height), a.name).toBeGreaterThanOrEqual(44);
      for (const b of targets.slice(i + 1)) {
        const gap = Math.hypot(Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width), Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height));
        expect(gap, `${a.name} / ${b.name}`).toBeGreaterThanOrEqual(8);
      }
    }
  }
});

for (const reducedMotion of ['reduce', 'no-preference']) {
  test.describe(`motion: ${reducedMotion}`, () => {
    test.use({ reducedMotion });
    test('a run appears whole, with nothing moving', async ({ page }) => {
      await page.clock.install();
      await start(page);
      await answer(page, LOST_ACK, /^Ordered consumer/);
      // The fake clock stands still, so anything on a timer would still be missing.
      const rows = page.getByRole('region', { name: 'Event trace with ordered consumer', exact: true }).locator('li');
      await expect(rows).toHaveCount(await page.getByRole('region', { name: 'Event trace', exact: true }).locator('li').count());
      await expect(page.locator('.ifl-verdict-head')).toBeVisible();
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    });
  });
}
