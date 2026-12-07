(function () {
  'use strict';
  var form = document.getElementById('trial-form');
  if (!form) return;

  var el = function (id) { return document.getElementById('trial-' + id); };
  var mode = 'loading';
  var config = null;
  var token = '';
  var widget = null;
  var captchaScript = null;
  var jid = '';
  var position = 0;
  var phase = '';
  var detail = '';
  var eta = null;
  var timer = null;
  var netFails = 0;
  var polling = false;
  var paused = false;
  var storageKey = 'koshorts-web-job';
  var phases = ['download', 'asr', 'plan', 'render'];
  var timing = null;

  function t(key, n) {
    var lang = document.documentElement.lang;
    var dict = globalThis.KOSHORTS_I18N[lang] || globalThis.KOSHORTS_I18N.ru;
    return (dict['trial_' + key] || '').replace('{n}', String(n == null ? '' : n));
  }

  function remember(value) {
    // Keep the session copy for existing visitors and when localStorage is blocked.
    ['localStorage', 'sessionStorage'].forEach(function (name) {
      try {
        if (value) window[name].setItem(storageKey, value);
        else window[name].removeItem(storageKey);
      } catch (ignore) {}
    });
  }

  function seconds(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
  }

  function formatTime(value) {
    var total = seconds(value);
    if (total < 60) return t('seconds', total);
    return t('minutes').replace('{m}', Math.floor(total / 60)).replace('{s}', total % 60);
  }

  function timingText(parent, text, className) {
    var node = document.createElement('small');
    node.className = className || 'trial-timing';
    node.textContent = text;
    parent.appendChild(node);
  }

  function render(status) {
    // Display-only snapshot; request scheduling and job state are unchanged.
    if (status && status.ok === true && typeof status.status === 'string') timing = status;
    if (mode === 'loading' || mode === 'submitting') timing = null;
    var hasTiming = timing && ['phase_secs', 'clip_secs', 'phase_now', 'elapsed'].some(function (key) {
      return Object.prototype.hasOwnProperty.call(timing, key);
    });
    var clips = hasTiming && timing.clip_secs && typeof timing.clip_secs === 'object'
      ? Object.keys(timing.clip_secs).filter(function (key) {
        return /^[1-9]\d*$/.test(key) && seconds(timing.clip_secs[key]) !== null;
      }).sort(function (a, b) { return Number(a) - Number(b); }) : [];
    var clipTotal = clips.reduce(function (sum, key) { return sum + seconds(timing.clip_secs[key]); }, 0);
    var active = mode === 'queued' || mode === 'running' || mode === 'reconnecting';
    form.hidden = active || mode === 'done' || Boolean(jid);
    el('submit').disabled = !config || mode !== 'idle' || Boolean(config.turnstile_site && !token);
    el('url').disabled = mode === 'submitting';
    el('progress').hidden = !active;
    el('retry').hidden = mode !== 'error';
    el('results').hidden = mode !== 'done';
    el('bot').hidden = mode !== 'done';
    el('state').textContent = mode === 'idle' || mode === 'reconnecting' ? '' : t(mode, position);
    // Backend detail is diagnostic text, not localized UI copy. Preserve it for
    // errors only; normal progress follows the selected language on every redraw.
    el('detail').textContent = mode === 'reconnecting' ? t('reconnecting')
      : mode === 'running' ? t(phases.includes(phase) ? phase : 'running')
      : mode === 'error' ? detail : '';
    el('eta').replaceChildren();
    if (hasTiming && mode === 'done' && seconds(timing.elapsed) !== null) {
      timingText(el('state'), ' · ' + t('finished_in').replace('{time}', formatTime(timing.elapsed)));
    }
    if (hasTiming && mode === 'running' && phase === 'render') {
      clips.forEach(function (key) {
        timingText(el('eta'), t('clip_finished').replace('{i}', key).replace('{time}', formatTime(timing.clip_secs[key])), 'trial-clip-timing');
      });
      var now = seconds(timing.phase_now);
      var next = clips.length ? Number(clips[clips.length - 1]) + 1 : 1;
      if (now !== null && next <= (config && config.clips || 2)) {
        timingText(el('eta'), t('clip_running').replace('{i}', next).replace('{time}', formatTime(now)), 'trial-clip-timing');
      }
    }
    el('state').classList.toggle('trial-error', mode === 'error');
    var current = phases.indexOf(phase);
    document.querySelectorAll('[data-phase]').forEach(function (step, i) {
      var complete = mode === 'done' || current > i;
      step.classList.toggle('is-complete', complete);
      step.textContent = t(phases[i] + (complete ? '_complete' : ''));
      if (hasTiming) {
        var duration = complete ? seconds(timing.phase_secs && timing.phase_secs[phases[i]]) : null;
        if (complete && phases[i] === 'render' && clips.length) duration = clipTotal;
        if (complete && duration !== null) {
          timingText(step, ' · ' + formatTime(duration));
        } else if (!complete && current === i) {
          if (seconds(timing.phase_now) !== null) timingText(step, '… ' + formatTime(seconds(timing.phase_now) + (phases[i] === 'render' ? clipTotal : 0)));
          timingText(step, t('typical_' + phases[i]), 'trial-phase-hint');
        } else if (!complete) {
          timingText(step, ' · ' + t('typical_' + phases[i]));
        }
      }
      if (current === i && !complete) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    });
    el('results').querySelectorAll('[data-trial-save]').forEach(function (link) {
      link.textContent = t('save');
    });
    el('results').querySelectorAll('[data-trial-copy-label]').forEach(function (node) {
      var key = node.getAttribute('data-trial-copy-label');
      node.textContent = t(node.getAttribute('data-copied') === 'true' ? 'copied' : key);
    });
    el('results').querySelectorAll('[data-trial-fallback]').forEach(function (title) {
      title.textContent = t('clip', title.getAttribute('data-trial-fallback'));
    });
  }

  function fail(message) {
    clearTimeout(timer);
    mode = 'error';
    detail = message;
    eta = null;
    render();
  }

  async function request(path, options) {
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 20000);
    try {
      var response = await fetch('/api/webproxy/c?p=' + encodeURIComponent(path), Object.assign({
        cache: 'no-store', signal: controller.signal, credentials: 'same-origin'
      }, options));
      var data = await response.json();
      if (!response.ok || !data || data.ok !== true) {
        var error = new Error(data && typeof data.detail === 'string' ? data.detail : t('invalid'));
        error.fromServer = true;
        throw error;
      }
      return data;
    } finally {
      clearTimeout(timeout);
    }
  }

  function resetCaptcha() {
    token = '';
    if (widget !== null && window.turnstile) window.turnstile.reset(widget);
  }

  function loadCaptcha(sitekey) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timeout = setTimeout(function () { finish(new Error(t('captcha_error'))); }, 20000);
      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) reject(error);
        else resolve();
      }
      function mount() {
        if (settled) return;
        try {
          if (widget !== null) window.turnstile.remove(widget);
          widget = window.turnstile.render(el('captcha'), {
            sitekey: sitekey, theme: 'dark', size: 'flexible',
            callback: function (value) { token = value; render(); },
            'expired-callback': function () { token = ''; render(); },
            'error-callback': function () {
              token = '';
              if (mode === 'idle') fail(t('captcha_error'));
              return true;
            }
          });
          finish();
        } catch (error) { finish(error); }
      }
      if (window.turnstile) { mount(); return; }
      if (captchaScript) captchaScript.remove();
      captchaScript = document.createElement('script');
      captchaScript.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      captchaScript.async = true;
      captchaScript.onload = mount;
      captchaScript.onerror = function () { finish(new Error(t('captcha_error'))); };
      document.head.appendChild(captchaScript);
    });
  }

  async function loadConfig() {
    mode = 'loading';
    detail = '';
    render();
    try {
      config = await request('config');
      if (config.turnstile_site) await loadCaptcha(config.turnstile_site);
      mode = 'idle';
      render();
    } catch (error) {
      config = null;
      fail(error.fromServer ? error.message : t('network'));
    }
  }

  async function copyClipText(text) {
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      return true;
    } catch (ignore) {
      var previous = document.activeElement;
      var field = document.createElement('textarea');
      field.className = 'clip-copy-fallback';
      field.value = text;
      field.readOnly = true;
      field.setAttribute('aria-label', t('copyDesc'));
      document.body.appendChild(field);
      field.select();
      try {
        return Boolean(document.execCommand && document.execCommand('copy'));
      } catch (error) {
        return false;
      } finally {
        field.remove();
        if (previous && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
      }
    }
  }

  function clipCopyButton(key, text) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-outline';
    button.setAttribute('data-trial-copy-label', key);
    button.setAttribute('aria-live', 'polite');
    button.textContent = t(key);
    var resetTimer = null;
    var copying = false;
    button.addEventListener('click', async function () {
      if (copying) return;
      copying = true;
      var success = await copyClipText(text);
      copying = false;
      if (!success || !button.isConnected) return;
      clearTimeout(resetTimer);
      button.setAttribute('data-copied', 'true');
      button.textContent = t('copied');
      resetTimer = setTimeout(function () {
        button.removeAttribute('data-copied');
        button.textContent = t(key);
      }, 2000);
    });
    return button;
  }

  function showClips(clips) {
    if (!Array.isArray(clips) || !clips.length) throw new Error('Missing clips');
    // Allow the known backend or legacy same-origin URLs, but never load HTTP
    // media directly. Previews and downloads both use the same-origin function.
    var safeClips = clips.map(function (clip) {
      if (typeof clip.url !== 'string' || clip.url.includes('\\')) {
        throw new Error('Invalid clip URL');
      }
      var parsed = new URL(clip.url, location.origin);
      if ((parsed.origin !== location.origin && parsed.origin !== 'http://92.5.17.199:8091') ||
          !parsed.pathname.startsWith('/api/web/file/')) {
        throw new Error('Invalid clip URL');
      }
      var innerPath = parsed.pathname.slice('/api/web/'.length);
      var proxyUrl = '/api/webproxy/c?p=' + encodeURIComponent(innerPath);
      if (parsed.search) proxyUrl += '&' + parsed.search.slice(1);
      return Object.assign({}, clip, { url: proxyUrl });
    });
    el('results').replaceChildren();
    safeClips.forEach(function (clip, index) {
      var card = document.createElement('article');
      card.className = 'trial-clip';
      var title = document.createElement('h3');
      if (typeof clip.title === 'string' && clip.title) title.textContent = clip.title;
      else {
        title.setAttribute('data-trial-fallback', String(index + 1));
        title.textContent = t('clip', index + 1);
      }
      var video = document.createElement('video');
      video.controls = true;
      video.preload = 'metadata';
      video.playsInline = true;
      video.src = clip.url;
      var link = document.createElement('a');
      link.className = 'btn btn-primary';
      link.href = clip.url;
      link.setAttribute('download', '');
      link.setAttribute('data-trial-save', '');
      link.textContent = t('save');
      card.append(title, video);
      var desc = clip.desc || '';
      var tags = Array.isArray(clip.tags) ? clip.tags : [];
      if (desc || tags.length) {
        var details = document.createElement('details');
        details.className = 'clip-desc';
        var summary = document.createElement('summary');
        summary.setAttribute('data-trial-copy-label', 'descSummary');
        summary.textContent = t('descSummary');
        var description = document.createElement('p');
        description.textContent = desc;
        var chips = document.createElement('div');
        chips.className = 'clip-tags';
        tags.forEach(function (tag) {
          var chip = document.createElement('span');
          chip.className = 'clip-tag';
          chip.textContent = '#' + tag.replace(/^#+/, '');
          chips.appendChild(chip);
        });
        var actions = document.createElement('div');
        actions.className = 'clip-copy-actions';
        actions.append(clipCopyButton('copyDesc', desc), clipCopyButton('copyTags', tags.join(' ')));
        details.append(summary, description, chips, actions);
        card.appendChild(details);
      }
      card.appendChild(link);
      el('results').appendChild(card);
    });
  }

  async function poll() {
    if (!jid || paused || polling) return;
    polling = true;
    clearTimeout(timer);
    try {
      var data = await request('status/' + encodeURIComponent(jid));
      if (paused) return;
      netFails = 0;
      if (!['queued', 'running', 'done', 'error'].includes(data.status)) {
        remember(''); jid = ''; fail(t('invalid')); return;
      }
      mode = data.status;
      phase = data.phase || '';
      detail = typeof data.detail === 'string' ? data.detail : '';
      eta = typeof data.eta === 'number' && Number.isFinite(data.eta) ? data.eta : null;
      if (mode === 'done') {
        try { showClips(data.clips); }
        catch (error) { remember(''); jid = ''; fail(t('invalid')); return; }
        remember(''); jid = ''; eta = null;
      } else if (mode === 'error') {
        remember(''); jid = '';
        fail(detail || (typeof data.error === 'string' && data.error) || t('error'));
        return;
      }
      render(data);
      if (mode === 'queued' || mode === 'running') timer = setTimeout(poll, 5000);
    } catch (error) {
      if (paused) return;
      if (error.fromServer) { remember(''); jid = ''; fail(error.message); return; }
      netFails += 1;
      if (netFails >= 6) { remember(''); jid = ''; fail(t('network')); return; }
      mode = 'reconnecting'; detail = t('reconnecting'); eta = null; render();
      timer = setTimeout(poll, 7000);
    } finally {
      polling = false;
    }
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (mode !== 'idle' || !config) return;
    // Honeypot is never populated by the application or submitted with a value.
    if (form.elements.website.value) return;
    if (config.turnstile_site && !token) { fail(t('captcha')); return; }
    mode = 'submitting'; detail = ''; render();
    try {
      var data = await request('submit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: el('url').value.trim(), turnstile_token: token, website: '' })
      });
      if (typeof data.jid !== 'string' || !/^[\w-]{1,100}$/.test(data.jid)) throw new Error('Invalid job ID');
      jid = data.jid;
      remember(jid);
      position = Number.isFinite(data.position) ? data.position : 0;
      mode = 'queued'; netFails = 0; phase = ''; render();
      timer = setTimeout(poll, 5000);
    } catch (error) {
      fail(error.fromServer ? error.message : t('network'));
    } finally {
      resetCaptcha();
      render();
    }
  });

  el('retry').addEventListener('click', function () {
    if (jid) { mode = 'reconnecting'; detail = ''; netFails = 0; render(); poll(); }
    else { resetCaptcha(); loadConfig(); }
  });
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  window.addEventListener('pagehide', function () { paused = true; clearTimeout(timer); });
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) { paused = false; if (jid) poll(); }
  });

  ['localStorage', 'sessionStorage'].some(function (name) {
    try {
      var saved = window[name].getItem(storageKey) || '';
      if (/^[\w-]{1,100}$/.test(saved)) { jid = saved; return true; }
    } catch (ignore) {}
    return false;
  });
  if (jid) { remember(jid); mode = 'reconnecting'; render(); poll(); }
  else { remember(''); loadConfig(); }
}());
