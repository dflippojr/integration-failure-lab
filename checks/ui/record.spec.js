// The claim record on the narrowest phone (#236): whole words in every column, and no sideways scrolling.
import { test, expect } from '@playwright/test';

// Words of the visible record tables that are laid out on more than one line. The heading "With dead-letter queue" may wrap
// after its hyphen, as any text does; the claim's number, C-1001, may not.
const brokenWords = page => page.locator('.ifl-record:visible').evaluateAll(tables => tables.flatMap(table => {
  const broken = [];
  const texts = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    for (const { 0: word, index } of texts.currentNode.data.matchAll(/dead-|\S+/g)) {
      const range = document.createRange();
      range.setStart(texts.currentNode, index);
      range.setEnd(texts.currentNode, index + word.length);
      if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) broken.push(word);
    }
  }
  return broken;
}));
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
  && [...document.querySelectorAll('.ifl-record')].every(table => table.getBoundingClientRect().right <= table.parentElement.getBoundingClientRect().right + 1));
async function whole(page, label) {
  await expect(page.locator('.ifl-record:visible').first()).toBeVisible();
  expect.soft(await brokenWords(page), label).toEqual([]);
  expect.soft(await fits(page), `${label} fits`).toBe(true);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/');
});

test('every guided record keeps its words whole at 320px', async ({ page }) => {
  await page.getByRole('button', { name: /^Guided Walk/ }).click();
  const chips = page.locator('.ifl-chip');
  await expect(chips).toHaveCount(14);
  for (const chip of await chips.all()) {
    await chip.click();
    await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
    await expect(page.locator('.ifl-final-state')).toBeVisible();
    await whole(page, await chip.textContent());
  }
});

test('every Detective record keeps its words whole at 320px, before and after an answer', async ({ page }) => {
  await page.getByRole('button', { name: /^Detective/ }).click();
  const cases = page.getByRole('group', { name: 'Cases', exact: true }).getByRole('button');
  await expect(cases.first()).toBeVisible();
  const count = await cases.count();
  expect(count).toBeGreaterThanOrEqual(6);
  for (let i = 0; i < count; i++) {
    await cases.nth(i).click();
    await expect(page.getByRole('heading', { name: new RegExp(`^Case ${i + 1} of `) })).toBeVisible();
    await whole(page, `case ${i + 1}`);
    await page.getByRole('radio', { name: /^The claim system did the work/ }).check();
    // The answer's table names the chosen safeguard, so every choice is another heading.
    const safeguards = page.locator('.ifl-case fieldset').last().getByRole('radio');
    expect(await safeguards.count()).toBeGreaterThan(1);
    for (let j = 0; j < await safeguards.count(); j++) {
      await safeguards.nth(j).check();
      await page.getByRole('button', { name: 'Test my answer', exact: true }).click();
      await expect(page.locator('.ifl-output .ifl-record')).toBeVisible();
      await whole(page, `case ${i + 1}, choice ${j + 1}`);
    }
  }
});

test('a long value without spaces wraps instead of widening the page', async ({ page }) => {
  await page.getByRole('button', { name: /^Guided Walk/ }).click();
  await page.getByRole('button', { name: 'Run scenario', exact: true }).click();
  await expect(page.locator('.ifl-final-state')).toBeVisible();
  const id = 'evt'.repeat(20);
  await page.locator('.ifl-record tbody td').last().evaluate((cell, text) => { cell.textContent = text; }, id);
  expect(await fits(page)).toBe(true);
  expect(await brokenWords(page)).toEqual([id]);
});
