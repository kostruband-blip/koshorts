import { test, expect } from '@playwright/test';

function proxyPath(route) {
  const url = new URL(route.request().url());
  expect(url.pathname).toMatch(/^\/api\/webproxy\/[^/]+(?:\/[^/]+)*$/);
  expect(url.pathname).toBe('/api/webproxy/c');
  return url.searchParams.get('p');
}

const config = { ok: true, turnstile_site: '', clips: 2, max_min: 20, ip_limit: 2, queue_active: 0 };

test('Free trial runs through phases and exposes same-origin previews and downloads on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.install();
  let submissions = 0;
  let polls = 0;
  const phases = ['download', 'asr', 'plan', 'render'];
  await page.route('**/api/webproxy/c?*', async (route) => {
    const path = proxyPath(route);
    if (path === 'config') return route.fulfill({ json: config });
    if (path === 'submit') {
      submissions += 1;
      expect(route.request().postDataJSON()).toEqual({
        url: 'https://youtu.be/aqz-KE-bpKQ', turnstile_token: '', website: ''
      });
      return route.fulfill({ json: { ok: true, jid: 'webTEST', position: 1 } });
    }
    expect(path).toBe('status/webTEST');
    const phase = phases[polls++];
    return route.fulfill({ json: phase
      ? { ok: true, status: 'running', phase, detail: 'Распознаю речь…', eta: 1 }
      : { ok: true, status: 'done', clips: [
        { i: 1, title: 'First clip', url: 'http://92.5.17.199:8091/api/web/file/webTEST/1?exp=123&sig=a%2Fb%2Bc%3D' },
        { i: 2, title: 'Second clip', url: '/api/web/file/second.mp4' }
      ] }
    });
  });
  await page.route('**/api/webproxy/c?p=file*', (route) => route.fulfill({ contentType: 'video/mp4', body: '' }));
  await page.goto('/en/');
  await expect(page.locator('#trial-submit')).toBeEnabled();
  await expect(page.locator('[name="website"]')).toBeHidden();
  await page.locator('#trial-url').fill('https://youtu.be/aqz-KE-bpKQ');
  await page.locator('#trial-submit').click();
  await expect(page.locator('#trial-state')).toContainText('Queued');
  for (const phase of phases) {
    await page.clock.fastForward(5000);
    await expect(page.locator('[aria-current="step"]')).toHaveAttribute('data-phase', phase);
    await expect(page.locator('#trial-detail')).toHaveText({ download: 'Downloading', asr: 'Transcribing', plan: 'Finding moments', render: 'Rendering' }[phase]);
  }
  await page.clock.fastForward(5000);
  await expect(page.locator('#trial-results video[controls]')).toHaveCount(2);
  await expect(page.locator('#trial-results a[download]')).toHaveCount(2);
  await expect(page.locator('#trial-results video').first()).toHaveAttribute('src', '/api/webproxy/c?p=file%2FwebTEST%2F1&exp=123&sig=a%2Fb%2Bc%3D');
  await expect(page.locator('#trial-results a').first()).toHaveAttribute('href', '/api/webproxy/c?p=file%2FwebTEST%2F1&exp=123&sig=a%2Fb%2Bc%3D');
  await expect(page.locator('#trial-bot a')).toHaveAttribute('href', 'https://t.me/remtex_shorts_ai_bot');
  await page.locator('[data-lang="uk"]').click();
  await expect(page.locator('#trial-results a').first()).toHaveText('Завантажити MP4');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.clock.fastForward(15000);
  expect(polls).toBe(5);
  expect(submissions).toBe(1);
});

for (const status of [400, 429]) {
test(`Free trial shows the backend ${status} detail and allows retry`, async ({ page }) => {
  await page.route('**/api/webproxy/c?p=config', (route) => route.fulfill({ json: config }));
  await page.route('**/api/webproxy/c?p=submit', (route) => route.fulfill({ status, json: { detail: `Backend detail ${status}` } }));
  await page.goto('/en/');
  await expect(page.locator('#trial-submit')).toBeEnabled();
  await page.locator('#trial-url').fill('https://example.com/video');
  await page.locator('#trial-submit').click();
  await expect(page.locator('#trial-detail')).toHaveText(`Backend detail ${status}`);
  await page.locator('#trial-retry').click();
  await expect(page.locator('#trial-submit')).toBeEnabled();
  await expect(page.locator('#trial-detail')).toBeEmpty();
});
}

test('Free trial recovers from 30 seconds of blocked status requests and completes the same job', async ({ page }) => {
  await page.clock.install();
  let blocked = false;
  let finish = false;
  let submissions = 0;
  let failures = 0;
  await page.route('**/api/webproxy/c?*', async (route) => {
    const path = proxyPath(route);
    if (path === 'config') return route.fulfill({ json: config });
    if (path === 'submit') {
      submissions += 1;
      return route.fulfill({ json: { ok: true, jid: 'webOFFLINE', position: 1 } });
    }
    expect(path).toBe('status/webOFFLINE');
    if (blocked) { failures += 1; return route.abort('internetdisconnected'); }
    return route.fulfill({ json: finish ? { ok: true, status: 'done', clips: [
      { i: 1, title: 'First', url: '/api/web/file/first.mp4' },
      { i: 2, title: 'Second', url: '/api/web/file/second.mp4' }
    ] } : { ok: true, status: 'running', phase: 'render', detail: 'Rendering' } });
  });
  await page.route('**/api/webproxy/c?p=file*', (route) => route.fulfill({ contentType: 'video/mp4', body: '' }));
  await page.goto('/en/');
  await expect(page.locator('#trial-submit')).toBeEnabled();
  await page.locator('#trial-url').fill('https://youtu.be/aqz-KE-bpKQ');
  await page.locator('#trial-submit').click();
  await expect(page.locator('#trial-state')).toContainText('Queued');
  await page.clock.fastForward(5000);
  await expect(page.locator('#trial-detail')).toHaveText('Rendering');
  blocked = true;
  for (let i = 0; i < 4; i++) {
    await page.clock.fastForward(i === 0 ? 5000 : 7000);
    await expect.poll(() => failures).toBe(i + 1);
    await expect(page.locator('#trial-detail')).toHaveText('Reconnecting…');
    await expect(page.locator('#trial-retry')).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('koshorts-web-job'))).toBe('webOFFLINE');
  }
  await page.clock.fastForward(4000); // 30 seconds since status blocking began.
  blocked = false;
  await page.clock.fastForward(3000);
  await expect(page.locator('#trial-detail')).toHaveText('Rendering');
  finish = true;
  await page.clock.fastForward(5000);
  await expect(page.locator('#trial-results a[download]')).toHaveCount(2);
  expect(submissions).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('koshorts-web-job'))).toBeNull();
});

test('Free trial reloads mid-render and automatically polls the saved job to done', async ({ page }) => {
  await page.clock.install();
  let finish = false;
  let submissions = 0;
  let polls = 0;
  await page.route('**/api/webproxy/c?*', (route) => {
    const path = proxyPath(route);
    if (path === 'config') return route.fulfill({ json: config });
    if (path === 'submit') {
      submissions += 1;
      return route.fulfill({ json: { ok: true, jid: 'webRELOAD', position: 1 } });
    }
    expect(path).toBe('status/webRELOAD');
    polls += 1;
    return route.fulfill({ json: finish ? { ok: true, status: 'done', clips: [
      { i: 1, title: 'First', url: '/api/web/file/first.mp4' },
      { i: 2, title: 'Second', url: '/api/web/file/second.mp4' }
    ] } : { ok: true, status: 'running', phase: 'render', detail: 'Rendering' } });
  });
  await page.route('**/api/webproxy/c?p=file*', (route) => route.fulfill({ contentType: 'video/mp4', body: '' }));
  await page.goto('/en/');
  await expect(page.locator('#trial-submit')).toBeEnabled();
  await page.locator('#trial-url').fill('https://youtu.be/aqz-KE-bpKQ');
  await page.locator('#trial-submit').click();
  await expect(page.locator('#trial-state')).toContainText('Queued');
  await page.clock.fastForward(5000);
  await expect(page.locator('[aria-current="step"]')).toHaveAttribute('data-phase', 'render');
  expect(polls).toBe(1);
  await page.reload();
  await expect(page.locator('#trial-detail')).toHaveText('Rendering');
  expect(polls).toBe(2);
  finish = true;
  await page.clock.fastForward(5000);
  await expect(page.locator('#trial-results a[download]')).toHaveCount(2);
  expect(submissions).toBe(1);
});

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`Active phase pulses only when reduced motion is ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.addInitScript(() => localStorage.setItem('koshorts-web-job', 'webPHASES'));
    await page.route('**/api/webproxy/c?*', (route) => {
      expect(proxyPath(route)).toBe('status/webPHASES');
      return route.fulfill({ json: { ok: true, status: 'running', phase: 'asr' } });
    });
    await page.goto('/en/');
    const active = page.locator('.trial-steps [aria-current="step"]');
    const completed = page.locator('.trial-steps .is-complete');
    await expect(active).toHaveText('Transcribing');
    await expect(completed).toHaveText('Downloaded');
    await expect(active).toHaveCSS('animation-name', reducedMotion === 'reduce' ? 'none' : 'trialPhasePulse');
    if (reducedMotion !== 'reduce') {
      await expect(active).toHaveCSS('animation-duration', '1.6s');
      await expect(active).toHaveCSS('animation-iteration-count', 'infinite');
    } else {
      await expect(active).toHaveCSS('border-top-color', 'rgb(99, 102, 241)');
    }
    await expect(completed).toHaveCSS('animation-name', 'none');
    await expect(completed).toHaveCSS('color', 'rgb(52, 211, 153)');
    await expect(page.locator('[data-phase="plan"]')).toHaveText('Finding moments');
    await expect(page.locator('[data-phase="plan"]')).toHaveCSS('animation-name', 'none');
  });
}

test('Clip description expands and copies via fallback when iframe Clipboard API is denied', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    localStorage.setItem('koshorts-web-job', 'webMETA');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('NotAllowedError')) } });
    window.copiedClipText = [];
    document.execCommand = (command) => {
      if (command !== 'copy') return false;
      window.copiedClipText.push(document.querySelector('.clip-copy-fallback').value);
      return true;
    };
  });
  await page.route('**/api/webproxy/c?*', (route) => {
    expect(proxyPath(route)).toBe('status/webMETA');
    return route.fulfill({ json: { ok: true, status: 'done', clips: [
      { title: 'New clip', url: '/api/web/file/webMETA/1', desc: 'Description\nSecond line', tags: ['#shorts', 'YouTube'] },
      { title: 'Legacy clip', url: '/api/web/file/webMETA/2' }
    ] } });
  });
  await page.route('**/api/webproxy/c?p=file*', (route) => route.fulfill({ contentType: 'video/mp4', body: '' }));
  await page.goto('/en/');
  await expect(page.locator('.clip-desc')).toHaveCount(1);
  await page.locator('.clip-desc summary').click();
  await expect(page.locator('.clip-desc p')).toHaveText('Description\nSecond line');
  await expect(page.locator('.clip-tag')).toHaveText(['#shorts', '#YouTube']);
  const description = page.locator('button[data-trial-copy-label="copyDesc"]');
  await description.click();
  await expect(description).toHaveText('Copied ✓');
  await page.clock.fastForward(2000);
  await expect(description).toHaveText('Copy description');
  const tags = page.locator('button[data-trial-copy-label="copyTags"]');
  await tags.click();
  await expect(tags).toHaveText('Copied ✓');
  expect(await page.evaluate(() => window.copiedClipText)).toEqual(['Description\nSecond line', '#shorts YouTube']);
  await expect(page.locator('.clip-copy-fallback')).toHaveCount(0);
  await page.locator('[data-lang="uk"]').click();
  await expect(page.locator('.clip-desc summary')).toHaveText('Опис та теги');
  await expect(tags).toHaveText('Скопійовано ✓');
  await page.clock.fastForward(2000);
  await expect(tags).toHaveText('Скопіювати теги');
  await expect(page.locator('#trial-results video[controls]')).toHaveCount(2);
  await expect(page.locator('#trial-results a[download]')).toHaveCount(2);
});

test('V52 timeline remains readable on mobile and translates without losing timings', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  await page.addInitScript(() => localStorage.setItem('koshorts-web-job', 'webTIMELINE'));
  await page.route('**/api/webproxy/c?*', (route) => {
    expect(proxyPath(route)).toBe('status/webTIMELINE');
    return route.fulfill({ json: { ok: true, status: 'running', phase: 'render', detail: 'Rendering clip 2/2',
      phase_secs: { download: 16, asr: 15, plan: 40 }, clip_secs: { 1: 149 }, phase_now: 189, elapsed: 260 } });
  });
  await page.goto('/en/');
  await expect(page.locator('[data-phase="download"]')).toHaveText('Downloaded · 16 s');
  await expect(page.locator('[data-phase="render"] .trial-timing')).toHaveText('… 5 min 38 s');
  await expect(page.locator('.trial-clip-timing')).toHaveText([
    'Clip 1 rendered in 2 min 29 s', 'Clip 2 rendering for 3 min 9 s… usually ~2–3 min'
  ]);
  for (const lang of ['ru', 'uk', 'en']) {
    await page.locator(`[data-lang="${lang}"]`).click();
    await expect(page.locator('.trial-clip-timing')).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    for (const chip of await page.locator('[data-phase]').all()) {
      const box = await chip.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
  }
});
