import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const config = { api: { bodyParser: false, responseLimit: false } };
export const maxDuration = 60;

 // Backend address comes from the environment; the fallback keeps local runs
// and tests working without a deployment variable.
const BACKEND = (process.env.BACKEND_URL || 'http://92.5.17.199:8091/api/web/')
  .replace(/\/+$/, '') + '/';

export default async function handler(req, res) {
  const controller = new AbortController();
  // Leave time to return a JSON error before the function's execution deadline.
  const timeout = setTimeout(() => controller.abort(), 55000);
  const onClose = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.once('close', onClose);

  try {
    const u = new URL(req.url, 'http://x');
    let p = u.searchParams.get('p') || '';
    if (!p) {
      p = u.pathname
        .replace(/^\/webapi\//, '')
        .replace(/^\/api\/web\//, '')
        .replace(/^\/api\/webproxy\//, '');
    }
    p = (p || '').replace(/\/+$/, '');
    if (!p) p = 'config';
    const segments = p.split('/').filter(Boolean);
    if (segments.some((part) => part === '.' || part === '..' || part.includes('\\'))) {
      res.statusCode = 400;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: false, detail: 'Invalid API path' }));
      return;
    }
    const target = BACKEND + segments.map(encodeURIComponent).join('/') + u.search;
    // Trust Vercel's forwarded client address; never substitute the function's IP.
    const headers = { 'x-forwarded-for': req.headers['x-forwarded-for'] || '' };
    for (const name of ['range', 'if-range']) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }
    const opts = { method: req.method, headers, signal: controller.signal };
    if (req.method === 'POST') {
      // bodyParser:false keeps the request stream intact. The fallback also
      // supports the standalone runtime if it has already populated req.body.
      if (req.body !== undefined) {
        opts.body = Buffer.isBuffer(req.body) || typeof req.body === 'string'
          ? req.body : JSON.stringify(req.body);
      } else {
        const chunks = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        opts.body = Buffer.concat(chunks);
      }
      if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    }
    const upstream = await fetch(target, opts);
    res.statusCode = upstream.status;
    res.setHeader('x-webproxy-path', p);
    for (const name of ['content-type', 'content-disposition', 'cache-control', 'accept-ranges', 'content-range']) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    // Fetch may decompress responses, so never copy an encoded content-length.
    const length = upstream.headers.get('content-length');
    if (length && !upstream.headers.get('content-encoding')) res.setHeader('content-length', length);
    if (upstream.body && req.method !== 'HEAD') {
      await pipeline(Readable.fromWeb(upstream.body), res);
    } else {
      await upstream.body?.cancel();
      res.end();
    }
  } catch (error) {
    // Do not log signed download URLs, tokens, POST bodies or visitor IPs.
    console.error('Web proxy upstream failure', { name: error.name, code: error.cause?.code });
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) res.destroy();
      return;
    }
    res.statusCode = 502;
    res.removeHeader('content-length');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: false, error: 'proxy_down', detail: 'Сервер временно недоступен, попробуйте позже.' }));
  } finally {
    clearTimeout(timeout);
    res.off('close', onClose);
  }
}
