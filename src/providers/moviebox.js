const crypto = require('crypto');
const { fetchWithoutCfHeader } = require('../utils/http');
const { tokenizeTitle, scoreTitleMatch } = require('../utils/titleMatcher');

const SECRET_KEY_DEFAULT_B64 = 'NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw==';
const MODERN_USER_AGENT =
  'com.community.mbox.in/50020130 (Linux; U; Android 14; en_IN; Pixel 8; Build/UD1A.230803.041; Cronet/145.0.7582.0)';
const WEB_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36';

const NATIVE_API_BASE = 'https://api3.aoneroom.com';
const BOOTSTRAP_URL =
  'https://apig.inmoviebox.com/wefeed-mobile-bff/tab/ranking-list?tabId=0&categoryType=4516404531735022304&page=1&perPage=1';

const WEB_DOMAINS = [
  'https://123moviesfree.club',
  'https://movie-box.co',
  'https://movieboxonline.net',
  'https://netnaija.film',
  'https://movieboxhd.net',
  'https://h5-api.aoneroom.com',
];

let lastWorkingDomain = null;

function getOrderedWebDomains() {
  if (!lastWorkingDomain || !WEB_DOMAINS.includes(lastWorkingDomain)) {
    return WEB_DOMAINS;
  }
  return [lastWorkingDomain, ...WEB_DOMAINS.filter(d => d !== lastWorkingDomain)];
}

const TOKEN_TTL_MS = 30 * 60 * 1000;
let authState = {
  deviceId: null,
  token: null,
  expiresAt: 0,
};

function b64DecodeBytes(str) {
  let norm = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  while (norm.length % 4) norm += '=';
  return Buffer.from(norm, 'base64');
}

function getSecretBytes() {
  const inner = b64DecodeBytes(SECRET_KEY_DEFAULT_B64).toString('utf8');
  return b64DecodeBytes(inner);
}

function md5Hex(input) {
  return crypto.createHash('md5').update(input).digest('hex');
}

function generateDeviceId() {
  return crypto.randomBytes(16).toString('hex');
}

function generateXClientToken(timestamp) {
  const tsStr = String(timestamp);
  const reversed = tsStr.split('').reverse().join('');
  return `${tsStr},${md5Hex(Buffer.from(reversed, 'utf8'))}`;
}

function generateClientInfo(deviceId) {
  return JSON.stringify({
    package_name: 'com.community.mbox.in',
    version_name: '4.0.03.0920.03',
    version_code: 50020130,
    os: 'android',
    os_version: '14',
    device_id: deviceId,
    install_store: 'official',
    gaid: '1b2212c1-dadf-43c3-a0c8-bd6ce48ae22d',
    brand: 'Google',
    model: 'Pixel 8',
    system_language: 'en',
    net: 'NETWORK_WIFI',
    region: 'US',
    timezone: 'America/New_York',
    sp_code: '',
  });
}

function buildCanonicalString(method, accept, contentType, url, body, timestamp) {
  const parsed = new URL(url);
  const path = parsed.pathname || '/';
  let canonicalUrl = path;

  if (parsed.search && parsed.search.length > 1) {
    const rawQuery = parsed.search.slice(1);
    const pairs = rawQuery
      .split('&')
      .filter(Boolean)
      .map(seg => {
        const eq = seg.indexOf('=');
        return eq === -1 ? [seg, ''] : [seg.slice(0, eq), seg.slice(eq + 1)];
      })
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    canonicalUrl = `${path}?${pairs.map(([k, v]) => `${k}=${v}`).join('&')}`;
  }

  let bodyLength = '';
  let bodyHash = '';
  if (body !== null && body !== undefined) {
    const buf = Buffer.from(body, 'utf8');
    if (buf.length > 0) {
      bodyLength = String(buf.length);
      bodyHash = md5Hex(buf.subarray(0, 102400));
    }
  }

  return [
    method.toUpperCase(),
    accept || '',
    contentType || '',
    bodyLength,
    String(timestamp),
    bodyHash,
    canonicalUrl,
  ].join('\n');
}

function generateXTrSignature(method, accept, contentType, url, body, timestamp) {
  const canonical = buildCanonicalString(method, accept, contentType, url, body, timestamp);
  const key = getSecretBytes();
  const digest = crypto.createHmac('md5', key).update(canonical, 'utf8').digest();
  return `${timestamp}|2|${digest.toString('base64')}`;
}

function buildAuthHeaders(method, url, body = null, token = null, deviceId = null) {
  const ts = Date.now();
  const devId = deviceId || generateDeviceId();
  const accept = 'application/json';
  const contentType = 'application/json';
  const headers = {
    'User-Agent': MODERN_USER_AGENT,
    Accept: accept,
    'Content-Type': contentType,
    'x-client-token': generateXClientToken(ts),
    'x-tr-signature': generateXTrSignature(method, accept, contentType, url, body, ts),
    'x-client-info': generateClientInfo(devId),
    'x-client-status': '0',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function bootstrapToken(force = false) {
  if (!force && authState.token && authState.deviceId && Date.now() < authState.expiresAt) {
    return authState;
  }

  const deviceId = authState.deviceId || generateDeviceId();
  const headers = buildAuthHeaders('GET', BOOTSTRAP_URL, null, null, deviceId);
  const res = await fetchWithoutCfHeader(BOOTSTRAP_URL, { method: 'GET', headers }, 8000);
  const xUser = res.headers.get('x-user');
  if (!xUser) {
    throw new Error(`MovieBox bootstrap failed (HTTP ${res.status}, missing x-user header)`);
  }

  const parsed = JSON.parse(xUser);
  if (!parsed?.token) {
    throw new Error('MovieBox bootstrap returned empty token');
  }

  authState = {
    deviceId,
    token: parsed.token,
    expiresAt: Date.now() + TOKEN_TTL_MS,
  };
  return authState;
}

async function apiRequest(method, pathOrUrl, bodyObj = null, retryAuth = true, timeoutMs = 8000) {
  const fullUrl = pathOrUrl.startsWith('http') ? pathOrUrl : `${NATIVE_API_BASE}${pathOrUrl}`;
  const session = await bootstrapToken(false);
  const bodyStr = bodyObj !== null ? JSON.stringify(bodyObj) : null;
  const headers = buildAuthHeaders(method, fullUrl, bodyStr, session.token, session.deviceId);

  const res = await fetchWithoutCfHeader(
    fullUrl,
    {
      method,
      headers,
      ...(bodyStr !== null ? { body: bodyStr } : {}),
    },
    timeoutMs
  );

  if ((res.status === 401 || res.status === 441) && retryAuth) {
    await bootstrapToken(true);
    return apiRequest(method, pathOrUrl, bodyObj, false, timeoutMs);
  }

  if (!res.ok) {
    throw new Error(`MovieBox API HTTP ${res.status} on ${pathOrUrl}`);
  }
  return res.json();
}

const LANG_CODE_MAP = {
  en: 'English',
  eng: 'English',
  hi: 'Hindi',
  hin: 'Hindi',
  ta: 'Tamil',
  tam: 'Tamil',
  te: 'Telugu',
  tel: 'Telugu',
  ml: 'Malayalam',
  kn: 'Kannada',
  bn: 'Bengali',
  mr: 'Marathi',
  pa: 'Punjabi',
  ja: 'Japanese',
  jpn: 'Japanese',
  ko: 'Korean',
  kor: 'Korean',
  zh: 'Chinese',
  chi: 'Chinese',
  es: 'Spanish',
  esla: 'Spanish',
  spa: 'Spanish',
  pt: 'Portuguese',
  ptbr: 'Portuguese',
  por: 'Portuguese',
  fr: 'French',
  fre: 'French',
  de: 'German',
  ger: 'German',
  it: 'Italian',
  ita: 'Italian',
  ru: 'Russian',
  rus: 'Russian',
  ar: 'Arabic',
  ara: 'Arabic',
  id: 'Indonesian',
  ind: 'Indonesian',
  th: 'Thai',
  tha: 'Thai',
  vi: 'Vietnamese',
  vie: 'Vietnamese',
  tr: 'Turkish',
  tur: 'Turkish',
  fil: 'Filipino',
  tl: 'Tagalog',
};

function normalizeMovieBoxLanguage(lanCode, lanName, fallbackLanguage = null) {
  const code = String(lanCode || '').trim().toLowerCase();
  if (code && LANG_CODE_MAP[code]) {
    return LANG_CODE_MAP[code];
  }

  const rawName = String(lanName || '').trim();
  if (rawName && !/^original\s*audio$/i.test(rawName)) {
    const cleaned = rawName.replace(/\s*dub(?:bed)?$/i, '').trim();
    const lower = cleaned.toLowerCase();
    if (LANG_CODE_MAP[lower]) return LANG_CODE_MAP[lower];
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }

  if (fallbackLanguage && typeof fallbackLanguage === 'string') {
    const first = fallbackLanguage.split(',')[0].trim();
    if (first) {
      const lower = first.toLowerCase();
      return LANG_CODE_MAP[lower] || (first.charAt(0).toUpperCase() + first.slice(1));
    }
  }

  return 'English';
}

function stripTitleNoise(title = '') {
  return String(title || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:hindi|english|spanish|tamil|telugu|dub|dubbed|subbed)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreCandidate(item, queries, targetType, targetYear, targetSeason) {
  const sub = item.subject || item;
  if (!sub?.subjectId || !sub?.title) return -9999;

  const subType = Number(sub.subjectType);
  if (targetType === 'movie' && subType !== 1) return -5000;
  if (targetType !== 'movie' && subType !== 2) return -5000;

  const cleanCand = stripTitleNoise(sub.title);
  let bestScore = -1000;

  for (const q of queries) {
    const cleanQ = stripTitleNoise(q);
    if (!cleanQ) continue;

    if (cleanCand.toLowerCase() === cleanQ.toLowerCase()) {
      bestScore = Math.max(bestScore, 150);
    } else {
      const s = scoreTitleMatch(cleanCand, cleanQ, targetSeason);
      if (s > 0) {
        bestScore = Math.max(bestScore, s);
      } else {
        const qToks = tokenizeTitle(cleanQ);
        const cToks = tokenizeTitle(cleanCand);
        if (qToks.length > 0 && cToks.length > 0) {
          const cSet = new Set(cToks);
          const overlap = qToks.filter(t => cSet.has(t)).length;
          if (overlap === qToks.length) {
            bestScore = Math.max(bestScore, 70 - Math.abs(cToks.length - qToks.length) * 5);
          }
        }
      }
    }
  }

  if (bestScore < 0) return -1000;

  if (targetYear && sub.releaseDate) {
    const candYear = parseInt(String(sub.releaseDate).slice(0, 4), 10);
    if (!isNaN(candYear)) {
      const diff = Math.abs(candYear - targetYear);
      if (diff === 0) bestScore += 40;
      else if (diff === 1) bestScore += 20;
      else if (diff > 3) bestScore -= 60;
    }
  }

  if (!/\[(?:hindi|tamil|telugu|malayalam|kannada|bengali|esla|ptbr)\]/i.test(sub.title)) {
    bestScore += 15;
  }

  return bestScore;
}

async function getSubjectDetails(subjectId) {
  const res = await apiRequest('GET', `/wefeed-mobile-bff/subject-api/get?subjectId=${subjectId}`);
  const data = res?.data || {};
  const detailUrl = data.detailUrl || '';
  const detailPath = detailUrl.includes('/') ? detailUrl.split('/').pop() : detailUrl;
  return {
    subjectId: String(data.subjectId || subjectId),
    title: data.title || '',
    subjectType: Number(data.subjectType || 1),
    language: data.language || '',
    detailPath: detailPath || '',
    dubs: Array.isArray(data.dubs) ? data.dubs : [],
  };
}

async function getSeasonInfo(subjectId) {
  try {
    const res = await apiRequest('GET', `/wefeed-mobile-bff/subject-api/season-info?subjectId=${subjectId}`);
    return Array.isArray(res?.data?.seasons) ? res.data.seasons : [];
  } catch {
    return [];
  }
}

async function fetchCaptionsForStream(subjectId, streamId, episode = 0) {
  const subs = [];
  const seen = new Set();

  const collect = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item?.url || seen.has(item.url)) continue;
      seen.add(item.url);
      subs.push({
        id: String(item.id || `mb-sub-${subs.length}`),
        url: item.url,
        lang: item.lan || item.lanName || 'en',
        language: item.lanName || item.language || 'English',
        label: item.lanName || item.language || 'English',
      });
    }
  };

  if (streamId) {
    try {
      const capRes = await apiRequest(
        'GET',
        `/wefeed-mobile-bff/subject-api/get-stream-captions?subjectId=${subjectId}&streamId=${streamId}`
      );
      const data = capRes?.data;
      collect(Array.isArray(data) ? data : (data?.extCaptions || data?.captions || []));
    } catch {}
  }

  if (subs.length === 0) {
    try {
      const resId = streamId || '0';
      const extRes = await apiRequest(
        'GET',
        `/wefeed-mobile-bff/subject-api/get-ext-captions?subjectId=${subjectId}&resourceId=${resId}&episode=${episode}`
      );
      const data = extRes?.data;
      collect(Array.isArray(data) ? data : (data?.extCaptions || data?.captions || []));
    } catch {}
  }

  return subs;
}

async function fetchWebPlayStreams(subjectId, detailPath, season, episode, token) {
  for (const domain of getOrderedWebDomains()) {
    const playUrl =
      `${domain}/wefeed-h5api-bff/subject/play?` +
      `subjectId=${subjectId}&se=${season}&ep=${episode}&detailPath=${encodeURIComponent(detailPath || '')}&` +
      `streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1`;
    const referer = `${domain}/movies/${detailPath || ''}?id=${subjectId}&type=/movie/detail&detailSe=&detailEp=&lang=en`;

    try {
      const res = await fetchWithoutCfHeader(
        playUrl,
        {
          headers: {
            'User-Agent': WEB_USER_AGENT,
            Referer: referer,
            Accept: 'application/json',
            'x-client-info': '{"timezone":"Asia/Calcutta"}',
            'x-request-lang': 'en',
            'x-vip-restrict': '0',
            'x-no-high-risk-restrict': '0',
            'x-source': 'moviebox',
            Authorization: `Bearer ${token}`,
          },
        },
        7000
      );

      if (!res.ok) continue;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('json')) continue;

      const json = await res.json();
      const rawStreams = json?.data?.streams;
      if (Array.isArray(rawStreams) && rawStreams.length > 0) {
        lastWorkingDomain = domain;
        return { domain, rawStreams };
      }
    } catch {}
  }
  return { domain: null, rawStreams: [] };
}

function matchesPreferredLang(langLabel, preferredLanguages = []) {
  if (!Array.isArray(preferredLanguages) || preferredLanguages.length === 0 || preferredLanguages.includes('all')) {
    return false;
  }
  const lower = String(langLabel || '').trim().toLowerCase();
  return preferredLanguages.some(lang => lower === lang || lower.startsWith(lang) || lang.startsWith(lower.slice(0, 3)));
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx++;
        try {
          results[idx] = { status: 'fulfilled', value: await fn(items[idx], idx) };
        } catch (reason) {
          results[idx] = { status: 'rejected', reason };
        }
      }
    })
  );
  return results;
}

async function fetchStreams({ mediaInfo, titles = [], preferredLanguages = ['all'] } = {}) {
  try {
    const isMovie = mediaInfo?.mediaType === 'movie';
    const targetType = isMovie ? 'movie' : 'series';
    const targetSeason = isMovie ? 0 : (mediaInfo?.season || 1);
    const targetEpisode = isMovie ? 0 : (mediaInfo?.episode || 1);
    const targetYear = mediaInfo?.seasonYear || null;

    const queryCandidates = [
      mediaInfo?.titles?.baseEnglish,
      mediaInfo?.titles?.english,
      ...(Array.isArray(titles) ? titles : []),
    ].filter((q, i, arr) => q && typeof q === 'string' && arr.indexOf(q) === i);

    if (queryCandidates.length === 0) return [];

    let bestItem = null;
    let bestScore = -1000;

    for (const q of queryCandidates.slice(0, 3)) {
      try {
        const searchRes = await apiRequest('POST', '/wefeed-mobile-bff/subject-api/search', {
          keyword: stripTitleNoise(q),
          page: 1,
          perPage: 15,
        });
        const items = searchRes?.data?.items || searchRes?.data?.list || [];
        for (const item of items) {
          const score = scoreCandidate(item, queryCandidates, targetType, targetYear, targetSeason);
          if (score > bestScore) {
            bestScore = score;
            bestItem = item.subject || item;
          }
        }
        if (bestScore >= 120) break;
      } catch {}
    }

    if (!bestItem || bestScore < 40) {
      return [];
    }

    const primaryId = String(bestItem.subjectId);
    const primaryDetails = await getSubjectDetails(primaryId);

    if (!isMovie && targetSeason > 0) {
      const seasons = await getSeasonInfo(primaryId);
      if (seasons.length > 0) {
        const matchSeason = seasons.find(s => Number(s.se) === Number(targetSeason));
        if (!matchSeason || (matchSeason.maxEp && targetEpisode > Number(matchSeason.maxEp))) {
          return [];
        }
      }
    }

    const dubTracks = [];
    const seenDubIds = new Set();

    if (primaryDetails.dubs.length > 0) {
      for (const d of primaryDetails.dubs) {
        const dId = String(d?.subjectId || '');
        if (!dId || seenDubIds.has(dId)) continue;
        seenDubIds.add(dId);
        dubTracks.push({
          subjectId: dId,
          original: Boolean(d.original),
          lanCode: d.lanCode || '',
          lanName: d.lanName || '',
          langLabel: normalizeMovieBoxLanguage(d.lanCode, d.lanName, primaryDetails.language),
        });
      }
    } else {
      dubTracks.push({
        subjectId: primaryId,
        original: true,
        lanCode: '',
        lanName: primaryDetails.language || 'English',
        langLabel: normalizeMovieBoxLanguage('', primaryDetails.language, primaryDetails.language),
      });
    }

    dubTracks.sort((a, b) => {
      const scoreTrack = (t) =>
        (matchesPreferredLang(t.langLabel, preferredLanguages) ? 10 : 0) +
        (t.original ? 3 : 0) +
        (t.langLabel === 'English' ? 2 : 0);
      return scoreTrack(b) - scoreTrack(a);
    });
    const activeTracks = dubTracks.slice(0, 6);

    const session = await bootstrapToken(false);
    const allStreams = [];
    const seenUrls = new Set();

    const trackResults = await mapWithConcurrency(
      activeTracks,
      3,
      async (track) => {
        let detailPath = primaryDetails.detailPath;
        if (track.subjectId !== primaryId) {
          try {
            const trackDet = await getSubjectDetails(track.subjectId);
            if (trackDet.detailPath) detailPath = trackDet.detailPath;
          } catch {}
        }

        const { domain, rawStreams } = await fetchWebPlayStreams(
          track.subjectId,
          detailPath,
          targetSeason,
          targetEpisode,
          session.token
        );
        if (!rawStreams || rawStreams.length === 0) return [];

        const firstStreamId = rawStreams[0]?.id ? String(rawStreams[0].id) : null;
        const captions = await fetchCaptionsForStream(track.subjectId, firstStreamId, targetEpisode);

        const out = [];
        for (const st of rawStreams) {
          const url = st?.url;
          if (!url || !url.startsWith('http') || seenUrls.has(url)) continue;
          seenUrls.add(url);

          const resStr = String(st.resolutions || '');
          let qualityVal = 0;
          for (const q of [2160, 1440, 1080, 720, 480, 360]) {
            if (resStr.includes(String(q))) {
              qualityVal = q;
              break;
            }
          }
          const qualityLabel = qualityVal ? `${qualityVal}p` : 'Auto';
          const sizeBytes = Number(st.size) || 0;
          const durationSec = Number(st.duration) || 0;
          const bandwidth = (sizeBytes > 0 && durationSec > 0)
            ? Math.round((sizeBytes * 8) / durationSec)
            : (qualityVal >= 1080 ? 2500000 : 1200000);

          const cdnDomain = domain.includes('aoneroom.com') ? 'https://123moviesfree.club' : domain;
          out.push({
            serverName: 'Nuvibox',
            streamUrl: url,
            format: st.format || 'MP4',
            audioLanguage: track.langLabel,
            quality: qualityLabel,
            qualityValue: qualityVal,
            sizeBytes,
            durationSec,
            bandwidth,
            subtitles: captions,
            headers: {
              'User-Agent': 'Mozilla/5.0',
              Referer: `${cdnDomain}/`,
              Origin: cdnDomain,
            },
          });
        }
        return out;
      }
    );

    for (const res of trackResults) {
      if (res.status === 'fulfilled' && Array.isArray(res.value)) {
        allStreams.push(...res.value);
      }
    }

    allStreams.sort((a, b) => {
      const qDiff = (b.qualityValue || 0) - (a.qualityValue || 0);
      if (qDiff !== 0) return qDiff;
      const aEng = a.audioLanguage === 'English' ? 0 : 1;
      const bEng = b.audioLanguage === 'English' ? 0 : 1;
      return aEng - bEng;
    });

    return allStreams;
  } catch (err) {
    console.warn('[MovieBox Warning]:', err.message);
    return [];
  }
}

module.exports = {
  fetchStreams,
  normalizeMovieBoxLanguage,
  stripTitleNoise,
  scoreCandidate,
  bootstrapToken,
};
