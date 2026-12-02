import { test, expect } from '@playwright/test';

const config = { ok: true, turnstile_site: '', clips: 2, max_min: 20, ip_limit: 2, queue_active: 0 };

test('Free trial runs through phases and exposes same-origin previews and downloads on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.install();
  let submissions = 0;
  let polls = 0;
  const phases = ['download', 'asr', 'plan', 'render'];
  await page.route('**/webapi/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/webapi/config') return route.fulfill({ json: config });
    if (path === '/webapi/submit') {
      submissions += 1;
      expect(route.request().postDataJSON()).toEqual({
        url: 'https://youtu.be/aqz-KE-bpKQ', turnstile_token: '', website: ''
      });
      return route.fulfill({ json: { ok: true, jid: 'webTEST', position: 1 } });
    }
    expect(path).toBe('/webapi/status/webTEST');
    const phase = phases[polls++];
    return route.fulfill({ json: phase
      ? { ok: true, status: 'running', phase, detail: 'Backend progress', eta: 1 }
      : { ok: true, status: 'done', clips: [
        { i: 1, title: 'First clip', url: '/api/web/file/first.mp4' },
        { i: 2, title: 'Second clip', url: '/api/web/file/second.mp4' }
      ] }
    });
  });
  await page.route('**/api/web/file/**', (route) => route.fulfill({ contentType: 'video/mp4', body: '' }));
  await page.goto('/en/');
  await expect(page.locator('#trial-submit')).toBeEnabled();
  await expect(page.locator('[name="website"]')).toBeHidden();
  await page.locator('#trial-url').fill('https://youtu.be/aqz-KE-bpKQ');
  await page.locator('#trial-submit').click();
  await expect(page.locator('#trial-state')).toContainText('Queued');
  for (const phase of phases) {
    await page.clock.fastForward(5000);
    await expect(page.locator('[aria-current="step"]')).toHaveAttribute('data-phase', phase);
    await expect(page.locator('#trial-detail')).toHaveText('Backend progress');
  }
  await page.clock.fastForward(5000);
  await expect(page.locator('#trial-results video[controls]')).toHaveCount(2);
  await expect(page.locator('#trial-results a[download]')).toHaveCount(2);
  await expect(page.locator('#trial-results video').first()).toHaveAttribute('src', '/api/web/file/first.mp4');
  await expect(page.locator('#trial-results a').first()).toHaveAttribute('href', '/api/web/file/first.mp4');
  await expect(page.locator('#trial-bot a')).toHaveAttribute('href', 'https://t.me/remtex_shorts_ai_bot');
  await page.locator('[data-lang="uk"]').click();
  await expect(page.locator('#trial-results a').first()).toHaveText('Завантажити MP4');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.clock.fastForward(15000);
  expect(polls).toBe(5);
  expect(submissions).toBe(1);
});

test('Free trial shows the backend 400 detail and allows retry', async ({ page }) => {
  await page.route('**/webapi/config', (route) => route.fulfill({ json: config }));
  await page.route('**/webapi/submit', (route) => route.fulfill({ status: 400, json: { detail: 'Only YouTube links are accepted' } }));
  await page.goto('/en/');
  await expect(page.locator('#trial-submit')).toBeEnabled();
  await page.locator('#trial-url').fill('https://example.com/video');
  await page.locator('#trial-submit').click();
  await expect(page.locator('#trial-detail')).toHaveText('Only YouTube links are accepted');
  await page.locator('#trial-retry').click();
  await expect(page.locator('#trial-submit')).toBeEnabled();
  await expect(page.locator('#trial-detail')).toBeEmpty();
});
