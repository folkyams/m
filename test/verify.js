const assert = require('assert');
const { app } = require('../server');
const { encodeCompactConfig, decodeCompactConfig, DEFAULT_CONFIG } = require('../src/config');
const { createManifest } = require('../src/manifest');
const { formatMovieBoxStream } = require('../src/utils/formatter');

async function run() {
  console.log('==============================================');
  console.log('        Nuvibox Stremio Addon Test Suite      ');
  console.log('==============================================');

  // 1. Config round-trip
  console.log('\n[Test 1] Config encoding/decoding...');
  assert.strictEqual(encodeCompactConfig(DEFAULT_CONFIG), '', 'Default config must encode to empty string');
  const custom = decodeCompactConfig('subs=eng,spa|qualities=1080p,720p,480p|langs=english,hindi|sort=quality_desc|timeout=20');
  assert.deepStrictEqual(custom.subs, ['eng', 'spa']);
  assert.deepStrictEqual(custom.qualities, ['1080p', '720p', '480p']);
  assert.deepStrictEqual(custom.languages, ['english', 'hindi']);
  assert.strictEqual(custom.sort, 'quality_desc');
  assert.strictEqual(custom.timeout, 20);
  const reEncoded = encodeCompactConfig(custom);
  assert(reEncoded.includes('langs=english,hindi'));
  assert(reEncoded.includes('qualities=1080p,480p,720p'));
  console.log('✓ Config encoding/decoding passed');

  // 2. Manifest validation
  console.log('\n[Test 2] Manifest validation...');
  const manifest = createManifest(DEFAULT_CONFIG, 'https://nuvibox.example.com');
  assert.strictEqual(manifest.id, 'community.nuvibox.addon');
  assert.strictEqual(manifest.name, 'Nuvibox');
  assert.strictEqual(manifest.logo, 'https://nuvibox.example.com/mblogo_clear.png');
  assert.deepStrictEqual(manifest.types, ['movie', 'series']);
  assert.deepStrictEqual(manifest.idPrefixes, ['tt']);
  console.log('✓ Manifest validation passed');

  // 3. 2-line stream formatting
  console.log('\n[Test 3] 2-line Nuvibox multi-language formatting...');
  const formatted = formatMovieBoxStream(
    {
      streamUrl: 'https://cdn.example.com/twd.mp4',
      audioLanguage: 'English',
      quality: '1080p',
      bandwidth: 1270000,
      sizeBytes: 600 * 1024 * 1024,
      subtitles: [
        { url: 'https://cdn.example.com/ar.srt', lang: 'ar', label: 'اَلْعَرَبِيَّةُ' },
        { url: 'https://cdn.example.com/bn.srt', lang: 'bn', label: 'বাংলা' },
        { url: 'https://cdn.example.com/en.srt', lang: 'en', label: 'English' },
      ],
      headers: { Referer: 'https://123moviesfree.club/' },
    },
    {
      title: 'The Walking Dead',
      mediaType: 'series',
      season: 1,
      episode: 1,
    },
    { proxyBase: 'https://nuvibox.example.com', subs: ['eng'] }
  );
  assert.strictEqual(formatted.name, 'The Walking Dead S1-E1 • 1080p HD • English');
  assert.strictEqual(formatted.subtitles.length, 1, 'Only English subtitle must be kept when subs=["eng"]');
  assert.strictEqual(formatted.subtitles[0].lang, 'eng');
  assert.strictEqual(formatted.subtitles[0].label, 'English');
  assert.strictEqual(formatted.subtitles[0].default, true);
  const lines = formatted.title.split('\n');
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0], '1080p HD • English • Sub: Eng');
  assert.strictEqual(lines[1], '1.27mbps • 600MB • Nuvibox');
  assert(formatted.url.startsWith('https://nuvibox.example.com/proxy/video?d='));
  assert(formatted.subtitles[0].url.startsWith('https://nuvibox.example.com/sub-proxy/sub.vtt?'));

  const directFormatted = formatMovieBoxStream(
    {
      streamUrl: 'https://cdn.example.com/twd.mp4',
      audioLanguage: 'English',
      quality: '1080p',
      subtitles: [{ url: 'https://cdn.example.com/en.srt', lang: 'en', label: 'English' }],
      headers: { Referer: 'https://123moviesfree.club/', Origin: 'https://123moviesfree.club' },
    },
    { title: 'The Walking Dead', mediaType: 'series', season: 1, episode: 1 },
    { videoProxyBase: null, subProxyBase: 'https://nuvibox.example.com', subs: ['eng'] }
  );
  assert.strictEqual(directFormatted.url, 'https://cdn.example.com/twd.mp4');
  assert.strictEqual(directFormatted.behaviorHints.proxyHeaders.request.Referer, 'https://123moviesfree.club/');
  assert(directFormatted.subtitles[0].url.startsWith('https://nuvibox.example.com/sub-proxy/sub.vtt?'));
  console.log('✓ 2-line Nuvibox formatting passed');

  // 4. Live HTTP integration (configure, logo, manifest, TV series, movie, /proxy/video Range, /sub-proxy)
  const srv = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${srv.address().port}`;

  try {
    console.log('\n[Test 4] Configure UI, Logo, Health & Manifest HTTP routes...');
    const cfgHtml = await (await fetch(`${base}/configure`)).text();
    assert(cfgHtml.includes('Nuvibox'), '/configure must render Nuvibox UI');
    assert(cfgHtml.includes('/mblogo_clear.png'), '/configure must render mblogo_clear.png');
    assert(cfgHtml.includes('id="audioLangsGroup"'), '/configure must render audio languages');
    assert(cfgHtml.includes('Nuvibox is under maintenance.'), '/configure must render maintenance notice');

    const logoRes = await fetch(`${base}/mblogo_clear.png`);
    assert.strictEqual(logoRes.status, 200);
    assert((logoRes.headers.get('content-type') || '').includes('image/png'), '/mblogo_clear.png must return image/png');
    const logoBytes = await logoRes.arrayBuffer();
    assert(logoBytes.byteLength > 1000, '/mblogo_clear.png must be non-empty');

    const healthJson = await (await fetch(`${base}/health`)).json();
    assert.strictEqual(healthJson.service, 'nuvibox');

    const mRes = await fetch(`${base}/manifest.json`);
    assert.strictEqual(mRes.status, 200);
    const mJson = await mRes.json();
    assert.strictEqual(mJson.name, 'Nuvibox');
    console.log('✓ Configure UI, Logo, Health & Manifest HTTP routes passed');

    console.log('\n[Test 5] Maintenance mode returns empty streams & subtitles cleanly...');
    const bbRes = await fetch(`${base}/stream/series/tt0903747:1:1.json`);
    assert.strictEqual(bbRes.status, 200);
    const bbJson = await bbRes.json();
    assert.deepStrictEqual(bbJson.streams, [], 'Maintenance mode must return empty streams array');

    const incRes = await fetch(`${base}/stream/movie/tt1375666.json`);
    assert.strictEqual(incRes.status, 200);
    const incJson = await incRes.json();
    assert.deepStrictEqual(incJson.streams, [], 'Maintenance mode must return empty streams array for movies');

    const subEndpointRes = await fetch(`${base}/subtitles/series/tt0903747:1:1.json`);
    assert.strictEqual(subEndpointRes.status, 200);
    const subEndpointJson = await subEndpointRes.json();
    assert.deepStrictEqual(subEndpointJson.subtitles, [], 'Subtitles endpoint must return empty array');

    const debugRes = await fetch(`${base}/debug/series/tt0903747:1:1`);
    assert.strictEqual(debugRes.status, 200);
    const debugJson = await debugRes.json();
    assert(debugJson.resolvedMedia?.title === 'Breaking Bad', 'Debug endpoint must resolve title');
    assert.strictEqual(debugJson.totalStreams, 0, 'Debug endpoint must report 0 streams');
    console.log('✓ Maintenance mode stream, subtitle, and debug checks passed');
  } finally {
    srv.close();
  }

  console.log('\n==============================================');
  console.log('      ALL NUVIBOX TESTS PASSED!               ');
  console.log('==============================================');
}

run().catch(err => {
  console.error('\nTest failed:', err);
  process.exit(1);
});
