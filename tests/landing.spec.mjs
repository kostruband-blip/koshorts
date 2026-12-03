import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const CYRILLIC_RE = /[А-Яа-яЁёІіЇїЄєҐґ]/;
const RU_ONLY_LETTERS_RE = /[ыъэёЫЪЭЁ]/;

test('Mobile Telegram chat messages render top-to-bottom in chronological order without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/?lang=ru');

  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(375);

  const cards = page.locator('.tg-msgs .m');
  await expect(cards).toHaveCount(4);

  const ys = [];
  for (let i = 0; i < 4; i++) {
    const box = await cards.nth(i).boundingBox();
    ys.push(box.y);
  }
  expect(ys[0]).toBeLessThan(ys[1]);
  expect(ys[1]).toBeLessThan(ys[2]);
  expect(ys[2]).toBeLessThan(ys[3]);
});

test('Shorts modal fits within landscape mobile viewport (667x375) without overflowing', async ({ page }) => {
  await page.setViewportSize({ width: 667, height: 375 });
  await page.goto('/?lang=ru');

  await page.locator('.sh[data-short-id="rrxsdUa7pWk"]').click();
  const boxEl = page.locator('.shorts-viewer-box');
  await expect(boxEl).toBeVisible();

  const rect = await boxEl.boundingBox();
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.y + rect.height).toBeLessThanOrEqual(375);

  await page.keyboard.press('Escape');
  await expect(boxEl).toBeHidden();
});

test('Ukrainian route /uk/ renders zero Russian-only letters and passes full WCAG AA axe-core check', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/uk/');

  const bodyText = await page.locator('body').innerText();
  expect(RU_ONLY_LETTERS_RE.test(bodyText)).toBe(false);

  const accessibilityScanResults = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(accessibilityScanResults.violations).toEqual([]);
});

test('English route /en/ renders zero Cyrillic and passes full WCAG AA axe-core check', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/en/');

  const bodyText = await page.locator('body').innerText();
  expect(CYRILLIC_RE.test(bodyText)).toBe(false);

  const accessibilityScanResults = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(accessibilityScanResults.violations).toEqual([]);
});

for (const [lang, label] of [
  ['ru', 'Забрать обработку 10 видео'],
  ['uk', 'Забрати обробку 10 відео'],
  ['en', 'Get 10 videos processed']
]) {
  test(`Header processing CTA fits mobile navigation in ${lang}`, async ({ page }) => {
    await page.goto('/?lang=' + lang);
    await expect(page.locator('header [data-i18n="nav_cta"]')).toHaveText(label);
    for (const width of [320, 375, 639, 640, 768]) {
      await page.setViewportSize({ width, height: 812 });
      const header = page.locator('header.site');
      const button = header.locator('a.btn');
      await expect(button).toBeVisible();
      if (width < 640) {
        await expect(header.locator('.cta-short')).toBeVisible();
        await expect(header.locator('.cta-long')).toBeHidden();
      } else {
        await expect(header.locator('.cta-long')).toBeVisible();
      }
      const box = await button.boundingBox();
      const headerBox = await header.boundingBox();
      const languages = await header.locator('.lang').boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(languages.x + languages.width);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(headerBox.y);
      expect(box.y + box.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });
}
