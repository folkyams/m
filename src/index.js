const { decodeConfig, DEFAULT_CONFIG } = require('./config');
const { encodeCompactConfig } = require('./configHelper');
const { createManifest } = require('./manifest');
const { resolveMedia, safeDecode } = require('./resolver');
const { aggregateStreams, debugAggregateStreams } = require('./providers');
const { handleVideoProxyWeb, handleSubtitleProxyWeb } = require('./utils/proxy');
const { CONFIGURE_HTML } = require('./views/configureHtml');
const { LOGO_CLEAR_BASE64 } = require('./assets/logoData');

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="28" fill="#000000"/>
  <rect x="6" y="6" width="116" height="116" rx="24" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="2"/>
  <polygon points="48,36 96,64 48,92" fill="#ffffff"/>
</svg>`;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': '*',
  'Access-Control-Allow-Private-Network': 'true',
};

function jsonResponse(data, headers = {}, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

function htmlResponse(html, headers = {}) {
  return new Response(html, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      ...headers,
    },
  });
}

export default {
  async fetch(request, _env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const effectiveOrigin = url.origin;
    const externalProxyBase = _env?.PROXY_BASE ? String(_env.PROXY_BASE).trim().replace(/\/+$/, '') : null;
    const rawSegments = url.pathname.split('/').filter(Boolean);
    const segments = rawSegments.map(safeDecode);

    if (segments.length === 0) {
      return Response.redirect(`${effectiveOrigin}/configure`, 302);
    }

    if (segments.length === 1 && segments[0] === 'health') {
      return jsonResponse({ status: 'ok', service: 'nuvibox' }, { 'Cache-Control': 'no-store' });
    }

    if (segments.length === 1 && (segments[0] === 'mblogo_clear.png' || segments[0] === 'logo.png')) {
      return new Response(Buffer.from(LOGO_CLEAR_BASE64, 'base64'), {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=2592000',
        },
      });
    }

    if (segments.length === 1 && segments[0] === 'icon.svg') {
      return new Response(ICON_SVG, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=2592000',
        },
      });
    }

    // Proxy endpoints
    if (segments[0] === 'sub-proxy' || (segments[0] === 'proxy' && segments[1] && segments[1].startsWith('sub'))) {
      return handleSubtitleProxyWeb(request);
    }
    if (segments.length === 2 && segments[0] === 'proxy' && segments[1] === 'video') {
      return handleVideoProxyWeb(request);
    }

    // Manifest endpoints
    if (segments.length === 1 && segments[0] === 'manifest.json') {
      return jsonResponse(createManifest(DEFAULT_CONFIG, effectiveOrigin), {
        'Cache-Control': 'public, max-age=86400, s-maxage=86400',
      });
    }
    if (segments.length === 3 && segments[0] === 'c' && segments[2] === 'manifest.json') {
      const config = decodeConfig(segments[1]);
      return jsonResponse(createManifest(config, effectiveOrigin), {
        'Cache-Control': 'public, max-age=86400, s-maxage=86400',
      });
    }
    if (segments.length === 2 && segments[1] === 'manifest.json') {
      const config = decodeConfig(segments[0]);
      return jsonResponse(createManifest(config, effectiveOrigin), {
        'Cache-Control': 'public, max-age=86400, s-maxage=86400',
      });
    }

    // Configure endpoints
    if (segments.length === 1 && segments[0] === 'configure') {
      const html = CONFIGURE_HTML.replace('/*__INITIAL_CONFIG__*/ null', JSON.stringify(DEFAULT_CONFIG));
      return htmlResponse(html, { 'Cache-Control': 'no-cache, no-store, must-revalidate' });
    }
    if (segments.length === 3 && segments[0] === 'c' && segments[2] === 'configure') {
      const config = decodeConfig(segments[1]);
      const html = CONFIGURE_HTML.replace('/*__INITIAL_CONFIG__*/ null', JSON.stringify(config));
      return htmlResponse(html, { 'Cache-Control': 'no-cache, no-store, must-revalidate' });
    }
    if (segments.length === 2 && segments[1] === 'configure') {
      const config = decodeConfig(segments[0]);
      const html = CONFIGURE_HTML.replace('/*__INITIAL_CONFIG__*/ null', JSON.stringify(config));
      return htmlResponse(html, { 'Cache-Control': 'no-cache, no-store, must-revalidate' });
    }

    // Debug endpoints
    let isDebug = false;
    let config = DEFAULT_CONFIG;
    let streamType = null;
    let rawId = null;

    if (segments.length === 3 && segments[0] === 'debug') {
      isDebug = true;
      streamType = segments[1];
      rawId = segments[2];
    } else if (segments.length === 5 && segments[0] === 'c' && segments[2] === 'debug') {
      isDebug = true;
      config = decodeConfig(segments[1]);
      streamType = segments[3];
      rawId = segments[4];
    } else if (segments.length === 4 && segments[1] === 'debug') {
      isDebug = true;
      config = decodeConfig(segments[0]);
      streamType = segments[2];
      rawId = segments[3];
    }

    if (isDebug && streamType && rawId) {
      const t0 = Date.now();
      if (rawId.endsWith('.json')) rawId = rawId.slice(0, -5);
      rawId = safeDecode(rawId);

      if (!rawId.startsWith('tt')) {
        return jsonResponse({ error: `Only IMDb (tt) IDs are supported. Received: ${rawId}` }, { 'Cache-Control': 'no-store' }, 400);
      }

      try {
        const mediaInfo = await resolveMedia(streamType, rawId);
        if (!mediaInfo) {
          return jsonResponse({ error: `Failed to resolve media info for ${rawId}` }, { 'Cache-Control': 'no-store' }, 404);
        }
        const debugResult = await debugAggregateStreams({
          mediaInfo,
          config,
          proxyBase: externalProxyBase,
          originBase: effectiveOrigin,
          videoProxyBase: externalProxyBase,
          subProxyBase: effectiveOrigin,
        });
        return jsonResponse({
          resolvedMedia: mediaInfo,
          streams: debugResult.streams,
          totalStreams: debugResult.totalStreams,
          rawCount: debugResult.rawCount,
          trace: debugResult.trace,
          totalTimeMs: Date.now() - t0,
        }, { 'Cache-Control': 'no-store' });
      } catch (err) {
        return jsonResponse({ error: err.message || String(err) }, { 'Cache-Control': 'no-store' }, 500);
      }
    }

    // Stream endpoints
    let isStream = false;
    if (segments.length === 3 && segments[0] === 'stream') {
      isStream = true;
      streamType = segments[1];
      rawId = segments[2];
    } else if (segments.length === 5 && segments[0] === 'c' && segments[2] === 'stream') {
      isStream = true;
      config = decodeConfig(segments[1]);
      streamType = segments[3];
      rawId = segments[4];
    } else if (segments.length === 4 && segments[1] === 'stream') {
      isStream = true;
      config = decodeConfig(segments[0]);
      streamType = segments[2];
      rawId = segments[3];
    }

    if (isStream && streamType && rawId) {
      if (rawId.endsWith('.json')) rawId = rawId.slice(0, -5);
      rawId = safeDecode(rawId);

      if (!rawId.startsWith('tt')) {
        return jsonResponse({ streams: [] }, { 'Cache-Control': 'no-store' });
      }

      const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
      const canonicalConfigStr = config ? encodeCompactConfig(config) : '';
      const cacheKey = new Request(
        `https://internal-nuvibox-edge/v4/stream/${streamType}/${encodeURIComponent(rawId)}?origin=${encodeURIComponent(effectiveOrigin)}&vp=${encodeURIComponent(externalProxyBase || 'direct')}${canonicalConfigStr ? `&c=${encodeURIComponent(canonicalConfigStr)}` : ''}`
      );

      if (cache && request.method === 'GET') {
        try {
          const cached = await cache.match(cacheKey);
          if (cached) return cached;
        } catch {}
      }

      try {
        const mediaInfo = await resolveMedia(streamType, rawId);
        if (!mediaInfo) {
          return jsonResponse({ streams: [] }, { 'Cache-Control': 'public, max-age=300' });
        }

        const streams = await aggregateStreams({
          mediaInfo,
          config,
          proxyBase: externalProxyBase,
          originBase: effectiveOrigin,
          videoProxyBase: externalProxyBase,
          subProxyBase: effectiveOrigin,
        });

        const response = jsonResponse({ streams }, {
          'Cache-Control': streams.length > 0
            ? 'public, max-age=300, s-maxage=3600, stale-while-revalidate=600'
            : 'public, max-age=300',
        });

        if (cache && ctx && typeof ctx.waitUntil === 'function' && streams.length > 0) {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        }

        return response;
      } catch (err) {
        console.error('[Nuvibox Stream Error]:', err);
        return jsonResponse({ streams: [] }, { 'Cache-Control': 'public, max-age=120' });
      }
    }

    // Subtitles endpoints
    let isSubtitles = false;
    if (segments.length >= 3 && segments[0] === 'subtitles') {
      isSubtitles = true;
      streamType = segments[1];
      rawId = segments[2];
    } else if (segments.length >= 5 && segments[0] === 'c' && segments[2] === 'subtitles') {
      isSubtitles = true;
      config = decodeConfig(segments[1]);
      streamType = segments[3];
      rawId = segments[4];
    } else if (segments.length >= 4 && segments[1] === 'subtitles') {
      isSubtitles = true;
      config = decodeConfig(segments[0]);
      streamType = segments[2];
      rawId = segments[3];
    }

    if (isSubtitles && streamType && rawId) {
      if (rawId.endsWith('.json')) rawId = rawId.slice(0, -5);
      rawId = safeDecode(rawId);

      if (!rawId.startsWith('tt')) {
        return jsonResponse({ subtitles: [] }, { 'Cache-Control': 'no-store' });
      }

      try {
        const mediaInfo = await resolveMedia(streamType, rawId);
        if (!mediaInfo) {
          return jsonResponse({ subtitles: [] }, { 'Cache-Control': 'no-store' });
        }
        const streams = await aggregateStreams({
          mediaInfo,
          config,
          proxyBase: externalProxyBase,
          originBase: effectiveOrigin,
          videoProxyBase: externalProxyBase,
          subProxyBase: effectiveOrigin,
        });

        const subtitles = [];
        const seen = new Set();
        for (const s of streams) {
          for (const sub of (s.subtitles || [])) {
            if (sub?.url && !seen.has(sub.url)) {
              seen.add(sub.url);
              subtitles.push(sub);
            }
          }
        }
        return jsonResponse({ subtitles }, { 'Cache-Control': 'public, max-age=900, s-maxage=900' });
      } catch {
        return jsonResponse({ subtitles: [] }, { 'Cache-Control': 'public, max-age=120' });
      }
    }

    return new Response('Not Found', { status: 404, headers: CORS_HEADERS });
  },
};
