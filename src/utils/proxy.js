const { Readable } = require('stream');
const { fetchWithTimeout } = require('./http');

const VIDEO_CONNECT_TIMEOUT_MS = 15000;

function encodeProxyData(data) {
  try {
    return Buffer.from(JSON.stringify(data), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  } catch {
    return '';
  }
}

function decodeProxyData(str) {
  if (!str) return null;
  try {
    let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    return JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function buildVideoProxyResponseHeaders(upstreamRes) {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Expose-Headers': '*',
    'Access-Control-Allow-Private-Network': 'true',
    'Cache-Control': 'no-store',
    'Accept-Ranges': upstreamRes.headers.get('accept-ranges') || 'bytes',
    'Content-Type': upstreamRes.headers.get('content-type') || 'video/mp4',
  };
  const contentLength = upstreamRes.headers.get('content-length');
  if (contentLength) headers['Content-Length'] = contentLength;
  const contentRange = upstreamRes.headers.get('content-range');
  if (contentRange) headers['Content-Range'] = contentRange;
  return headers;
}

async function fetchVideoUpstream(url, headers = {}, method = 'GET', rangeHeader = null) {
  const fetchHeaders = {
    'Accept-Encoding': 'identity',
    ...headers,
  };
  if (rangeHeader) {
    fetchHeaders.Range = rangeHeader;
  }

  const controller = new AbortController();
  const connectTimer = setTimeout(() => {
    controller.abort(new Error(`Video upstream connection timed out after ${VIDEO_CONNECT_TIMEOUT_MS}ms`));
  }, VIDEO_CONNECT_TIMEOUT_MS);

  const fetchOpts = {
    method: method === 'HEAD' ? 'HEAD' : 'GET',
    headers: fetchHeaders,
    cache: 'no-store',
    signal: controller.signal,
  };
  if (typeof WebSocketPair !== 'undefined') {
    fetchOpts.cf = { cacheTtl: -1, cacheEverything: false };
  }

  try {
    const upstreamRes = await fetch(url, fetchOpts);
    clearTimeout(connectTimer);
    return upstreamRes;
  } catch (err) {
    clearTimeout(connectTimer);
    throw err;
  }
}

async function handleVideoProxy(req, res) {
  try {
    const data = decodeProxyData(req.query.d);
    if (!data || !data.url) {
      return res.status(400).send('Invalid video proxy data');
    }

    const upstreamRes = await fetchVideoUpstream(
      data.url,
      data.headers || {},
      req.method,
      req.headers.range || null
    );

    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      return res.status(upstreamRes.status).send(`Upstream video HTTP ${upstreamRes.status}`);
    }

    const respHeaders = buildVideoProxyResponseHeaders(upstreamRes);
    res.status(upstreamRes.status);
    for (const [k, v] of Object.entries(respHeaders)) {
      res.setHeader(k, v);
    }

    if (req.method === 'HEAD' || !upstreamRes.body) {
      return res.end();
    }

    const nodeStream = Readable.fromWeb(upstreamRes.body);
    req.on('close', () => {
      if (!nodeStream.destroyed) nodeStream.destroy();
    });
    nodeStream.on('error', () => {
      if (!res.headersSent) res.status(502);
      res.end();
    });
    return nodeStream.pipe(res);
  } catch (err) {
    console.error('[Proxy Video Error]', err.message);
    if (!res.headersSent) {
      return res.status(502).send(err.message);
    }
    return res.end();
  }
}

async function handleVideoProxyWeb(request) {
  try {
    const urlObj = new URL(request.url);
    const data = decodeProxyData(urlObj.searchParams.get('d'));
    if (!data || !data.url) {
      return new Response('Invalid video proxy data', { status: 400 });
    }

    const upstreamRes = await fetchVideoUpstream(
      data.url,
      data.headers || {},
      request.method,
      request.headers.get('range')
    );

    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      return new Response(`Upstream video HTTP ${upstreamRes.status}`, { status: upstreamRes.status });
    }

    const respHeaders = buildVideoProxyResponseHeaders(upstreamRes);
    return new Response(request.method === 'HEAD' ? null : upstreamRes.body, {
      status: upstreamRes.status,
      headers: respHeaders,
    });
  } catch (err) {
    return new Response(err.message, { status: 502 });
  }
}

function parseSubtitleParams(urlParam, headersParam, dParam) {
  let targetUrl = null;
  let headers = {};

  if (urlParam) {
    targetUrl = decodeURIComponent(urlParam);
    if (headersParam) {
      try {
        headers = JSON.parse(decodeURIComponent(headersParam));
      } catch {
        headers = {};
      }
    }
  } else if (dParam) {
    const data = decodeProxyData(dParam);
    if (data?.url) {
      targetUrl = data.url;
      headers = data.headers || {};
    }
  }

  if (!headers['User-Agent']) {
    headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  }
  return { targetUrl, headers };
}

function convertSrtToWebVtt(subText) {
  const clean = String(subText || '').replace(/^\uFEFF/, '').trimStart();
  if (clean.startsWith('WEBVTT')) return clean;
  return 'WEBVTT\n\n' + clean.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

async function handleSubtitleProxy(req, res) {
  try {
    const { targetUrl, headers } = parseSubtitleParams(req.query.url, req.query.headers, req.query.d);
    if (!targetUrl) {
      return res.status(400).send('Invalid subtitle proxy data');
    }

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Expose-Headers', '*');
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');

    if (req.method === 'HEAD') {
      return res.status(200).end();
    }

    const upstreamRes = await fetchWithTimeout(targetUrl, { headers }, 10000);
    if (!upstreamRes.ok) {
      return res.status(upstreamRes.status).send(`Upstream subtitle HTTP ${upstreamRes.status}`);
    }

    const vtt = convertSrtToWebVtt(await upstreamRes.text());
    return res.send(vtt);
  } catch (err) {
    return res.status(500).send(err.message);
  }
}

async function handleSubtitleProxyWeb(request) {
  try {
    const urlObj = new URL(request.url);
    const { targetUrl, headers } = parseSubtitleParams(
      urlObj.searchParams.get('url'),
      urlObj.searchParams.get('headers'),
      urlObj.searchParams.get('d')
    );

    if (!targetUrl) {
      return new Response('Invalid subtitle proxy data', { status: 400 });
    }

    const commonHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Expose-Headers': '*',
      'Content-Type': 'text/vtt; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    };

    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers: commonHeaders });
    }

    const upstreamRes = await fetchWithTimeout(targetUrl, { headers }, 10000);
    if (!upstreamRes.ok) {
      return new Response(`Upstream subtitle HTTP ${upstreamRes.status}`, { status: upstreamRes.status });
    }

    const vtt = convertSrtToWebVtt(await upstreamRes.text());
    return new Response(vtt, { status: 200, headers: commonHeaders });
  } catch (err) {
    return new Response(err.message, { status: 500 });
  }
}

module.exports = {
  encodeProxyData,
  decodeProxyData,
  handleVideoProxy,
  handleVideoProxyWeb,
  handleSubtitleProxy,
  handleSubtitleProxyWeb,
};
