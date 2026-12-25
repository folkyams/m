const express = require('express');
const fs = require('fs');
const path = require('path');

const { decodeConfig, DEFAULT_CONFIG } = require('./src/config');
const { createManifest } = require('./src/manifest');
const { resolveMedia, safeDecode } = require('./src/resolver');
const { aggregateStreams, debugAggregateStreams } = require('./src/providers');
const { handleVideoProxy, handleSubtitleProxy } = require('./src/utils/proxy');

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="28" fill="#000000"/>
  <rect x="6" y="6" width="116" height="116" rx="24" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="2"/>
  <polygon points="48,36 96,64 48,92" fill="#ffffff"/>
</svg>`;

const LOGO_PATH = path.join(__dirname, 'src', 'assets', 'mblogo_clear.png');

function getRequestOrigin(req) {
  const protoHeader = req.get('x-forwarded-proto');
  const hostHeader = req.get('x-forwarded-host');
  const proto = protoHeader ? protoHeader.split(',')[0].trim() : req.protocol;
  const host = hostHeader ? hostHeader.split(',')[0].trim() : req.get('host');
  return `${proto}://${host}`;
}

let CONFIGURE_HTML = '';
try {
  CONFIGURE_HTML = require('./src/views/configureHtml').CONFIGURE_HTML;
} catch {}

function getConfigureHtml() {
  try {
    return fs.readFileSync(path.join(__dirname, 'src', 'views', 'configure.html'), 'utf8');
  } catch {
    return CONFIGURE_HTML;
  }
}

const app = express();
app.set('trust proxy', true);
const PORT = process.env.PORT || 7000;

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, HEAD');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Expose-Headers', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/', (req, res) => res.redirect('/configure'));

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'nuvibox', uptime: Math.round(process.uptime()) });
});

app.get(['/mblogo_clear.png', '/logo.png'], (req, res) => {
  if (!fs.existsSync(LOGO_PATH)) {
    return res.status(404).send('Logo not found');
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=2592000');
  return res.sendFile(LOGO_PATH);
});

app.get('/icon.svg', (req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=2592000');
  res.send(ICON_SVG);
});

app.get('/manifest.json', (req, res) => {
  const origin = getRequestOrigin(req);
  res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
  res.json(createManifest(DEFAULT_CONFIG, origin));
});

app.get(['/c/:config/manifest.json', '/:config/manifest.json'], (req, res) => {
  const config = decodeConfig(req.params.config);
  const origin = getRequestOrigin(req);
  res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
  res.json(createManifest(config, origin));
});

app.get('/configure', (req, res) => {
  const html = getConfigureHtml().replace('/*__INITIAL_CONFIG__*/ null', JSON.stringify(DEFAULT_CONFIG));
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(html);
});

app.get(['/c/:config/configure', '/:config/configure'], (req, res) => {
  const config = decodeConfig(req.params.config);
  const html = getConfigureHtml().replace('/*__INITIAL_CONFIG__*/ null', JSON.stringify(config));
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(html);
});

app.get('/proxy/video', handleVideoProxy);
app.get(['/proxy/sub', '/proxy/sub*', '/sub-proxy', '/sub-proxy*'], handleSubtitleProxy);

async function handleStream(req, res, config) {
  const type = req.params.type;
  let rawId = safeDecode(req.params.id || '');
  if (rawId.endsWith('.json')) rawId = rawId.slice(0, -5);

  if (!rawId || !rawId.startsWith('tt')) {
    return res.json({ streams: [] });
  }

  try {
    const origin = getRequestOrigin(req);
    const proxyBase = process.env.PROXY_BASE || origin;
    const mediaInfo = await resolveMedia(type, rawId);
    if (!mediaInfo) {
      return res.json({ streams: [] });
    }

    const streams = await aggregateStreams({ mediaInfo, config, proxyBase, originBase: origin });
    res.setHeader(
      'Cache-Control',
      streams.length > 0 ? 'public, max-age=300, s-maxage=3600, stale-while-revalidate=600' : 'public, max-age=300'
    );
    return res.json({ streams });
  } catch (err) {
    console.error('[Nuvibox Stream Error]:', err);
    return res.json({ streams: [] });
  }
}

async function handleSubtitles(req, res, config) {
  const type = req.params.type;
  let rawId = safeDecode(req.params.id || '');
  if (rawId.endsWith('.json')) rawId = rawId.slice(0, -5);

  if (!rawId || !rawId.startsWith('tt')) {
    return res.json({ subtitles: [] });
  }

  try {
    const origin = getRequestOrigin(req);
    const proxyBase = process.env.PROXY_BASE || origin;
    const mediaInfo = await resolveMedia(type, rawId);
    if (!mediaInfo) {
      return res.json({ subtitles: [] });
    }

    const streams = await aggregateStreams({ mediaInfo, config, proxyBase, originBase: origin });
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
    return res.json({ subtitles });
  } catch {
    return res.json({ subtitles: [] });
  }
}

async function handleDebug(req, res, config) {
  const t0 = Date.now();
  const type = req.params.type;
  let rawId = safeDecode(req.params.id || '');
  if (rawId.endsWith('.json')) rawId = rawId.slice(0, -5);

  if (!rawId || !rawId.startsWith('tt')) {
    return res.status(400).json({ error: `Only IMDb (tt) IDs are supported. Received: ${rawId}` });
  }

  try {
    const origin = getRequestOrigin(req);
    const proxyBase = process.env.PROXY_BASE || origin;
    const mediaInfo = await resolveMedia(type, rawId);
    if (!mediaInfo) {
      return res.status(404).json({ error: `Failed to resolve media info for ${rawId}` });
    }
    const debugResult = await debugAggregateStreams({ mediaInfo, config, proxyBase, originBase: origin });
    return res.json({
      resolvedMedia: mediaInfo,
      streams: debugResult.streams,
      totalStreams: debugResult.totalStreams,
      rawCount: debugResult.rawCount,
      trace: debugResult.trace,
      totalTimeMs: Date.now() - t0,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || String(err) });
  }
}

app.get('/stream/:type/:id', (req, res) => handleStream(req, res, DEFAULT_CONFIG));
app.get(['/c/:config/stream/:type/:id', '/:config/stream/:type/:id'], (req, res) => {
  handleStream(req, res, decodeConfig(req.params.config));
});

app.get(['/subtitles/:type/:id', '/subtitles/:type/:id/:extra'], (req, res) => handleSubtitles(req, res, DEFAULT_CONFIG));
app.get([
  '/c/:config/subtitles/:type/:id',
  '/c/:config/subtitles/:type/:id/:extra',
  '/:config/subtitles/:type/:id',
  '/:config/subtitles/:type/:id/:extra',
], (req, res) => {
  handleSubtitles(req, res, decodeConfig(req.params.config));
});

app.get('/debug/:type/:id', (req, res) => handleDebug(req, res, DEFAULT_CONFIG));
app.get(['/c/:config/debug/:type/:id', '/:config/debug/:type/:id'], (req, res) => {
  handleDebug(req, res, decodeConfig(req.params.config));
});

let server = null;
if (require.main === module) {
  server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nuvibox Addon Server running at http://127.0.0.1:${PORT}/configure`);
  });
}

module.exports = app;
module.exports.app = app;
module.exports.server = server;
