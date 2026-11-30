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

  // 3. 3-line stream formatting
  console.log('\n[Test 3] 3-line Nuvibox multi-language formatting...');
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
  assert.strictEqual(formatted.name, 'The Walking Dead Season 1 Episode 1 • 1080p HD • English');
  assert.strictEqual(formatted.subtitles.length, 1, 'Only English subtitle must be kept when subs=["eng"]');
  assert.strictEqual(formatted.subtitles[0].lang, 'eng');
  assert.strictEqual(formatted.subtitles[0].label, 'English');
  assert.strictEqual(formatted.subtitles[0].default, true);
  const lines = formatted.title.split('\n');
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[0], 'Nuvibox');
  assert.strictEqual(lines[1], '1080p HD • English • Sub: Eng');
  assert.strictEqual(lines[2], '1.27mbps • 600MB • Nuvibox');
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
  console.log('✓ 3-line Nuvibox formatting passed');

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

    console.log('\n[Test 5] Live TV Series (The Walking Dead S1E1 & S2E1) + /proxy/video Range + /sub-proxy...');
    const twdRes = await fetch(`${base}/stream/series/tt1520211:1:1.json`);
    assert.strictEqual(twdRes.status, 200);
    const twdJson = await twdRes.json();
    assert(Array.isArray(twdJson.streams) && twdJson.streams.length > 0, 'Must return TWD S1E1 streams');
    assert(twdJson.streams[0].name.startsWith('The Walking Dead'), 'Stream name must start with item title');
    assert(twdJson.streams[0].title.startsWith('Nuvibox\n'), 'Stream title line 1 must be Nuvibox');
    assert(twdJson.streams[0].title.includes('• Nuvibox'), 'Stream title must end with Nuvibox');

    const playable = twdJson.streams.find(s => s.url && s.url.includes('/proxy/video?d='));
    assert(playable, 'Must include /proxy/video URL');
    assert(playable.subtitles.length > 0, 'TWD stream must include English subtitles');
    assert(playable.subtitles.every(s => s.lang === 'eng' && /english/i.test(s.label)), 'Default subs=["eng"] must only include English subtitles (never Arabic/other)');
    assert.strictEqual(playable.subtitles[0].default, true, 'First preferred subtitle must be marked default');

    const rangeRes = await fetch(playable.url, { headers: { Range: 'bytes=0-1023' } });
    assert(rangeRes.status === 206 || rangeRes.status === 200, `Expected 206/200, got ${rangeRes.status}`);
    const buf = await rangeRes.arrayBuffer();
    assert.strictEqual(buf.byteLength, 1024, 'Must stream exact 1024 bytes');

    if (playable.subtitles.length > 0) {
      const subRes = await fetch(playable.subtitles[0].url);
      assert.strictEqual(subRes.status, 200);
      const subTxt = await subRes.text();
      assert(subTxt.startsWith('WEBVTT'), 'Subtitle proxy must output WEBVTT');
    }

    const twdS2Res = await fetch(`${base}/stream/series/tt1520211:2:1.json`);
    assert.strictEqual(twdS2Res.status, 200);
    const twdS2Json = await twdS2Res.json();
    assert(twdS2Json.streams.length > 0, 'Must return TWD S2E1 streams');

    const subEndpointRes = await fetch(`${base}/subtitles/series/tt1520211:1:1.json`);
    assert.strictEqual(subEndpointRes.status, 200);
    const subEndpointJson = await subEndpointRes.json();
    assert(Array.isArray(subEndpointJson.subtitles), 'Subtitles endpoint must return subtitles array');

    const debugRes = await fetch(`${base}/debug/series/tt1520211:1:1`);
    assert.strictEqual(debugRes.status, 200);
    const debugJson = await debugRes.json();
    assert(debugJson.resolvedMedia?.title === 'The Walking Dead', 'Debug endpoint must resolve title');
    console.log(`✓ Live TV Series passed (S1E1: ${twdJson.streams.length}, S2E1: ${twdS2Json.streams.length})`);

    console.log('\n[Test 6] Live Movie (Inception) & filtered config query...');
    const incRes = await fetch(`${base}/stream/movie/tt1375666.json`);
    assert.strictEqual(incRes.status, 200);
    const incJson = await incRes.json();
    assert(incJson.streams.length > 0, 'Must return Inception streams');

    const filteredRes = await fetch(`${base}/c/langs=english|qualities=1080p/stream/movie/tt1375666.json`);
    assert.strictEqual(filteredRes.status, 200);
    const filteredJson = await filteredRes.json();
    assert(filteredJson.streams.length > 0, 'Filtered config must return English 1080p Inception stream');
    assert(filteredJson.streams.every(s => s.name.includes('English') && s.name.includes('1080p')), 'Filtered stream must match English + 1080p');
    console.log(`✓ Live Movie passed (${incJson.streams.length} default, ${filteredJson.streams.length} filtered)`);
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
