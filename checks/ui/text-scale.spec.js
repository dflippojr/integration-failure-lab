import { test, expect } from '@playwright/test';

// Issue #209: lab text must follow the reader's root/default font size. This is the contract's
// "200% root font-size approximation": the same thing a larger default font size in browser settings does.
// Runs on every layout project (desktop-light and the four WebKit iPhone projects).

const setRoot = (page, size) => page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
const px = (page, selector) => page.locator(selector).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
const noOverflow = (page, label) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label).toBe(true);

// Computed sizes at the default 16px root, as measured on main before the rem conversion (issue #209's table).
const DEFAULT_SIZES = {
  '.ifl-kicker': 10,
  '.ifl-check': 14,
  '.ifl-note': 12,
  '.ifl-trace li': 12,
  '.ifl-record td': 13,
};

test.beforeEach(async ({ page, colorScheme }) => {
  await page.goto('/');
  await expect(page.locator('#lab')).toHaveCSS('--ifl-paper', colorScheme === 'dark' ? '#18251f' : '#f6f3eb');
});

test('lab text doubles when the root font size goes to 200% after a Free-form run', async ({ page }) => {
  await page.getByRole('button', { name: /^Free-form Pick/ }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('.ifl-final-state')).toBeVisible();

  const before = {};
  for (const selector of Object.keys(DEFAULT_SIZES)) before[selector] = await px(page, selector);
  // The look at the default root is unchanged by the conversion.
  expect(before).toEqual(DEFAULT_SIZES);
  const heading = await px(page, 'main > h1');

  await setRoot(page, '200%');
  const after = {};
  for (const selector of Object.keys(DEFAULT_SIZES)) after[selector] = await px(page, selector);
  expect(after).toEqual(Object.fromEntries(Object.entries(before).map(([selector, size]) => [selector, size * 2])));
  expect(after['.ifl-check']).toBe(28);
  expect(after['.ifl-kicker']).toBe(20);
  // The test host's own heading follows the root too.
  expect(await px(page, 'main > h1')).toBe(heading * 2);
});

test('the phone select never computes below 16px at 100% or 200% root', async ({ page }) => {
  // The narrow media query applies at 375 on every project (and always on coarse-pointer iPhones).
  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: /^Free-form Pick/ }).click();
  const select = page.locator('.ifl select').first();
  await expect(select).toBeVisible();
  const size = () => select.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(await size()).toBeGreaterThanOrEqual(16);
  await setRoot(page, '200%');
  expect(await size()).toBeGreaterThanOrEqual(32);
});

test('at a 200% root every state reflows at 320/375/768/1440 without horizontal overflow', async ({ page }) => {
  await setRoot(page, '200%');
  const states = [['picker', null], ['guided', null], ['guided', 'Run scenario'], ['free-form', null], ['free-form', 'Run']];
  for (const [mode, runName] of states) {
    if (mode === 'guided' && !runName) await page.getByRole('button', { name: /^Guided Walk/ }).click();
    if (mode === 'free-form' && !runName) await page.getByRole('button', { name: 'Switch to free-form', exact: true }).click();
    if (runName) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: runName, exact: true }).click();
      await expect(page.locator('.ifl-final-state')).toBeVisible();
    }
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe('32px');
      const label = `${mode}${runName ? ' after run' : ''} at ${width}px`;
      await noOverflow(page, label);
      // Overflow the page-wide check cannot see: text spilling out of a trace cell (over its neighbour), or a select
      // wider than the controls pane it sits in.
      await expect.poll(() => page.evaluate(() => {
        const bad = [];
        for (const cell of document.querySelectorAll('.ifl-trace li > *')) {
          if (getComputedStyle(cell).display !== 'none' && cell.scrollWidth > cell.clientWidth + 1) bad.push('trace: ' + cell.textContent);
        }
        for (const select of document.querySelectorAll('.ifl select')) {
          const pane = select.closest('.ifl-body');
          if (!pane || !select.offsetParent) continue;
          const s = select.getBoundingClientRect();
          const p = pane.getBoundingClientRect();
          if (s.right > p.right + 1 || s.left < p.left - 1) bad.push('select: ' + select.getAttribute('aria-label') + ' ' + select.value);
        }
        return bad;
      }), label).toEqual([]);
    }
  }
});

// Independent verifier, PR #212 round 1 (eea26ac): scenario 2a's heading overflowed at a 200% root.
test('guided 2a reflows with a 200% root', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/');
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await page.getByRole('button', { name: /^Guided Walk/ }).click();
  await page.getByRole('button', { name: /^2a:/ }).click();
  await page.getByRole('button', {
    name: 'Run scenario', exact: true,
  }).click();
  await expect(page.locator('.ifl-final-state')).toBeVisible();
  await expect.poll(() => page.evaluate(
    () => document.documentElement.scrollWidth <= innerWidth
  )).toBe(true);
});

// Every guided scenario, not only the first: titles, summaries, tags and results differ per scenario.
for (const width of [320, 375]) {
  test(`at a 200% root every guided scenario reflows at ${width}px before and after a run`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await setRoot(page, '200%');
    await page.getByRole('button', { name: /^Guided Walk/ }).click();
    const chips = page.locator('.ifl-chips button');
    const count = await chips.count();
    expect(count).toBe(12);
    // When the page overflows, names the elements whose content is wider than their own box, so a failure says what to fix.
    const overflowing = () => page.evaluate(() => {
      if (document.documentElement.scrollWidth <= innerWidth) return [];
      return [...document.querySelectorAll('.ifl *, main > h1')]
        .filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
        .map(el => `${el.tagName.toLowerCase()}.${el.className}: ${(el.textContent || '').trim().slice(0, 40)}`)
        .slice(0, 5);
    });
    for (let i = 0; i < count; i++) {
      const chip = chips.nth(i);
      const id = (await chip.textContent()).trim();
      await chip.click();
      await expect(chip).toHaveAttribute('aria-current', 'step');
      await expect.poll(overflowing, `${id} before run at ${width}px`).toEqual([]);
      await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
      await expect(page.locator('.ifl-final-state')).toBeVisible();
      await expect.poll(overflowing, `${id} after run at ${width}px`).toEqual([]);
    }
  });
}
