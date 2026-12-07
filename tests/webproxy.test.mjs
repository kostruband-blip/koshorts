import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import handler, { config, maxDuration } from '../api/webproxy/[...path].js';

function request({ path, method = 'GET', url = '/webapi/config', headers = {}, body, parsedBody } = {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  Object.assign(req, { method, url, headers });
  if (path !== undefined) req.query = { path };
  if (parsedBody !== undefined) req.body = parsedBody;
  return req;
}

function response({ collect = true } = {}) {
  const chunks = [];
  const headers = new Map();
  const res = new Writable({
    write(chunk, encoding, next) {
      res.headersSent = true;
      res.bytes += chunk.length;
      res.writes += 1;
      if (collect) chunks.push(Buffer.from(chunk));
      next();
    }
  });
  res.bytes = 0;
  res.writes = 0;
  res.headersSent = false;
  res.setHeader = (name, value) => headers.set(name.toLowerCase(), value);
  res.getHeader = (name) => headers.get(name.toLowerCase());
  res.removeHeader = (name) => headers.delete(name.toLowerCase());
  res.text = () => Buffer.concat(chunks).toString();
  return res;
}

test('Web proxy uses a 60-second deadline and unbuffered responses', () => {
  assert.equal(maxDuration, 60);
  assert.equal(config.api.responseLimit, false);
  assert.equal(config.api.bodyParser, false);
});

test('Web proxy preserves config JSON and forwards the visitor IP instead of the function IP', async (t) => {
  const json = { ok: true, turnstile_site: '', clips: 2, max_min: 20, ip_limit: 2, queue_active: 0 };
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'http://92.5.17.199:8091/api/web/config');
    assert.equal(opts.method, 'GET');
    assert.equal(opts.headers['x-forwarded-for'], '203.0.113.42');
    assert.ok(opts.signal instanceof AbortSignal);
    return Response.json(json);
  });
  const res = response();
  await handler(request({ headers: { 'x-forwarded-for': '203.0.113.42' } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.text()), json);
});

test('Web proxy forwards raw POST bytes, content-type, and 400 detail unchanged', async (t) => {
  const body = JSON.stringify({ url: 'https://example.com/video', turnstile_token: '', website: '' });
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'http://92.5.17.199:8091/api/web/submit');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.body.toString(), body);
    assert.equal(opts.headers['content-type'], 'application/json');
    return Response.json({ detail: 'Only YouTube links are accepted' }, { status: 400 });
  });
  const res = response();
  await handler(request({ path: 'submit', method: 'POST', url: '/webapi/submit', headers: { 'content-type': 'application/json' }, body }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.getHeader('x-webproxy-path'), 'submit');
  assert.equal(JSON.parse(res.text()).detail, 'Only YouTube links are accepted');
});

test('Web proxy supports already-parsed Node runtime bodies without catch-all query', async (t) => {
  const body = { url: 'https://youtu.be/abcdefghijk', website: '' };
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'http://92.5.17.199:8091/api/web/submit');
    assert.deepEqual(JSON.parse(opts.body), body);
    return Response.json({ ok: true, jid: 'webTEST' });
  });
  const res = response();
  await handler(request({ url: '/webapi/submit', method: 'POST', parsedBody: body }), res);
  assert.equal(JSON.parse(res.text()).jid, 'webTEST');
});

test('Web proxy preserves signed query parameters and Range headers for video seeking', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'http://92.5.17.199:8091/api/web/file/webTEST/1.mp4?exp=123&sig=a%2Fb%2Bc%3D');
    assert.equal(opts.headers.range, 'bytes=0-3');
    assert.equal(opts.headers['if-range'], 'some-validator');
    assert.equal(opts.headers['x-forwarded-for'], '203.0.113.42, 198.51.100.2');
    return new Response(Buffer.from('MP4!'), {
      status: 206,
      headers: {
        'content-type': 'video/mp4', 'content-disposition': 'attachment; filename="clip.mp4"',
        'cache-control': 'private', 'accept-ranges': 'bytes', 'content-range': 'bytes 0-3/6000000', 'content-length': '4'
      }
    });
  });
  const res = response();
  await handler(request({
    path: 'file/webTEST/1.mp4', url: '/api/web/file/webTEST/1.mp4?exp=123&sig=a%2Fb%2Bc%3D',
    headers: { range: 'bytes=0-3', 'if-range': 'some-validator', 'x-forwarded-for': '203.0.113.42, 198.51.100.2' }
  }), res);
  assert.equal(res.statusCode, 206);
  assert.equal(res.getHeader('content-type'), 'video/mp4');
  assert.equal(res.getHeader('content-disposition'), 'attachment; filename="clip.mp4"');
  assert.equal(res.getHeader('content-range'), 'bytes 0-3/6000000');
  assert.equal(res.getHeader('accept-ranges'), 'bytes');
  assert.equal(res.getHeader('cache-control'), 'private');
  assert.equal(res.getHeader('content-length'), '4');
  assert.equal(res.text(), 'MP4!');
});

test('Web proxy streams a response larger than 4.5 MB in multiple chunks', async (t) => {
  const chunk = new Uint8Array(1024 * 1024);
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      if (count++ < 6) controller.enqueue(chunk);
      else controller.close();
    }
  }), { headers: { 'content-type': 'video/mp4' } }));
  const res = response({ collect: false });
  await handler(request({ url: '/api/web/file/large.mp4' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.bytes, 6 * 1024 * 1024);
  assert.ok(res.writes > 1);
  assert.equal(res.writableFinished, true);
});

test('Web proxy relays HEAD headers without a response body', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { headers: { 'content-type': 'video/mp4', 'content-length': '6000000' } }));
  const res = response();
  await handler(request({ method: 'HEAD', url: '/api/web/file/clip.mp4' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.getHeader('content-length'), '6000000');
  assert.equal(res.bytes, 0);
});

test('Web proxy returns JSON 502 for network failures without logging secrets', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('private upstream URL and secret'); });
  const log = t.mock.method(console, 'error', () => {});
  const res = response();
  await handler(request(), res);
  assert.equal(res.statusCode, 502);
  assert.deepEqual(JSON.parse(res.text()), {
    ok: false, error: 'proxy_down', detail: 'Сервер временно недоступен, попробуйте позже.'
  });
  assert.ok(!JSON.stringify(log.mock.calls).includes('private upstream'));
});

test('Web proxy handles upstream streaming failures without writing JSON into an MP4', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error('Stream failed')); }
  })));
  t.mock.method(console, 'error', () => {});
  const res = response();
  await assert.doesNotReject(handler(request(), res));
  assert.equal(res.destroyed, true);
  assert.equal(res.text(), '');
});

test('Web proxy ignores query.path even when it conflicts with the requested route', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'http://92.5.17.199:8091/api/web/status/webTEST');
    return Response.json({ ok: true, status: 'queued' });
  });
  const res = response();
  await handler(request({ path: ['..', 'admin'], url: '/webapi/status/webTEST' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.getHeader('x-webproxy-path'), 'status/webTEST');
});

for (const path of ['config', 'config/', 'config///', '', '/', '//', '///']) {
  test(`Web proxy normalizes URL trailing slashes and defaults an empty path to config: ${JSON.stringify(path)}`, async (t) => {
    t.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(url, 'http://92.5.17.199:8091/api/web/config?check=slash');
      return Response.json({ ok: true });
    });
    const res = response();
    await handler(request({ url: '/webapi/' + path + '?check=slash' }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.getHeader('x-webproxy-path'), 'config');
    assert.equal(JSON.parse(res.text()).ok, true);
  });
}

test('Web API routing does not force trailing slashes before matching functions', async () => {
  const { readFile } = await import('node:fs/promises');
  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(vercel.trailingSlash, false);
});

for (const prefix of ['/webapi/', '/api/web/', '/api/webproxy/']) {
  for (const path of ['submit', 'status/webTEST', 'file/webTEST/1.mp4']) {
    test(`Web proxy routes ${prefix}${path} without req.query and exposes its path`, async (t) => {
      const body = JSON.stringify({ url: 'https://youtu.be/abcdefghijk', website: '', turnstile_token: '' });
      const method = path === 'submit' ? 'POST' : 'GET';
      const search = path.startsWith('file/') ? '?exp=123&sig=a%2Fb%2Bc%3D' : '';
      t.mock.method(globalThis, 'fetch', async (url, opts) => {
        assert.equal(url, 'http://92.5.17.199:8091/api/web/' + path + search);
        assert.equal(opts.method, method);
        assert.equal(opts.headers['x-forwarded-for'], '203.0.113.42');
        if (method === 'POST') assert.equal(opts.body.toString(), body);
        return Response.json({ ok: true });
      });
      const req = request({ url: prefix + path + search, method, body: method === 'POST' ? body : undefined,
        headers: { 'x-forwarded-for': '203.0.113.42', 'content-type': 'application/json' } });
      assert.equal(req.query, undefined);
      const res = response();
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.getHeader('x-webproxy-path'), path);
    });
  }
}

for (const path of ['config', 'submit', 'status/webQUERY', 'file/webQUERY/1']) {
  test(`Web proxy prioritizes query p for ${path} and preserves method/body/query`, async (t) => {
    const method = path === 'submit' ? 'POST' : 'GET';
    const body = JSON.stringify({ url: 'https://youtu.be/abcdefghijk', website: '', turnstile_token: '' });
    const search = '?p=' + encodeURIComponent(path) + (path.startsWith('file/') ? '&exp=123&sig=a%2Fb%2Bc%3D' : '');
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      assert.equal(url, 'http://92.5.17.199:8091/api/web/' + path + search);
      assert.equal(opts.method, method);
      assert.equal(opts.headers['x-forwarded-for'], '203.0.113.42');
      assert.equal(opts.headers.range, 'bytes=0-3');
      if (method === 'POST') {
        assert.equal(opts.body.toString(), body);
        assert.equal(opts.headers['content-type'], 'application/json');
      }
      return new Response('test', { headers: { 'content-type': 'application/octet-stream' } });
    });
    // Deliberately conflict with pathname and req.query.path: URL query p wins.
    const res = response();
    await handler(request({ url: '/api/webproxy' + search, path: ['wrong'], method,
      body: method === 'POST' ? body : undefined,
      headers: { 'x-forwarded-for': '203.0.113.42', 'content-type': 'application/json', range: 'bytes=0-3' }
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.getHeader('x-webproxy-path'), path);
    assert.equal(res.text(), 'test');
  });
}

test('Web proxy query p overrides a nonempty pathname and normalizes trailing slashes', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'http://92.5.17.199:8091/api/web/status/webQUERY?p=status%2FwebQUERY%2F');
    return Response.json({ ok: true });
  });
  const res = response();
  await handler(request({ url: '/webapi/config?p=status%2FwebQUERY%2F' }), res);
  assert.equal(res.getHeader('x-webproxy-path'), 'status/webQUERY');
});

for (const path of ['../admin', 'file/./1', 'file/\\admin']) {
  test(`Web proxy keeps rejecting unsafe query p segments: ${JSON.stringify(path)}`, async (t) => {
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Must not fetch'); });
    const res = response();
    await handler(request({ url: '/api/webproxy/c?p=' + encodeURIComponent(path) }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(fetchMock.mock.calls.length, 0);
  });
}

test('Web proxy reads the backend base from the BACKEND_URL environment variable', async (t) => {
  const previous = process.env.BACKEND_URL;
  process.env.BACKEND_URL = 'http://backend.example:9999/api/web/';
  t.after(() => { if (previous === undefined) delete process.env.BACKEND_URL; else process.env.BACKEND_URL = previous; });
  const { default: envHandler } = await import('../api/webproxy/[...path].js?env-test');
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'http://backend.example:9999/api/web/config');
    return Response.json({ ok: true });
  });
  const res = response();
  await envHandler(request({ url: '/webapi/config' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.text()).ok, true);
});