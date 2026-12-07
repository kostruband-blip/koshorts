import './webproxy.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import axe from 'axe-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const i18nCode = fs.readFileSync(path.join(ROOT, 'assets/i18n.js'), 'utf8');
const legalI18nCode = fs.readFileSync(path.join(ROOT, 'assets/legal-i18n.js'), 'utf8');
const appCode = fs.readFileSync(path.join(ROOT, 'assets/app.js'), 'utf8');

const METRIKA_BLOCK = "<!-- Yandex.Metrika counter -->\n<script type=\"text/javascript\">\n   (function(m,e,t,r,i,k,a){m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};\n   m[i].l=1*new Date();k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)})\n   (window, document, \"script\", \"https://mc.yandex.ru/metrika/tag.js\", \"ym\");\n   ym(114825386, \"init\", { clickmap:true, trackLinks:true, accurateTrackBounce:true, webvisor:true });\n</script>\n<noscript><div><img src=\"https://mc.yandex.ru/watch/114825386\" style=\"position:absolute; left:-9999px;\" alt=\"\" /></div></noscript>\n<!-- /Yandex.Metrika counter -->";

const CYRILLIC_RE = /[А-Яа-яЁёІіЇїЄєҐґ]/;
const RU_ONLY_LETTERS_RE = /[ыъэёЫЪЭЁ]/;

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.readUInt32BE(0), 0x89504e47, `${path.basename(filePath)} must be a valid PNG`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

const openDoms = [];
test.afterEach(() => {
  while (openDoms.length > 0) {
    openDoms.pop().window.close();
  }
});

function bootPage(relFile, { url = 'https://koshorts.vercel.app/', languages = ['ru-RU', 'ru'] } = {}) {
  const html = fs.readFileSync(path.join(ROOT, relFile), 'utf8');
  const dom = new JSDOM(html, {
    url,
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  openDoms.push(dom);

  const { window } = dom;
  Object.defineProperty(window.navigator, 'languages', {
    value: languages,
    configurable: true
  });
  Object.defineProperty(window.navigator, 'language', {
    value: languages[0] || 'ru-RU',
    configurable: true
  });

  window.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {}
  });

  if (window.HTMLCanvasElement) {
    window.HTMLCanvasElement.prototype.getContext = () => null;
  }

  // Polyfill HTMLDialogElement methods for JSDOM
  if (window.HTMLElement) {
    const dialog = window.document.getElementById('shorts-viewer');
    if (dialog) {
      dialog.open = false;
      dialog.showModal = function () {
        if (this.open) {
          throw new window.DOMException('Dialog already open', 'InvalidStateError');
        }
        this.open = true;
        this.setAttribute('open', '');
      };
      dialog.close = function () {
        this.open = false;
        this.removeAttribute('open');
        this.dispatchEvent(new window.Event('close'));
      };
    }
  }

  const isLegal = Boolean(window.document.body.getAttribute('data-legal-page'));
  window.eval(isLegal ? legalI18nCode : i18nCode);
  window.eval(appCode);
  return dom;
}

test('Static assets, OG images (og.png, og-uk.png, og-en.png at 1200x630), vercel.json, robots.txt, and sitemap.xml are valid', () => {
  assert.deepEqual(readPngDimensions(path.join(ROOT, 'og.png')), { width: 1200, height: 630 });
  assert.deepEqual(readPngDimensions(path.join(ROOT, 'og-uk.png')), { width: 1200, height: 630 });
  assert.deepEqual(readPngDimensions(path.join(ROOT, 'og-en.png')), { width: 1200, height: 630 });
  assert.deepEqual(readPngDimensions(path.join(ROOT, 'apple-touch-icon.png')), { width: 180, height: 180 });

  assert.ok(fs.existsSync(path.join(ROOT, 'favicon.svg')));
  assert.ok(fs.existsSync(path.join(ROOT, 'robots.txt')));
  const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
  assert.ok(sitemap.includes('https://koshorts.vercel.app/uk/'));
  assert.ok(sitemap.includes('hreflang="uk"'));

  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const cspHeader = vercel.headers[0].headers.find((h) => h.key === 'Content-Security-Policy');
  assert.ok(cspHeader, 'Content-Security-Policy header must be configured in vercel.json');
  assert.ok(cspHeader.value.includes("script-src 'self'"), 'CSP script-src should not allow unsafe-inline');
});

test('All HTML files allow only the exact Metrika inline block and reject other inline code and forbidden claims', () => {
  const htmlFiles = ['index.html', 'uk/index.html', 'en/index.html', 'privacy/index.html', 'terms/index.html'];
  const forbiddenList = [
    'ЗАМЕНИТЬ',
    'добавить og.png',
    '@remont_texnika',
    '22:37',
    '217K',
    'фиксируется',
    'закрепляется',
    'фіксується',
    'закріплюється',
    'Price locked'
  ];

  for (const rel of htmlFiles) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(source.split(METRIKA_BLOCK).length - 1, 1, `${rel} must contain the exact counter once`);
    assert.ok(source.indexOf(METRIKA_BLOCK) < source.indexOf('</head>'), `${rel} counter must be in head`);
    const raw = source.replace(METRIKA_BLOCK, '');
    assert.ok(!raw.includes('@tailwindcss/browser'), `${rel} must not load @tailwindcss/browser`);
    assert.ok(!raw.includes('<style'), `${rel} must not contain inline <style>`);
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(raw), `${rel} must not contain inline <script>`);
    assert.ok(!/\sstyle="/i.test(raw), `${rel} must not contain inline style="" attributes`);
    assert.ok(!/\son[a-z]+="/i.test(raw), `${rel} must not contain inline event handlers`);
    assert.ok(!raw.includes('data-i18n-html'), `${rel} must not use innerHTML i18n sink`);

    for (const forbidden of forbiddenList) {
      assert.ok(!raw.includes(forbidden), `${rel} must not contain outdated/forbidden text: ${forbidden}`);
    }
  }

  for (const jsRel of ['assets/i18n.js', 'assets/legal-i18n.js', 'assets/app.js']) {
    const rawJs = fs.readFileSync(path.join(ROOT, jsRel), 'utf8');
    for (const forbidden of forbiddenList) {
      assert.ok(!rawJs.includes(forbidden), `${jsRel} must not contain forbidden text: ${forbidden}`);
    }
  }
});

test('Metrika CSP allows the exact bootstrap and pixel style without allowing arbitrary inline code', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const csp = config.headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value;
  const directives = Object.fromEntries(csp.split(';').filter((s) => s.trim()).map((s) => {
    const [name, ...values] = s.trim().split(/\s+/);
    return [name, values];
  }));
  const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  const bootstrap = METRIKA_BLOCK.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
  const pixelStyle = METRIKA_BLOCK.match(/style="([^"]*)"/)[1];
  assert.ok(directives['script-src'].includes(hash(bootstrap)));
  assert.ok(directives['style-src-attr'].includes(hash(pixelStyle)));
  assert.ok(directives['style-src-attr'].includes("'unsafe-hashes'"));
  assert.ok(!csp.includes("'unsafe-inline'"));
  assert.ok(!csp.includes("'unsafe-eval'"));
  for (const directive of ['script-src', 'img-src', 'connect-src']) {
    assert.ok(directives[directive].includes('https://mc.yandex.ru'), `${directive} must allow Metrika`);
  }
});

test('Real YouTube Studio analytics and Early Adopter 12-of-50 copy are present in RU and UA', () => {
  const ruHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(ruHtml.includes('230K'));
  assert.ok(ruHtml.includes('00:31'));
  assert.ok(ruHtml.includes('00:30'));
  assert.ok(ruHtml.includes('5.6K'));
  assert.ok(ruHtml.includes('00:48'));
  assert.ok(ruHtml.includes('11.6K'));
  assert.ok(ruHtml.includes('8:22'));
  assert.ok(ruHtml.includes('274K'));
  assert.ok(ruHtml.includes('247 678'));
  assert.ok(ruHtml.includes('@rem-tex'));
  assert.ok(ruHtml.includes('12 из 50'));

  const ukHtml = fs.readFileSync(path.join(ROOT, 'uk/index.html'), 'utf8');
  assert.ok(ukHtml.includes('247 678'));
  assert.ok(ukHtml.includes('@rem-tex'));
  assert.ok(ukHtml.includes('12 із 50'));
});

test('RU, UK, and EN i18n dictionaries have 1:1:1 key parity, EN has zero Cyrillic, and UK has zero Russian-only letters', () => {
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(i18nCode, sandbox);
  vm.runInNewContext(legalI18nCode, sandbox);

  const ruKeys = Object.keys(sandbox.KOSHORTS_I18N.ru).sort();
  const ukKeys = Object.keys(sandbox.KOSHORTS_I18N.uk).sort();
  const enKeys = Object.keys(sandbox.KOSHORTS_I18N.en).sort();
  assert.deepEqual(ruKeys, ukKeys, 'RU and UK landing dictionaries must have identical keys');
  assert.deepEqual(ruKeys, enKeys, 'RU and EN landing dictionaries must have identical keys');

  for (const page of ['privacy', 'terms']) {
    const lRu = Object.keys(sandbox.KOSHORTS_LEGAL_I18N[page].ru).sort();
    const lUk = Object.keys(sandbox.KOSHORTS_LEGAL_I18N[page].uk).sort();
    const lEn = Object.keys(sandbox.KOSHORTS_LEGAL_I18N[page].en).sort();
    assert.deepEqual(lRu, lUk, `Legal ${page} RU and UK dictionaries must have identical keys`);
    assert.deepEqual(lRu, lEn, `Legal ${page} RU and EN dictionaries must have identical keys`);
  }

  for (const [k, val] of Object.entries(sandbox.KOSHORTS_I18N.en)) {
    assert.ok(!CYRILLIC_RE.test(val), `KOSHORTS_I18N.en.${k} contains Cyrillic: ${val}`);
  }
  for (const [k, val] of Object.entries(sandbox.KOSHORTS_I18N.uk)) {
    assert.ok(!RU_ONLY_LETTERS_RE.test(val), `KOSHORTS_I18N.uk.${k} contains Russian-only letters: ${val}`);
  }
  for (const page of ['privacy', 'terms']) {
    for (const [k, val] of Object.entries(sandbox.KOSHORTS_LEGAL_I18N[page].uk)) {
      assert.ok(!RU_ONLY_LETTERS_RE.test(val), `KOSHORTS_LEGAL_I18N.${page}.uk.${k} contains Russian-only letters: ${val}`);
    }
  }

  // Verify static en/index.html
  const enDom = new JSDOM(fs.readFileSync(path.join(ROOT, 'en/index.html'), 'utf8'));
  openDoms.push(enDom);
  const enDoc = enDom.window.document;
  assert.equal(enDoc.documentElement.lang, 'en');
  assert.ok(!CYRILLIC_RE.test(enDoc.title), 'en/index.html <title> must not contain Cyrillic');
  assert.ok(!CYRILLIC_RE.test(enDoc.body.textContent), 'en/index.html body text must not contain any Cyrillic');
  enDoc.querySelectorAll('[aria-label]').forEach((el) => {
    assert.ok(!CYRILLIC_RE.test(el.getAttribute('aria-label')));
  });

  // Verify static uk/index.html
  const ukDom = new JSDOM(fs.readFileSync(path.join(ROOT, 'uk/index.html'), 'utf8'));
  openDoms.push(ukDom);
  const ukDoc = ukDom.window.document;
  assert.equal(ukDoc.documentElement.lang, 'uk');
  assert.equal(ukDoc.querySelector('link[rel="canonical"]').getAttribute('href'), 'https://koshorts.vercel.app/uk/');
  assert.equal(ukDoc.querySelector('meta[property="og:image"]').getAttribute('content'), 'https://koshorts.vercel.app/og-uk.png');
  assert.equal(ukDoc.querySelector('meta[property="og:locale"]').getAttribute('content'), 'uk_UA');
  assert.ok(!RU_ONLY_LETTERS_RE.test(ukDoc.title), 'uk/index.html <title> must not contain Russian-only letters');
  assert.ok(!RU_ONLY_LETTERS_RE.test(ukDoc.body.textContent), 'uk/index.html body text must not contain Russian-only letters');
  ukDoc.querySelectorAll('[aria-label]').forEach((el) => {
    assert.ok(!RU_ONLY_LETTERS_RE.test(el.getAttribute('aria-label')));
  });
  ukDoc.querySelectorAll('[placeholder]').forEach((el) => {
    assert.ok(!RU_ONLY_LETTERS_RE.test(el.getAttribute('placeholder')));
  });
});

test('Switching language on / across RU -> UA -> EN updates DOM, URL, canonical, OG tags, and localStorage cleanly', () => {
  const dom = bootPage('index.html', {
    url: 'https://koshorts.vercel.app/',
    languages: ['ru-RU']
  });
  const { document, localStorage, location } = dom.window;

  assert.equal(document.documentElement.lang, 'ru');

  // Switch to Ukrainian (UA)
  document.querySelector('.lang button[data-lang="uk"]').click();
  assert.equal(document.documentElement.lang, 'uk');
  assert.equal(localStorage.getItem('koshorts-lang'), 'uk');
  assert.equal(location.pathname, '/uk/');
  assert.equal(document.querySelector('link[rel="canonical"]').getAttribute('href'), 'https://koshorts.vercel.app/uk/');
  assert.equal(document.querySelector('meta[property="og:image"]').getAttribute('content'), 'https://koshorts.vercel.app/og-uk.png');
  assert.equal(document.querySelector('meta[property="og:locale"]').getAttribute('content'), 'uk_UA');
  assert.ok(!RU_ONLY_LETTERS_RE.test(document.body.textContent), 'Body text after switching to UA must have zero Russian-only letters');

  // Switch to English (EN)
  document.querySelector('.lang button[data-lang="en"]').click();
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(localStorage.getItem('koshorts-lang'), 'en');
  assert.equal(location.pathname, '/en/');
  assert.equal(document.querySelector('link[rel="canonical"]').getAttribute('href'), 'https://koshorts.vercel.app/en/');
  assert.ok(!CYRILLIC_RE.test(document.body.textContent), 'Body text after switching to EN must have zero Cyrillic');
});

test('First-visit browser language auto-detection selects UK for Ukrainian, EN for English, RU for Russian, and normalizes ?lang=ua', () => {
  const uaDom = bootPage('index.html', {
    url: 'https://koshorts.vercel.app/',
    languages: ['uk-UA', 'en-US']
  });
  assert.equal(uaDom.window.document.documentElement.lang, 'uk');

  const enDom = bootPage('index.html', {
    url: 'https://koshorts.vercel.app/',
    languages: ['en-US', 'en']
  });
  assert.equal(enDom.window.document.documentElement.lang, 'en');

  const ruDom = bootPage('index.html', {
    url: 'https://koshorts.vercel.app/',
    languages: ['ru-RU', 'ru']
  });
  assert.equal(ruDom.window.document.documentElement.lang, 'ru');

  const uaQueryDom = bootPage('index.html', {
    url: 'https://koshorts.vercel.app/?lang=ua',
    languages: ['en-US']
  });
  assert.equal(uaQueryDom.window.document.documentElement.lang, 'uk');
});

test('Telegram chat messages are in chronological order and Hero LCP elements are immediately visible', () => {
  const dom = bootPage('index.html');
  const { document } = dom.window;

  const times = Array.from(document.querySelectorAll('.tg-msgs .m .t')).map((el) => el.textContent.trim().slice(0, 5));
  assert.deepEqual(times, ['22:38', '22:39', '22:41', '22:43']);

  for (const sel of ['.promo-pill', '.hero h1', '.hero .sub', '.try-box', '.stage-wrap']) {
    const el = document.querySelector(sel);
    assert.ok(el, `${sel} must exist`);
    assert.ok(!el.classList.contains('reveal'), `${sel} must not have .reveal opacity-0 delay`);
  }

  document.querySelectorAll('.hero img').forEach((img) => {
    assert.notEqual(img.getAttribute('loading'), 'lazy', 'Above-the-fold Hero images should not use loading="lazy"');
  });
});

test('Interactive video player, Shorts modal viewer, backdrop drag guard, and thumbnail fallback work cleanly', () => {
  const dom = bootPage('index.html');
  const { window } = dom;
  const { document } = window;

  const thumb = document.querySelector('img[data-yt-id="rrxsdUa7pWk"]');
  assert.ok(thumb.src.endsWith('/oar2.jpg'));
  thumb.dispatchEvent(new window.Event('error'));
  assert.ok(thumb.src.endsWith('/maxresdefault.jpg'));
  thumb.dispatchEvent(new window.Event('error'));
  assert.ok(thumb.src.endsWith('/hqdefault.jpg'));

  const playBtn = document.querySelector('#player button');
  playBtn.click();
  assert.ok(document.querySelector('#player iframe').src.includes('youtube-nocookie.com/embed/0TZPOmktw2U'));

  const shortLink = document.querySelector('.sh[data-short-id="bJmMqcmxC14"]');
  shortLink.click();

  const viewer = document.getElementById('shorts-viewer');
  assert.equal(viewer.open, true);
  assert.equal(document.querySelector('#player iframe'), null, 'Source iframe must be stopped when opening a Short');
  assert.ok(document.querySelector('#shorts-player iframe').src.includes('youtube-nocookie.com/embed/bJmMqcmxC14'));
  assert.ok(document.body.classList.contains('video-open'));

  const innerBox = document.querySelector('.shorts-viewer-box');
  innerBox.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
  viewer.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(viewer.open, true, 'Modal must stay open when pointerdown started inside .shorts-viewer-box');

  viewer.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
  viewer.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(viewer.open, false);
  assert.equal(document.querySelector('#shorts-player iframe'), null);
  assert.ok(!document.body.classList.contains('video-open'));
});

test('Interactive 4-style subtitle switcher and Hero YouTube link launcher work across RU, UA, and EN', () => {
  const dom = bootPage('index.html', {
    url: 'https://koshorts.vercel.app/',
    languages: ['ru-RU']
  });
  const { window } = dom;
  const { document } = window;

  let openedUrl = null;
  window.open = (url) => {
    openedUrl = url;
  };

  const phoneMock = document.getElementById('phone-mock');
  const pill = document.getElementById('phone-style-pill');
  const podcastTab = document.querySelector('.style-tab[data-style-id="podcast"]');
  podcastTab.click();

  assert.equal(phoneMock.getAttribute('data-active-style'), 'podcast');
  assert.equal(podcastTab.getAttribute('aria-pressed'), 'true');
  assert.ok(pill.textContent.includes('Строгий'));

  // Switch language to UA while Podcast style is active
  document.querySelector('.lang button[data-lang="uk"]').click();
  assert.ok(pill.textContent.includes('Стриманий'));

  // Switch language to EN while Podcast style is active
  document.querySelector('.lang button[data-lang="en"]').click();
  assert.ok(pill.textContent.includes('Strict'));

  const tryInput = document.getElementById('try-input');
  const tryForm = document.getElementById('try-form');
  const tryToast = document.getElementById('try-toast');
  assert.equal(tryToast.hidden, true);

  tryInput.value = 'https://youtu.be/0TZPOmktw2U';
  tryForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));

  assert.equal(tryToast.hidden, false);
  assert.equal(openedUrl, 'https://t.me/remtex_shorts_ai_bot?start=free');
});

test('Legal pages (/privacy/ and /terms/) contain support contacts and switch cleanly across RU, UA, and EN', () => {
  for (const rel of ['privacy/index.html', 'terms/index.html']) {
    const dom = bootPage(rel, {
      url: `https://koshorts.vercel.app/${rel.replace('index.html', '')}`,
      languages: ['ru-RU']
    });
    const { document } = dom.window;

    assert.ok(document.body.textContent.includes('@remtex_shorts_ai_bot'));
    assert.ok(document.body.textContent.includes('kostruband@gmail.com'));

    document.querySelector('.lang button[data-lang="uk"]').click();
    assert.equal(document.documentElement.lang, 'uk');
    assert.equal(document.querySelector('.legal-back').getAttribute('href'), '/uk/');
    assert.ok(!RU_ONLY_LETTERS_RE.test(document.body.textContent), `${rel} in UA mode must contain zero Russian-only letters`);

    document.querySelector('.lang button[data-lang="en"]').click();
    assert.equal(document.documentElement.lang, 'en');
    assert.equal(document.querySelector('.legal-back').getAttribute('href'), '/en/');
    assert.ok(!CYRILLIC_RE.test(document.body.textContent), `${rel} in EN mode must contain zero Cyrillic`);
  }
});

test('Accessibility audit (axe-core) passes with zero violations across all 5 HTML pages', async () => {
  for (const rel of ['index.html', 'uk/index.html', 'en/index.html', 'privacy/index.html', 'terms/index.html']) {
    const dom = bootPage(rel);
    dom.window.eval(axe.source);
    const results = await dom.window.axe.run(dom.window.document, {
      rules: {
        // Color contrast requires a real layout canvas (covered in Playwright tests/landing.spec.mjs)
        'color-contrast': { enabled: false }
      }
    });
    assert.equal(
      results.violations.length,
      0,
      `${rel} had axe violations: ${JSON.stringify(results.violations.map((v) => ({ id: v.id, help: v.help })), null, 2)}`
    );
  }
});

const trialCode = fs.readFileSync(path.join(ROOT, 'assets/free-trial.js'), 'utf8');

function bootTrial(handler, { savedJob = '', savedStorage = 'sessionStorage', blockLocalStorage = false } = {}) {
  const dom = bootPage('index.html', { languages: ['en-US'] });
  const { window } = dom;
  const timers = new Map();
  let nextTimer = 0;
  const requests = [];
  window.setTimeout = (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; };
  window.clearTimeout = (id) => timers.delete(id);
  window.fetch = async (url, options) => {
    requests.push({ url, options });
    const result = await handler(url, options);
    return { ok: (result.http || 200) < 400, json: async () => {
      if (result.invalidJson) throw new SyntaxError('Not JSON');
      return result.data;
    } };
  };
  if (savedJob) window[savedStorage].setItem('koshorts-web-job', savedJob);
  if (blockLocalStorage) Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage blocked'); } });
  window.eval(trialCode);
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return {
    window, requests, timers, flush,
    submit: async (url = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ') => {
      window.document.getElementById('trial-url').value = url;
      window.document.getElementById('trial-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
      await flush();
    },
    tick: async (ms = 5000) => {
      const timer = [...timers].find(([, value]) => value.ms === ms);
      assert.ok(timer, `a ${ms}ms polling timer must exist`);
      timers.delete(timer[0]);
      await timer[1].fn();
      await flush();
    }
  };
}

const trialConfig = { ok: true, turnstile_site: '', clips: 2, max_min: 20, ip_limit: 2, queue_active: 0 };

test('Free trial uses the exact same-origin rewrites and permits Turnstile in CSP', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.deepEqual(config.rewrites, [
    { source: '/webapi/:path*', destination: '/api/webproxy/:path*' },
    { source: '/api/web/:path*', destination: '/api/webproxy/:path*' }
  ]);
  const csp = config.headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value;
  for (const directive of ['script-src', 'frame-src', 'connect-src']) {
    assert.ok(csp.split(';').find((part) => part.trim().startsWith(directive + ' ')).includes('https://challenges.cloudflare.com'));
  }
});

test('Free trial submits once, shows all phases, renders safe video/download links and stops polling on done', async () => {
  let step = 0;
  const phases = ['download', 'asr', 'plan', 'render'];
  const page = bootTrial((url) => {
    if (url === '/api/webproxy/c?p=config') return { data: trialConfig };
    if (url === '/api/webproxy/c?p=submit') return { data: { ok: true, jid: 'webABC123', position: 2 } };
    assert.equal(url, '/api/webproxy/c?p=status%2FwebABC123');
    if (step < phases.length) return { data: { ok: true, status: 'running', phase: phases[step++], detail: 'Backend detail', eta: 1 } };
    return { data: { ok: true, status: 'done', clips: [
      { i: 1, title: '<script>not markup</script>', url: 'http://92.5.17.199:8091/api/web/file/webABC123/1?exp=123&sig=a%2Fb%2Bc%3D' },
      { i: 2, title: 'Second', url: '/api/web/file/two.mp4' }
    ] } };
  });
  await page.flush();
  await page.submit();
  const post = page.requests.find((r) => r.url === '/api/webproxy/c?p=submit');
  assert.deepEqual(JSON.parse(post.options.body), { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', turnstile_token: '', website: '' });
  await page.submit();
  assert.equal(page.requests.filter((r) => r.url === '/api/webproxy/c?p=submit').length, 1);
  for (const phase of phases) {
    await page.tick();
    const doc = page.window.document;
    assert.equal(doc.querySelector('[aria-current="step"]').getAttribute('data-phase'), phase);
    assert.equal(doc.getElementById('trial-detail').textContent, page.window.KOSHORTS_I18N.en['trial_' + phase]);
    assert.equal(doc.getElementById('trial-eta').textContent, '');
  }
  await page.tick();
  const doc = page.window.document;
  assert.equal(doc.querySelectorAll('#trial-results video[controls]').length, 2);
  assert.equal(doc.querySelectorAll('#trial-results a[download]').length, 2);
  assert.equal(doc.querySelector('#trial-results video').getAttribute('src'), '/api/webproxy/c?p=file%2FwebABC123%2F1&exp=123&sig=a%2Fb%2Bc%3D');
  assert.equal(doc.querySelector('#trial-results a').getAttribute('href'), '/api/webproxy/c?p=file%2FwebABC123%2F1&exp=123&sig=a%2Fb%2Bc%3D');
  assert.equal(doc.querySelector('#trial-results h3').textContent, '<script>not markup</script>');
  assert.equal(doc.querySelectorAll('#trial-results script').length, 0);
  assert.equal(doc.querySelectorAll('#trial-results a')[1].getAttribute('href'), '/api/webproxy/c?p=file%2Ftwo.mp4');
  assert.equal(doc.getElementById('trial-bot').hidden, false);
  assert.equal(page.window.sessionStorage.getItem('koshorts-web-job'), null);
  assert.equal(page.timers.size, 0);
  doc.querySelector('[data-lang="uk"]').click();
  await page.flush();
  assert.equal(doc.querySelector('#trial-results a').textContent, 'Завантажити MP4');
});

for (const http of [400, 403, 429, 503]) {
  test(`Free trial displays backend detail for HTTP ${http}, exposes retry and keeps the honeypot empty`, async () => {
    const page = bootTrial((url) => url === '/api/webproxy/c?p=config'
      ? { data: trialConfig }
      : { http, data: { detail: `Server message ${http}` } });
    await page.flush();
    await page.submit('https://example.com/not-youtube');
    assert.equal(page.window.document.getElementById('trial-detail').textContent, `Server message ${http}`);
    assert.equal(page.window.document.getElementById('trial-retry').hidden, false);
    assert.equal(page.timers.size, 0);
    const trap = page.window.document.querySelector('[name="website"]');
    assert.equal(trap.tabIndex, -1);
    assert.equal(trap.autocomplete, 'off');
    assert.equal(trap.parentElement.hidden, true);
    page.window.document.getElementById('trial-retry').click();
    await page.flush();
    trap.value = 'spam';
    await page.submit();
    assert.equal(page.requests.filter((r) => r.url === '/api/webproxy/c?p=submit').length, 1);
  });
}

test('Free trial resumes a saved job and stops on backend error', async () => {
  const page = bootTrial(() => ({ data: { ok: true, status: 'error', detail: 'Video unavailable', error: 'download' } }), { savedJob: 'webSAVED' });
  await page.flush();
  assert.equal(page.requests[0].url, '/api/webproxy/c?p=status%2FwebSAVED');
  assert.equal(page.window.document.getElementById('trial-detail').textContent, 'Video unavailable');
  assert.equal(page.timers.size, 0);
  assert.equal(page.window.sessionStorage.getItem('koshorts-web-job'), null);
});

test('Free trial rejects unsafe clip URLs', async () => {
  const page = bootTrial(() => ({ data: { ok: true, status: 'done', clips: [{ title: 'Unsafe', url: 'javascript:alert(1)' }] } }), { savedJob: 'webSAVED' });
  await page.flush();
  assert.equal(page.window.document.querySelectorAll('#trial-results a').length, 0);
  assert.equal(page.window.document.getElementById('trial-retry').hidden, false);
});

test('Free trial mounts Turnstile only when configured, requires its token and submits it', async () => {
  const page = bootTrial((url) => url === '/api/webproxy/c?p=config'
    ? { data: { ...trialConfig, turnstile_site: 'test-site-key' } }
    : { data: { ok: true, jid: 'webCAPTCHA', position: 1 } });
  await page.flush();
  const script = page.window.document.querySelector('script[src^="https://challenges.cloudflare.com/"]');
  assert.ok(script);
  let callbacks;
  let resets = 0;
  page.window.turnstile = {
    render: (container, options) => { assert.equal(options.sitekey, 'test-site-key'); callbacks = options; return 'widget'; },
    reset: () => { resets += 1; }, remove: () => {}
  };
  script.dispatchEvent(new page.window.Event('load'));
  await page.flush();
  assert.equal(page.window.document.getElementById('trial-submit').disabled, true);
  callbacks.callback('valid-token');
  assert.equal(page.window.document.getElementById('trial-submit').disabled, false);
  callbacks['expired-callback']();
  assert.equal(page.window.document.getElementById('trial-submit').disabled, true);
  callbacks.callback('fresh-token');
  await page.submit();
  assert.equal(JSON.parse(page.requests.find((r) => r.url === '/api/webproxy/c?p=submit').options.body).turnstile_token, 'fresh-token');
  assert.equal(resets, 1);
});

const finishedTrial = { ok: true, status: 'done', clips: [
  { i: 1, title: 'First', url: '/api/web/file/one.mp4' },
  { i: 2, title: 'Second', url: '/api/web/file/two.mp4' }
] };

test('Free trial tolerates five consecutive network/abort/JSON failures, retains jid and completes', async () => {
  let polls = 0;
  const page = bootTrial((url) => {
    if (url === '/api/webproxy/c?p=config') return { data: trialConfig };
    if (url === '/api/webproxy/c?p=submit') return { data: { ok: true, jid: 'webRESILIENT', position: 1 } };
    assert.equal(url, '/api/webproxy/c?p=status%2FwebRESILIENT');
    polls += 1;
    if (polls === 1) return { data: { ok: true, status: 'running', phase: 'render' } };
    if (polls === 3) throw new DOMException('Timed out', 'AbortError');
    if (polls === 4 || polls === 6) return { invalidJson: true };
    if (polls < 7) throw new TypeError('Network down');
    return { data: finishedTrial };
  });
  await page.flush();
  await page.submit();
  await page.tick();
  for (let i = 0; i < 5; i++) {
    await page.tick(i === 0 ? 5000 : 7000);
    assert.equal(page.window.localStorage.getItem('koshorts-web-job'), 'webRESILIENT');
    assert.equal(page.window.document.getElementById('trial-retry').hidden, true);
    assert.equal(page.window.document.getElementById('trial-detail').textContent, 'Reconnecting…');
    assert.equal(page.window.document.getElementById('trial-progress').hidden, false);
  }
  await page.tick(7000);
  assert.equal(page.window.document.querySelectorAll('#trial-results a[download]').length, 2);
  assert.equal(page.window.localStorage.getItem('koshorts-web-job'), null);
  assert.equal(page.window.sessionStorage.getItem('koshorts-web-job'), null);
  assert.equal(page.timers.size, 0);
});

test('Free trial stops and clears both stored copies only on the sixth consecutive network failure', async () => {
  let polls = 0;
  const page = bootTrial(() => { polls += 1; throw new TypeError('Offline'); }, { savedJob: 'webSAVED', savedStorage: 'localStorage' });
  await page.flush();
  for (let i = 1; i < 6; i++) {
    assert.equal(page.window.localStorage.getItem('koshorts-web-job'), 'webSAVED');
    assert.equal(page.window.document.getElementById('trial-retry').hidden, true);
    await page.tick(7000);
  }
  assert.equal(polls, 6);
  assert.equal(page.window.document.getElementById('trial-retry').hidden, false);
  assert.equal(page.window.localStorage.getItem('koshorts-web-job'), null);
  assert.equal(page.window.sessionStorage.getItem('koshorts-web-job'), null);
  assert.equal(page.timers.size, 0);
});

test('Free trial resets the consecutive failure budget after every successful poll', async () => {
  let polls = 0;
  const page = bootTrial(() => {
    polls += 1;
    if (polls === 6) return { data: { ok: true, status: 'running', phase: 'render' } };
    if (polls === 12) return { data: finishedTrial };
    throw new TypeError('Intermittent network');
  }, { savedJob: 'webSAVED' });
  await page.flush();
  for (let i = 0; i < 5; i++) await page.tick(7000);
  await page.tick(5000);
  for (let i = 0; i < 5; i++) await page.tick(7000);
  assert.equal(polls, 12);
  assert.equal(page.window.document.getElementById('trial-results').hidden, false);
  assert.equal(page.timers.size, 0);
});

for (const http of [200, 400, 429]) {
  test(`Free trial does not retry a semantic server error (HTTP ${http}, ok:false)`, async () => {
    const page = bootTrial(() => ({ http, data: { ok: false, detail: 'Backend rejected job' } }), { savedJob: 'webSAVED', savedStorage: 'localStorage' });
    await page.flush();
    assert.equal(page.requests.length, 1);
    assert.equal(page.window.document.getElementById('trial-detail').textContent, 'Backend rejected job');
    assert.equal(page.window.localStorage.getItem('koshorts-web-job'), null);
    assert.equal(page.window.sessionStorage.getItem('koshorts-web-job'), null);
    assert.equal(page.timers.size, 0);
  });
}

test('Free trial reload automatically resumes a localStorage job mid-render and reaches done without another submit', async () => {
  const before = bootTrial((url) => {
    if (url === '/api/webproxy/c?p=config') return { data: trialConfig };
    if (url === '/api/webproxy/c?p=submit') return { data: { ok: true, jid: 'webRELOAD', position: 1 } };
    return { data: { ok: true, status: 'running', phase: 'render' } };
  });
  await before.flush(); await before.submit(); await before.tick();
  const savedJob = before.window.localStorage.getItem('koshorts-web-job');
  before.window.dispatchEvent(new before.window.Event('pagehide'));
  let polls = 0;
  const after = bootTrial((url) => {
    assert.equal(url, '/api/webproxy/c?p=status%2FwebRELOAD');
    polls += 1;
    return { data: polls === 1 ? { ok: true, status: 'running', phase: 'render' } : finishedTrial };
  }, { savedJob, savedStorage: 'localStorage' });
  await after.flush();
  assert.equal(after.window.document.querySelector('[aria-current="step"]').getAttribute('data-phase'), 'render');
  await after.tick();
  assert.equal(after.window.document.getElementById('trial-results').hidden, false);
  assert.equal(after.window.localStorage.getItem('koshorts-web-job'), null);
  assert.equal(after.requests.length, 2);
});

test('Free trial migrates legacy sessionStorage jobs and works with localStorage blocked', async () => {
  for (const blockLocalStorage of [false, true]) {
    const page = bootTrial(() => ({ data: { ok: true, status: 'running', phase: 'render' } }), { savedJob: 'webLEGACY', blockLocalStorage });
    await page.flush();
    assert.equal(page.requests[0].url, '/api/webproxy/c?p=status%2FwebLEGACY');
    assert.equal(page.window.sessionStorage.getItem('koshorts-web-job'), 'webLEGACY');
    if (!blockLocalStorage) assert.equal(page.window.localStorage.getItem('koshorts-web-job'), 'webLEGACY');
  }
});

test('Free trial avoids overlapping polls on back/forward restore while a request is pending', async () => {
  let resolve;
  const pending = new Promise((done) => { resolve = done; });
  const page = bootTrial(() => pending, { savedJob: 'webSAVED' });
  await page.flush();
  page.window.dispatchEvent(new page.window.Event('pagehide'));
  page.window.dispatchEvent(new page.window.PageTransitionEvent('pageshow', { persisted: true }));
  assert.equal(page.requests.length, 1);
  resolve({ data: { ok: true, status: 'running', phase: 'render' } });
  await page.flush();
  assert.equal([...page.timers.values()].filter((timer) => timer.ms === 5000).length, 1);
});

test('Free trial uses the direct p entrypoint for every request, never the rewrite base', () => {
  assert.ok(!trialCode.includes('/webapi/'));
});

for (const url of [
  'https://example.com/api/web/file/webTEST/1?exp=123&sig=signature',
  'http://92.5.17.199:8091/other/file/webTEST/1',
  '//example.com/api/web/file/webTEST/1',
  'http://92.5.17.199:8091@example.com/api/web/file/webTEST/1'
]) {
  test(`Free trial rejects unexpected clip URL origins/paths: ${url}`, async () => {
    const page = bootTrial(() => ({ data: { ok: true, status: 'done', clips: [{ title: 'Unsafe', url }] } }), { savedJob: 'webSAVED' });
    await page.flush();
    assert.equal(page.window.document.querySelectorAll('#trial-results a').length, 0);
    assert.equal(page.window.document.getElementById('trial-retry').hidden, false);
  });
}

test('Every free-trial API and media URL has a segment after the mandatory webproxy catch-all', async () => {
  const page = bootTrial((url) => {
    const parsed = new URL(url, 'https://koshorts.vercel.app');
    assert.match(parsed.pathname, /^\/api\/webproxy\/[^/]+(?:\/[^/]+)*$/);
    assert.equal(parsed.pathname, '/api/webproxy/c');
    const path = parsed.searchParams.get('p');
    if (path === 'config') return { data: trialConfig };
    if (path === 'submit') return { data: { ok: true, jid: 'webSEGMENT', position: 1 } };
    assert.equal(path, 'status/webSEGMENT');
    return { data: { ok: true, status: 'done', clips: [
      { title: 'Clip', url: 'http://92.5.17.199:8091/api/web/file/webSEGMENT/1?exp=123&sig=a%2Fb%2Bc%3D' }
    ] } };
  });
  await page.flush();
  await page.submit();
  await page.tick();
  assert.equal(page.requests.length, 3);
  for (const selector of ['#trial-results video', '#trial-results a[download]']) {
    const node = page.window.document.querySelector(selector);
    assert.ok(node);
    const url = new URL(node.getAttribute(node.tagName === 'VIDEO' ? 'src' : 'href'), 'https://koshorts.vercel.app');
    assert.match(url.pathname, /^\/api\/webproxy\/[^/]+(?:\/[^/]+)*$/);
    assert.equal(url.pathname, '/api/webproxy/c');
    assert.equal(url.searchParams.get('p'), 'file/webSEGMENT/1');
    assert.equal(url.search, '?p=file%2FwebSEGMENT%2F1&exp=123&sig=a%2Fb%2Bc%3D');
  }
  assert.ok(!trialCode.includes('/api/webproxy?'), 'The client must never use the bare catch-all parent');
});

const phaseCopy = {
  ru: {
    active: ['Скачиваю', 'Распознаю речь', 'Ищу моменты', 'Монтирую'],
    complete: ['Скачано', 'Речь распознана', 'Моменты найдены', 'Клипы готовы']
  },
  en: {
    active: ['Downloading', 'Transcribing', 'Finding moments', 'Rendering'],
    complete: ['Downloaded', 'Transcribed', 'Moments found', 'Clips ready']
  },
  uk: {
    active: ['Завантажую', 'Розпізнаю мовлення', 'Шукаю моменти', 'Монтую'],
    complete: ['Завантажено', 'Мовлення розпізнано', 'Моменти знайдено', 'Кліпи готові']
  }
};

for (const lang of ['ru', 'en', 'uk']) {
  test(`Free trial phase labels use process/result forms in ${lang} without changing polling`, async () => {
    let phase = 0;
    const phases = ['download', 'asr', 'plan', 'render'];
    const page = bootTrial(() => ({ data: phase < phases.length
      ? { ok: true, status: 'running', phase: phases[phase], detail: 'Распознаю речь…' }
      : finishedTrial
    }), { savedJob: 'webPHASES' });
    await page.flush();
    page.window.document.querySelector(`[data-lang="${lang}"]`).click();
    await page.flush();
    const steps = [...page.window.document.querySelectorAll('[data-phase]')];
    for (; phase < phases.length; phase++) {
      if (phase > 0) await page.tick();
      assert.equal(page.window.document.getElementById('trial-detail').textContent, phaseCopy[lang].active[phase]);
      steps.forEach((step, i) => {
        assert.equal(step.textContent, i < phase ? phaseCopy[lang].complete[i] : phaseCopy[lang].active[i]);
        assert.equal(step.classList.contains('is-complete'), i < phase);
        assert.equal(step.getAttribute('aria-current'), i === phase ? 'step' : null);
      });
    }
    await page.tick();
    steps.forEach((step, i) => {
      assert.equal(step.textContent, phaseCopy[lang].complete[i]);
      assert.equal(step.classList.contains('is-complete'), true);
      assert.equal(step.hasAttribute('aria-current'), false);
    });
    assert.equal(page.timers.size, 0);
  });
}

test('Free trial preserves completed phase labels when switching languages mid-render', async () => {
  const page = bootTrial(() => ({ data: { ok: true, status: 'running', phase: 'render', detail: 'Монтирую клип…' } }), { savedJob: 'webPHASES' });
  await page.flush();
  for (const lang of ['ru', 'uk', 'en']) {
    page.window.document.querySelector(`[data-lang="${lang}"]`).click();
    await page.flush();
    const steps = [...page.window.document.querySelectorAll('[data-phase]')];
    assert.deepEqual(steps.map((step) => step.textContent), [...phaseCopy[lang].complete.slice(0, 3), phaseCopy[lang].active[3]]);
    assert.equal(page.window.document.getElementById('trial-detail').textContent, phaseCopy[lang].active[3]);
    assert.equal(page.requests.length, 1, 'Language changes only redraw labels, not API calls');
  }
});

function metadataTrial(clip) {
  return bootTrial(() => ({ data: { ok: true, status: 'done', clips: [
    { title: 'Clip', url: '/api/web/file/webMETA/1', ...clip }
  ] } }), { savedJob: 'webMETA' });
}

for (const clip of [{}, { desc: '', tags: [] }]) {
  test(`Clip metadata stays absent for legacy/empty payload: ${JSON.stringify(clip)}`, async () => {
    const page = metadataTrial(clip);
    await page.flush();
    assert.equal(page.window.document.querySelector('.clip-desc'), null);
    assert.equal(page.window.document.querySelectorAll('video[controls]').length, 1);
    assert.equal(page.window.document.querySelectorAll('a[download]').length, 1);
  });
}

test('Clip metadata uses text nodes, optional fields, chip hashtags and exact clipboard payloads', async () => {
  const desc = '<img src=x onerror=alert(1)>\nDescription';
  const tags = ['#shorts', 'YouTube', '<script>'];
  const page = metadataTrial({ desc, tags });
  await page.flush();
  const doc = page.window.document;
  const details = doc.querySelector('.clip-desc');
  assert.equal(details.open, false);
  assert.equal(details.querySelector('summary').textContent, 'Description & tags');
  assert.equal(details.querySelector('p').textContent, desc);
  assert.deepEqual([...details.querySelectorAll('.clip-tag')].map((node) => node.textContent), ['#shorts', '#YouTube', '#<script>']);
  assert.equal(details.querySelectorAll('img, script').length, 0);
  assert.equal(details.previousElementSibling.tagName, 'VIDEO');
  assert.ok(details.nextElementSibling.hasAttribute('download'));
  const copied = [];
  Object.defineProperty(page.window.navigator, 'clipboard', { value: { writeText: async (text) => copied.push(text) } });
  const buttons = details.querySelectorAll('button');
  for (let i = 0; i < buttons.length; i++) {
    buttons[i].click();
    await page.flush();
    assert.equal(buttons[i].textContent, 'Copied ✓');
    const [id, timer] = [...page.timers].find(([, timer]) => timer.ms === 2000);
    page.timers.delete(id); timer.fn();
    assert.equal(buttons[i].textContent, i === 0 ? 'Copy description' : 'Copy tags');
  }
  assert.deepEqual(copied, [desc, tags.join(' ')]);
});

for (const unavailable of [true, false]) {
  test(`Clip clipboard fallback works when Clipboard API is ${unavailable ? 'missing' : 'rejected'}`, async () => {
    const page = metadataTrial({ desc: 'Fallback text', tags: [] });
    await page.flush();
    if (!unavailable) Object.defineProperty(page.window.navigator, 'clipboard', {
      value: { writeText: async () => { throw new Error('NotAllowedError'); } }
    });
    let copied;
    page.window.document.execCommand = (command) => {
      assert.equal(command, 'copy');
      const field = page.window.document.querySelector('textarea.clip-copy-fallback');
      copied = field.value;
      assert.equal(field.selectionStart, 0);
      assert.equal(field.selectionEnd, field.value.length);
      return true;
    };
    const button = page.window.document.querySelector('.clip-desc button');
    button.focus(); button.click(); await page.flush();
    assert.equal(copied, 'Fallback text');
    assert.equal(button.textContent, 'Copied ✓');
    assert.equal(page.window.document.querySelector('textarea.clip-copy-fallback'), null);
    assert.equal(page.window.document.activeElement, button);
  });
}

test('Clip copy never reports success if both clipboard methods fail', async () => {
  const page = metadataTrial({ desc: 'Text' });
  await page.flush();
  page.window.document.execCommand = () => false;
  const button = page.window.document.querySelector('.clip-desc button');
  button.click(); await page.flush();
  assert.equal(button.textContent, 'Copy description');
  assert.equal(page.window.document.querySelector('.clip-copy-fallback'), null);
  assert.equal([...page.timers.values()].filter((timer) => timer.ms === 2000).length, 0);
});

for (const lang of ['ru', 'en', 'uk']) {
  test(`Clip metadata labels and copied feedback update in ${lang}`, async () => {
    const labels = {
      ru: ['Описание и теги', 'Скопировать описание', 'Скопировать теги', 'Скопировано ✓'],
      en: ['Description & tags', 'Copy description', 'Copy tags', 'Copied ✓'],
      uk: ['Опис та теги', 'Скопіювати опис', 'Скопіювати теги', 'Скопійовано ✓']
    };
    const page = metadataTrial({ desc: '', tags: ['tag'] });
    await page.flush();
    const doc = page.window.document;
    doc.querySelector(`[data-lang="${lang}"]`).click(); await page.flush();
    const details = doc.querySelector('.clip-desc');
    const buttons = details.querySelectorAll('button');
    assert.equal(details.querySelector('summary').textContent, labels[lang][0]);
    assert.equal(buttons[0].textContent, labels[lang][1]);
    assert.equal(buttons[1].textContent, labels[lang][2]);
    Object.defineProperty(page.window.navigator, 'clipboard', { value: { writeText: async () => {} } });
    buttons[1].click(); await page.flush();
    assert.equal(buttons[1].textContent, labels[lang][3]);
    const [id, timer] = [...page.timers].find(([, timer]) => timer.ms === 2000);
    page.timers.delete(id); timer.fn();
    assert.equal(buttons[1].textContent, labels[lang][2]);
  });
}

for (const lang of ['ru', 'en', 'uk']) {
  test(`Optional v52 timeline formats phases, clip render progress and completion in ${lang}`, async () => {
    let status = { ok: true, status: 'running', phase: 'download', phase_secs: {}, clip_secs: {}, phase_now: 0, elapsed: 0 };
    const page = bootTrial(() => ({ data: status }), { savedJob: 'webTIMELINE' });
    await page.flush();
    const doc = page.window.document;
    doc.querySelector(`[data-lang="${lang}"]`).click(); await page.flush();
    const keys = page.window.KOSHORTS_I18N[lang];
    const step = (phase) => doc.querySelector(`[data-phase="${phase}"]`);
    const short = (n) => keys.trial_seconds.replace('{n}', n);
    const long = (m, s) => keys.trial_minutes.replace('{m}', m).replace('{s}', s);
    assert.equal(step('download').querySelector('.trial-timing').textContent, '… ' + short(0));
    assert.equal(step('download').querySelector('.trial-phase-hint').textContent, keys.trial_typical_download);
    assert.equal(step('render').querySelector('small').textContent, ' · ' + keys.trial_typical_render);
    status = { ok: true, status: 'running', phase: 'render', phase_secs: { download: 16, asr: 15, plan: 40 }, clip_secs: { 1: 149 }, phase_now: 189, elapsed: 260 };
    await page.tick();
    assert.equal(step('download').textContent, keys.trial_download_complete + ' · ' + short(16));
    assert.equal(step('asr').textContent, keys.trial_asr_complete + ' · ' + short(15));
    assert.equal(step('plan').textContent, keys.trial_plan_complete + ' · ' + short(40));
    assert.equal(step('render').querySelector('.trial-timing').textContent, '… ' + long(5, 38));
    const lines = [...doc.querySelectorAll('.trial-clip-timing')].map((node) => node.textContent);
    assert.deepEqual(lines, [
      keys.trial_clip_finished.replace('{i}', 1).replace('{time}', long(2, 29)),
      keys.trial_clip_running.replace('{i}', 2).replace('{time}', long(3, 9))
    ]);
    status = { ...finishedTrial, phase: 'render', phase_secs: { download: 16, asr: 15, plan: 40, render: 999 }, clip_secs: { 1: 149, 2: 177 }, elapsed: 397 };
    await page.tick();
    assert.equal(step('render').textContent, keys.trial_render_complete + ' · ' + long(5, 26));
    assert.equal(doc.querySelector('#trial-state .trial-timing').textContent, ' · ' + keys.trial_finished_in.replace('{time}', long(6, 37)));
    assert.equal(doc.querySelectorAll('.trial-clip-timing').length, 0);
    assert.equal(page.timers.size, 0);
  });
}

test('Timeline remains display-only across language changes and successful polls', async () => {
  let now = 59;
  const page = bootTrial(() => ({ data: { ok: true, status: 'running', phase: 'render', phase_now: now, clip_secs: {} } }), { savedJob: 'webTIME' });
  await page.flush();
  const doc = page.window.document;
  assert.equal(doc.querySelector('[data-phase="render"] .trial-timing').textContent, '… 59 s');
  now = 60; await page.tick();
  assert.equal(doc.querySelector('[data-phase="render"] .trial-timing').textContent, '… 1 min 0 s');
  doc.querySelector('[data-lang="uk"]').click(); await page.flush();
  assert.equal(doc.querySelector('[data-phase="render"] .trial-timing').textContent, '… 1 хв 0 с');
  assert.equal(page.requests.length, 2);
  assert.equal([...page.timers.values()].filter((timer) => timer.ms === 5000).length, 1);
});

for (const extra of [{}, { phase_secs: { download: 0 } }, { phase_now: -1, elapsed: 'invalid', phase_secs: { download: null }, clip_secs: { 1: -1, 2: 'bad' } }]) {
  test(`Timeline safely renders missing/partial/invalid optional fields: ${JSON.stringify(extra)}`, async () => {
    const page = bootTrial(() => ({ data: { ok: true, status: 'running', phase: 'asr', ...extra } }), { savedJob: 'webTIME' });
    await page.flush();
    const doc = page.window.document;
    assert.equal(doc.getElementById('trial-eta').textContent, '');
    assert.ok(!doc.querySelector('.trial-steps').textContent.includes('NaN'));
    const download = doc.querySelector('[data-phase="download"]');
    assert.equal(download.textContent, extra.phase_secs && extra.phase_secs.download === 0 ? 'Downloaded · 0 s' : 'Downloaded');
    if (!Object.keys(extra).length) assert.equal(doc.querySelectorAll('.trial-steps small').length, 0);
  });
}

test('V52 render segment clock resets per clip while the phase chip sums completed clips', async () => {
  let status = { ok: true, status: 'running', phase: 'render', clip_secs: {}, phase_now: 220 };
  const page = bootTrial(() => ({ data: status }), { savedJob: 'webSEGMENTCLOCK' });
  await page.flush();
  const doc = page.window.document;
  doc.querySelector('[data-lang="ru"]').click(); await page.flush();
  const chip = () => doc.querySelector('[data-phase="render"] .trial-timing').textContent;
  assert.equal(chip(), '… 3 мин 40 с');
  status = { ...status, clip_secs: { 1: 220 }, phase_now: 0 };
  await page.tick();
  assert.equal(chip(), '… 3 мин 40 с', 'The phase clock must not roll back when clip 2 starts');
  status = { ...status, phase_now: 159 };
  await page.tick();
  assert.equal(chip(), '… 6 мин 19 с');
  assert.deepEqual([...doc.querySelectorAll('.trial-clip-timing')].map((node) => node.textContent), [
    'Клип 1 смонтирован за 3 мин 40 с',
    'Клип 2 монтируется 2 мин 39 с… обычно ~2–3 мин'
  ]);
  assert.equal(doc.querySelector('[data-phase="render"] .trial-phase-hint').textContent, '~2–3 мин на клип');
});

for (const status of ['queued', 'running', 'done']) {
  test(`Free trial does not leak backend detail for ${status} or unknown phases`, async () => {
    const page = bootTrial(() => ({ data: {
      ...finishedTrial, status, phase: 'future-phase', detail: 'Серверное сообщение…'
    } }), { savedJob: 'webDETAIL' });
    await page.flush();
    assert.equal(page.window.document.getElementById('trial-detail').textContent,
      status === 'running' ? 'Processing your video' : '');
  });
}
