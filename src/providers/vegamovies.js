const { fetchWithoutCfHeader, fetchWithTimeout } = require('../utils/http');
const { tokenizeTitle, scoreTitleMatch } = require('../utils/titleMatcher');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FIREBASE_DOMAINS_URL = 'https://cloudstreampluginhelper-default-rtdb.firebaseio.com/.json';
const DOMAIN_CACHE_TTL_MS = 5 * 60 * 1000;

const SITES = [
  {
    id: 'vega',
    label: 'Vegamovies',
    base: 'https://vegamoviez.im',
    aliases: ['vegamoviez.im', 'vegamovies.lease', 'new1.vegamovies.lease'],
  },
  {
    id: 'rog',
    label: 'Rogmovies',
    base: 'https://rogmovies.hair',
    aliases: ['rogmovies.hair', 'rogmovies.autos', 'rogmovies.im', 'rogmovies.one', 'rogmovies.asia'],
  },
];

let domainState = {
  checkedAt: 0,
  everLoaded: false,
};

const DEAD_HOSTS_RE = /(?:megaup|viking|vik1ng|telegram|t\.me)/i;
const BUTTON_JUNK_RE =
  /(?:vglist|t\.me|telegram|imdb\.com|google\.com\/search|whatsapp|share|facebook|twitter|pinterest|report|hubcloud\.(?:foo|cx)|\/admin|login|signup|\bidm\b|\bida\b|category|\/tag\/|\/author\/|\/page\/)/i;
const SERVER_LINK_RE =
  /(?:nexdrive|vcloud|vegadrive|fastdl|filebee|filepress|fpgo|gofile|hubcloud|pixeldrain|gpdl|\.r2\.dev|\.r2\.cloudflarestorage\.com|buzzserver|10gbps)/i;
const TRUSTED_CDN_RE =
  /\.r2\.dev|\.r2\.cloudflarestorage\.com|googleusercontent\.com|video-downloads\.googleusercontent/i;
const BATCH_RE = /\b(?:batch|zip)\b|\.rar\b|\.7z\b/i;

const QUALITY_ORDER = [2160, 1440, 1080, 720, 480, 360];

const KNOWN_LANGS = [
  { re: /\bhindi\b|\bhin\b/i, name: 'Hindi' },
  { re: /\benglish\b|\beng\b/i, name: 'English' },
  { re: /\btamil\b|\btam\b/i, name: 'Tamil' },
  { re: /\btelugu\b|\btel\b/i, name: 'Telugu' },
  { re: /\bmalayalam\b|\bmal\b/i, name: 'Malayalam' },
  { re: /\bkannada\b|\bkan\b/i, name: 'Kannada' },
  { re: /\bbengali\b|\bbangla\b/i, name: 'Bengali' },
  { re: /\bmarathi\b/i, name: 'Marathi' },
  { re: /\bpunjabi\b/i, name: 'Punjabi' },
  { re: /\bgujarati\b/i, name: 'Gujarati' },
  { re: /\bjapanese\b|\bjpn\b/i, name: 'Japanese' },
  { re: /\bkorean\b|\bkor\b/i, name: 'Korean' },
  { re: /\bchinese\b|\bmandarin\b|\bcantonese\b/i, name: 'Chinese' },
  { re: /\bspanish\b|\besp\b/i, name: 'Spanish' },
  { re: /\bfrench\b/i, name: 'French' },
  { re: /\bgerman\b/i, name: 'German' },
  { re: /\bitalian\b/i, name: 'Italian' },
  { re: /\bportuguese\b/i, name: 'Portuguese' },
  { re: /\brussian\b/i, name: 'Russian' },
  { re: /\barabic\b/i, name: 'Arabic' },
  { re: /\bindonesian\b/i, name: 'Indonesian' },
  { re: /\bthai\b/i, name: 'Thai' },
  { re: /\bturkish\b/i, name: 'Turkish' },
];

// Hard cap on outbound fetches per resolveMedia/fetchStreams call to stay well
// inside Cloudflare Workers Free plan's 50 subrequests/invocation limit.
const MAX_SUBREQUESTS_PER_FETCH = 34;

function browserHeaders(referer = null, extra = {}) {
  const h = {
    'User-Agent': BROWSER_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    ...extra,
  };
  if (referer) h.Referer = referer;
  return h;
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function htmlUnescape(str = '') {
  return String(str || '')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html = '') {
  return htmlUnescape(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanPostTitle(raw = '') {
  let t = htmlUnescape(raw)
    .replace(/\s*~\s*VeGaMovies.*$/i, '')
    .replace(/\s*~\s*RogMovies.*$/i, '')
    .replace(/^\s*download\s+/i, '')
    .replace(/^\s*\[[^\]]*18\+[^\]]*\]\s*/i, '')
    .replace(/\s+all episodes.*$/i, '')
    .replace(/\s*\|\s*(?:480p|720p|1080p|2160p|4k).*$/i, '')
    .replace(/\s*[-–—]\s*(?:480p|720p|1080p|2160p|4k).*$/i, '')
    .trim();

  t = t.replace(/\s*(?:dual|multi)\s+audio.*$/i, '');
  t = t.replace(/\s*\{[^}]*\}/g, ' ');
  t = t.replace(/\s*\[[^\]]*\]/g, ' ');
  t = t.replace(/\s*\((?:season|\d{4}|complete|hindi|english|tamil|telugu|s\d)[^)]*\)/gi, ' ');
  t = t.replace(/\s+(?:full\s+movie|web\s*-?\s*series|bluray|web-dl|imax|hindi\s+dubbed|english|complete|season\s*\d.*$).*$/i, '');
  return t.replace(/\s+/g, ' ').trim();
}

function b64DecodeUtf8(str) {
  let norm = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  while (norm.length % 4) norm += '=';
  return Buffer.from(norm, 'base64').toString('utf8');
}

function decodeDoubleBase64(encoded) {
  try {
    const once = b64DecodeUtf8(encoded);
    return b64DecodeUtf8(once);
  } catch {
    return null;
  }
}

function isCfChallenge(res, text = '') {
  if (res?.headers?.get?.('cf-mitigated') === 'challenge') return true;
  const low = String(text || '').toLowerCase();
  return (low.includes('just a moment') && low.includes('challenge-platform')) ||
    low.includes('checking your browser');
}

function parseQualityValue(label = '') {
  const s = String(label || '');
  const m = s.match(/(\d{3,4})\s*[pP]\b/);
  if (m) {
    const num = parseInt(m[1], 10);
    if (QUALITY_ORDER.includes(num)) return num;
    if (num >= 2000) return 2160;
    if (num >= 1400) return 1440;
    if (num >= 1000) return 1080;
    if (num >= 700) return 720;
    if (num >= 460) return 480;
    if (num >= 340) return 360;
  }
  const low = s.toLowerCase();
  if (low.includes('4k') || low.includes('uhd')) return 2160;
  if (low.includes('2k')) return 1440;
  return 0;
}

function parseSizeBytes(label = '') {
  const s = String(label || '');
  const m = s.match(/\[\s*([\d.]+)\s*(gb|mb)(?:\s*\/\s*e(?:p)?)?\s*\]/i) ||
    s.match(/\b([\d.]+)\s*(gb|mb)(?:\s*\/\s*e(?:p)?)?\b/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val <= 0) return 0;
  const unit = m[2].toLowerCase();
  return Math.round(val * (unit === 'gb' ? 1024 * 1024 * 1024 : 1024 * 1024));
}

function parseAudioLanguage(groupLabel = '', postTitle = '') {
  const detect = (text) => {
    const found = [];
    for (const lang of KNOWN_LANGS) {
      if (lang.re.test(text) && !found.includes(lang.name)) {
        found.push(lang.name);
      }
    }
    return found;
  };

  const fromGroup = detect(groupLabel);
  if (fromGroup.length > 0) return fromGroup.join(' / ');

  const fromTitle = detect(postTitle);
  if (fromTitle.length > 0) return fromTitle.join(' / ');

  return 'English';
}

function parseSeasonRange(text = '') {
  const s = String(text || '');
  const rangeMatch = s.match(/(?:season|s)\s*0*(\d{1,2})\s*(?:[-–—to]+)\s*(?:season|s)?\s*0*(\d{1,2})/i);
  if (rangeMatch) {
    const from = parseInt(rangeMatch[1], 10);
    const to = parseInt(rangeMatch[2], 10);
    if (Number.isFinite(from) && Number.isFinite(to) && to >= from) {
      return { from, to };
    }
  }
  const singleMatch = s.match(/\bseason\s*0*(\d{1,2})\b/i) || s.match(/\bS0*(\d{1,2})\b(?!\s*E)/i);
  if (singleMatch) {
    const num = parseInt(singleMatch[1], 10);
    if (Number.isFinite(num)) return { from: num, to: num };
  }
  return null;
}

function looksLikeSeriesText(raw = '') {
  return /(?:season\s*\d|\bS\d{1,2}\s*[-+Ee]|\bS\d{1,2}\b.*\bS\d{1,2}\b|complete\s+series|\(S\d|web\s*-?\s*series|tv\s+show)/i.test(raw);
}

function isServerLink(href = '') {
  if (!href || !href.startsWith('http')) return false;
  if (DEAD_HOSTS_RE.test(href)) return false;
  return SERVER_LINK_RE.test(href);
}

function extractAnchors(html = '') {
  const out = [];
  const re = /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const href = htmlUnescape(m[1]).trim();
    const label = stripTags(m[2]);
    if (!href || !label) continue;
    out.push({ href, label });
  }
  return out;
}

function createBudget(max = MAX_SUBREQUESTS_PER_FETCH) {
  let used = 0;
  return {
    remaining: () => Math.max(0, max - used),
    canSpend: (n = 1) => used + n <= max,
    spend: (n = 1) => {
      if (used + n > max) return false;
      used += n;
      return true;
    },
    used: () => used,
  };
}

async function budgetedFetch(budget, url, options = {}, timeoutMs = 10000, useCfSocket = true, trace = null, step = '') {
  if (budget && !budget.spend(1)) {
    if (trace) trace.push({ step, host: hostOf(url), err: 'budget_exhausted' });
    return null;
  }
  const fn = useCfSocket ? fetchWithoutCfHeader : fetchWithTimeout;
  try {
    const res = await fn(url, options, timeoutMs);
    if (trace) {
      trace.push({
        step,
        host: hostOf(url),
        status: res.status,
        cfMitigated: res.headers?.get?.('cf-mitigated') || undefined,
      });
    }
    return res;
  } catch (err) {
    if (trace) {
      trace.push({
        step,
        host: hostOf(url),
        err: err?.message || String(err),
      });
    }
    return null;
  }
}

async function refreshDomains(budget, trace = null) {
  const now = Date.now();
  if (domainState.everLoaded && now - domainState.checkedAt < DOMAIN_CACHE_TTL_MS) {
    return SITES;
  }
  domainState.checkedAt = now;
  const res = await budgetedFetch(budget, FIREBASE_DOMAINS_URL, {
    headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA },
  }, 4500, false, trace, 'firebase');
  if (!res || !res.ok) return SITES;

  try {
    const parsed = await res.json();
    if (!parsed || typeof parsed !== 'object') return SITES;
    const apply = (site, keys) => {
      for (const k of keys) {
        const val = parsed[k];
        if (typeof val === 'string') {
          const clean = val.trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '');
          if (clean.startsWith('http')) {
            site.base = clean;
            const host = hostOf(clean);
            if (host && !site.aliases.includes(host)) site.aliases.unshift(host);
            break;
          }
        }
      }
    };
    apply(SITES[0], ['vegamovies', 'vegamovies_url', 'vegamovies_domain']);
    apply(SITES[1], ['rogmovies', 'rogmovies_url', 'rogmovies_domain']);
    domainState.everLoaded = true;
  } catch {}
  return SITES;
}

function siteOfUrl(url = '') {
  const lower = String(url || '').toLowerCase();
  return SITES.find(s => s.aliases.some(a => lower.includes(a.toLowerCase()))) || null;
}

function normalizeLiveUrl(rawUrl, site) {
  if (!rawUrl) return '';
  let url = htmlUnescape(String(rawUrl).trim());
  if (!url.startsWith('http')) {
    url = `${site.base}${url.startsWith('/') ? '' : '/'}${url}`;
  }
  const liveHost = hostOf(site.base);
  if (liveHost) {
    for (const old of site.aliases) {
      if (old && old !== liveHost && url.toLowerCase().includes(old.toLowerCase())) {
        url = url.replace(new RegExp(old.replace(/\./g, '\\.'), 'i'), liveHost);
        break;
      }
    }
  }
  return url;
}

async function tsSearchSite(site, query, budget, trace = null) {
  const url = `${site.base}/ts-search.php?q=${encodeURIComponent(query)}&page=1`;
  const headers = browserHeaders(`${site.base}/search.html?q=${encodeURIComponent(query)}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await budgetedFetch(budget, url, { headers }, 8000, true, trace, `search:${site.id}`);
    if (!res) continue;
    if (!res.ok) continue;
    const text = await res.text().catch(() => '');
    if (!text || isCfChallenge(res, text)) {
      if (trace) trace.push({ step: `search:${site.id}`, host: hostOf(url), cfChallenge: true, sample: text.slice(0, 120) });
      return [];
    }
    try {
      const json = JSON.parse(text);
      const hits = Array.isArray(json?.hits) ? json.hits : [];
      return hits
        .map(h => h?.document)
        .filter(d => d && d.post_title && d.permalink)
        .map(d => ({
          site,
          rawTitle: String(d.post_title),
          title: cleanPostTitle(d.post_title),
          url: normalizeLiveUrl(d.permalink, site),
          categories: Array.isArray(d.category) ? d.category : [],
        }));
    } catch {
      return [];
    }
  }
  return [];
}

function scoreVegaCandidate(cand, queries, targetType, targetYear, targetSeason) {
  const raw = cand.rawTitle || '';
  const candIsSeries = looksLikeSeriesText(raw);
  if (targetType === 'movie' && candIsSeries) return -5000;
  if (targetType !== 'movie' && !candIsSeries) return -5000;

  let bestScore = -1000;
  const candClean = cand.title || cleanPostTitle(raw);
  const candToks = tokenizeTitle(candClean);

  for (const q of queries) {
    const cleanQ = String(q || '').trim();
    if (!cleanQ) continue;
    const qToks = tokenizeTitle(cleanQ);
    if (candClean.toLowerCase() === cleanQ.toLowerCase()) {
      bestScore = Math.max(bestScore, 160);
    } else if (qToks.length > 0 && candToks.length > 0) {
      const exactSetMatch =
        qToks.length === candToks.length && qToks.every((t, i) => t === candToks[i]);
      if (exactSetMatch) {
        bestScore = Math.max(bestScore, 155);
      } else {
        const s = scoreTitleMatch(candClean, cleanQ, targetSeason);
        // Penalize spin-offs where candidate has extra distinctive title words
        // (e.g. "The Walking Dead: Dead City" or "Daryl Dixon" for "The Walking Dead")
        const qSet = new Set(qToks);
        const extraTokens = candToks.filter(t => !qSet.has(t));
        const allQPresent = qToks.every(t => candToks.includes(t));
        if (allQPresent && extraTokens.length > 0) {
          // Reject likely spin-offs with colon/extra words unless it's just a tiny tag
          const rawLower = raw.toLowerCase();
          const hasSubtitleColon = rawLower.includes(`${cleanQ.toLowerCase()}:`);
          if (hasSubtitleColon || extraTokens.length >= 2) {
            bestScore = Math.max(bestScore, -200);
          } else {
            bestScore = Math.max(bestScore, 70 - extraTokens.length * 25);
          }
        } else if (s > 0) {
          bestScore = Math.max(bestScore, s);
        }
      }
    }
  }

  if (bestScore < 0) return -1000;

  // Prefer exact season coverage for series
  if (targetType !== 'movie' && targetSeason > 0) {
    const range = parseSeasonRange(raw);
    if (range) {
      if (targetSeason >= range.from && targetSeason <= range.to) {
        bestScore += 45;
      } else {
        bestScore -= 120;
      }
    }
  }

  // Year matching
  if (targetYear) {
    const ym = raw.match(/\((\d{4})\)/);
    if (ym) {
      const candYear = parseInt(ym[1], 10);
      const diff = Math.abs(candYear - targetYear);
      if (diff === 0) bestScore += 45;
      else if (diff === 1) bestScore += 20;
      else if (diff > 2) bestScore -= 80;
    } else if (Array.isArray(cand.categories)) {
      const years = cand.categories.map(c => parseInt(String(c), 10)).filter(n => n >= 1950 && n <= 2035);
      if (years.includes(targetYear)) bestScore += 30;
    }
  }

  // Prefer English/Dual Audio and high quality availability
  if (/english|dual\s+audio/i.test(raw)) bestScore += 20;
  if (/2160p|4k/i.test(raw)) bestScore += 8;
  if (/1080p/i.test(raw)) bestScore += 10;
  if (cand.site?.id === 'vega') bestScore += 5;

  return bestScore;
}

function parseDetailHtml(html = '', fallbackTitle = '') {
  const imdbMatch = html.match(/imdb\.com\/title\/(tt\d+)/i);
  const imdbId = imdbMatch ? imdbMatch[1].toLowerCase() : null;

  // Narrow scope to main article content when present to skip header/footer headings
  let content = html;
  const artMatch = html.match(/<div[^>]*class=["'][^"']*(?:entry-content|post-content)[^"']*["'][^>]*>([\s\S]*)/i);
  if (artMatch) {
    content = artMatch[1];
  }
  const commentIdx = content.search(/id=["']comments["']|class=["'][^"']*comments-area/i);
  if (commentIdx > 0) content = content.slice(0, commentIdx);

  const tokenRe = /<h([1-5])\b[^>]*>([\s\S]*?)<\/h\1>|<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const skipHeadRe = /(?:info|synopsis|plot|screenshot|comment|winding|related|leave a reply|vegamovies\s+20\d\d|rogmovies\s+20\d\d)/i;
  const qualityRe = /\b(480p|720p|1080p|2160p|4k|60fps)\b/i;

  const seasons = [];
  const movieGroups = [];
  let currentGroup = null;
  let openSeasonNum = null;

  const getOrCreateSeason = (num) => {
    let s = seasons.find(x => x.number === num);
    if (!s) {
      s = { number: num, groups: [] };
      seasons.push(s);
    }
    return s;
  };

  let m;
  while ((m = tokenRe.exec(content)) !== null) {
    if (m[1]) {
      const label = stripTags(m[2]);
      if (!label || skipHeadRe.test(label)) {
        currentGroup = null;
        continue;
      }
      // Always skip the top post banner heading ("Download ... | 480p | 720p | 1080p")
      // UNLESS it looks like a single movie quality row ("Download Inception (2010) {Hindi-English} 1080p [3.2GB]")
      const isMultiQualityBanner =
        /\|\s*(?:480p|720p|1080p|2160p|4k)/i.test(label) ||
        /(?:480p|720p).*?(?:1080p|2160p)/i.test(label) ||
        /season\s*\d+\s*[-–—]\s*\d+/i.test(label);
      if (isMultiQualityBanner) {
        currentGroup = null;
        continue;
      }

      const seasonRange = parseSeasonRange(label);
      const seasonNum = seasonRange && seasonRange.from === seasonRange.to ? seasonRange.from : null;
      const hasQuality = qualityRe.test(label);

      if (seasonNum !== null && hasQuality) {
        const block = getOrCreateSeason(seasonNum);
        const group = {
          label,
          qualityValue: parseQualityValue(label),
          sizeBytes: parseSizeBytes(label),
          audioLanguage: parseAudioLanguage(label, fallbackTitle),
          urls: [],
        };
        block.groups.push(group);
        currentGroup = group;
        openSeasonNum = null;
      } else if (seasonNum !== null) {
        openSeasonNum = seasonNum;
        currentGroup = null;
      } else if (hasQuality) {
        const group = {
          label,
          qualityValue: parseQualityValue(label),
          sizeBytes: parseSizeBytes(label),
          audioLanguage: parseAudioLanguage(label, fallbackTitle),
          urls: [],
        };
        if (openSeasonNum !== null) {
          getOrCreateSeason(openSeasonNum).groups.push(group);
        } else {
          movieGroups.push(group);
        }
        currentGroup = group;
      } else {
        currentGroup = null;
      }
    } else if (m[3] && currentGroup) {
      const href = htmlUnescape(m[3]).trim();
      const btnLabel = stripTags(m[4]);
      if (!btnLabel || BATCH_RE.test(btnLabel) || BATCH_RE.test(href)) continue;
      if (BUTTON_JUNK_RE.test(href)) continue;
      if (!isServerLink(href)) continue;
      if (!currentGroup.urls.some(u => u.href === href)) {
        currentGroup.urls.push({ label: btnLabel, href });
      }
    }
  }

  for (const s of seasons) {
    s.groups = s.groups.filter(g => g.urls.length > 0);
  }
  const cleanSeasons = seasons.filter(s => s.groups.length > 0);
  const cleanMovieGroups = movieGroups.filter(g => g.urls.length > 0);

  return {
    imdbId,
    seasons: cleanSeasons,
    movieGroups: cleanMovieGroups,
  };
}

function parseDrivePage(html = '') {
  const servers = [];
  const episodes = new Map();

  let scope = html;
  const bodyMatch = html.match(/<div[^>]*class=["'][^"']*(?:entry|post-inner|entry-content)[^"']*["'][^>]*>([\s\S]*)/i);
  if (bodyMatch) scope = bodyMatch[1];

  // Collect flat server links (for movies / single-episode pages)
  for (const { href, label } of extractAnchors(scope)) {
    if (!isServerLink(href) || BUTTON_JUNK_RE.test(href) || BUTTON_JUNK_RE.test(label)) continue;
    if (BATCH_RE.test(label)) continue;
    if (!servers.some(s => s.href === href)) {
      servers.push({ label, href });
    }
  }

  // Collect episode-grouped links ("-:Episodes: 1:-", "Episode 01", etc.)
  const tokenRe = /<h([3-5])\b[^>]*>([\s\S]*?)<\/h\1>|<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let currentEp = null;
  let m;
  while ((m = tokenRe.exec(scope)) !== null) {
    if (m[1]) {
      const text = stripTags(m[2]);
      const epMatch = text.match(/episodes?\s*:?\s*0*(\d{1,3})\b/i);
      if (epMatch) {
        currentEp = parseInt(epMatch[1], 10);
        if (!episodes.has(currentEp)) episodes.set(currentEp, []);
      } else {
        currentEp = null;
      }
    } else if (m[3] && currentEp !== null) {
      const href = htmlUnescape(m[3]).trim();
      const label = stripTags(m[4]);
      if (!label || !isServerLink(href) || BUTTON_JUNK_RE.test(href) || BUTTON_JUNK_RE.test(label)) continue;
      if (BATCH_RE.test(label)) continue;
      const list = episodes.get(currentEp);
      if (!list.some(s => s.href === href)) {
        list.push({ label, href });
      }
    }
  }

  return { servers, episodes };
}

function pixelApiUrl(href) {
  const id = href.split('#')[0].split('?')[0].split('/').pop();
  return `${originOf(href)}/api/file/${id}`;
}

function serverNameOf(label = '', href = '') {
  const low = label.toLowerCase();
  const h = href.toLowerCase();
  if (low.includes('fslv2') || low.includes('fsl v2') || low.includes('fsl2')) return 'FSLv2';
  if (low.includes('fsl')) return 'FSL';
  if (low.includes('pixelserver') || low.includes('pixel server') || low.includes('pixeldrain')) return 'PixelDrain';
  if (low.includes('gofile')) return 'GoFile';
  if (low.includes('10gbps')) return '10Gbps';
  if (low.includes('buzzserver')) return 'BuzzServer';
  if (low.includes('instant download') || low.includes('instant dl')) return 'InstantDL';
  if (low.includes('vegadrive') || low.includes('v-drive') || low.includes('skydrop')) return 'V-Drive';
  if (low.includes('vcloud') || low.includes('v-cloud')) return 'V-Cloud';
  if (low.includes('g-direct') || low.includes('gdirect') || low.includes('fastdl')) return 'G-Direct';
  if (low.includes('filepress') || low.includes('filebee')) return 'Filepress';
  if (h.includes('.r2.cloudflarestorage.com')) return 'FSLv2';
  if (h.includes('.r2.dev')) return 'FSL';
  if (h.includes('pixeldrain')) return 'PixelDrain';
  if (h.includes('gpdl')) return '10Gbps';
  return null;
}

async function resolveGpdl(url, budget) {
  let cur = url;
  for (let i = 0; i < 4; i++) {
    const res = await budgetedFetch(budget, cur, {
      headers: browserHeaders(),
      redirect: 'manual',
    }, 8000);
    if (!res) return null;
    const loc = res.headers.get('location');
    if (!loc || res.status < 301 || res.status > 308) break;
    cur = loc.startsWith('http') ? loc : new URL(loc, cur).toString();
  }
  try {
    const link = new URL(cur).searchParams.get('link');
    return link && link.startsWith('http') ? link : null;
  } catch {
    return null;
  }
}

async function resolveGofile(url, budget) {
  const code = url.split('#')[0].split('?')[0].split('/').pop();
  if (!code) return null;
  const api = 'https://api.gofile.io';
  const accRes = await budgetedFetch(budget, `${api}/accounts`, { method: 'POST', headers: browserHeaders() }, 7000);
  if (!accRes || !accRes.ok) return null;
  const token = (await accRes.json().catch(() => null))?.data?.token;
  if (!token) return null;

  let wt = token;
  const jsRes = await budgetedFetch(budget, `${api}/dist/js/global.js`, { headers: browserHeaders() }, 7000);
  if (jsRes && jsRes.ok) {
    const js = await jsRes.text().catch(() => '');
    const m = js.match(/appdata\.wt\s*=\s*["']([^"']+)["']/);
    if (m?.[1]) wt = m[1];
  }

  const cRes = await budgetedFetch(budget, `${api}/contents/${code}?wt=${encodeURIComponent(wt)}`, {
    headers: { ...browserHeaders(), Authorization: `Bearer ${token}` },
  }, 8000);
  if (!cRes || !cRes.ok) return null;
  const children = (await cRes.json().catch(() => null))?.data?.children || {};
  let best = null;
  let bestSize = -1;
  for (const child of Object.values(children)) {
    if (!child || BATCH_RE.test(child.name || '')) continue;
    if (typeof child.link === 'string' && child.link.startsWith('http')) {
      const sz = Number(child.size) || 0;
      if (sz > bestSize) {
        bestSize = sz;
        best = child.link;
      }
    }
  }
  return best;
}

async function resolveVcloud(url, budget, trace = null) {
  const headers = browserHeaders(null, { Cookie: 'xla=s4t' });
  const first = await budgetedFetch(budget, url, { headers }, 10000, true, trace, 'vcloud:1');
  if (!first || !first.ok) return [];
  const firstHtml = await first.text().catch(() => '');
  if (!firstHtml || isCfChallenge(first, firstHtml)) {
    if (trace) trace.push({ step: 'vcloud:1', host: hostOf(url), cfChallenge: true });
    return [];
  }

  const base = originOf(first.url || url);
  const dblRe = /var\s+url\s*=\s*atob\s*\(\s*atob\s*\(\s*['"]([^'"]+)['"]/;
  const plainRe = /var\s+url\s*=\s*['"]([^'"]+)['"]/;

  let target = null;
  const dblMatch = firstHtml.match(dblRe);
  if (dblMatch) {
    target = decodeDoubleBase64(dblMatch[1]);
  } else {
    const plainMatch = firstHtml.match(plainRe);
    if (plainMatch?.[1]?.startsWith('http')) target = plainMatch[1];
  }

  if (!target) {
    const hopMatch = firstHtml.match(/<div[^>]*class=["'][^"']*main[^"']*["'][\s\S]*?<h4[^>]*>\s*<a[^>]+href=["']([^"']+)["']/i);
    if (hopMatch?.[1]) {
      const hopUrl = hopMatch[1].startsWith('http') ? hopMatch[1] : `${base}${hopMatch[1].startsWith('/') ? '' : '/'}${hopMatch[1]}`;
      const hopRes = await budgetedFetch(budget, hopUrl, { headers: browserHeaders(base, { Cookie: 'xla=s4t' }) }, 10000, true, trace, 'vcloud:hop');
      if (hopRes && hopRes.ok) {
        const hopHtml = await hopRes.text().catch(() => '');
        const dm = hopHtml.match(dblRe);
        if (dm) target = decodeDoubleBase64(dm[1]);
      }
    }
  }

  if (!target || !target.startsWith('http')) {
    if (trace) trace.push({ step: 'vcloud:no_target', host: hostOf(url) });
    return [];
  }

  const pageRes = await budgetedFetch(budget, target, {
    headers: browserHeaders(originOf(target), { Cookie: 'xla=s4t' }),
  }, 10000, true, trace, 'vcloud:2');
  if (!pageRes || !pageRes.ok) return [];
  const html = await pageRes.text().catch(() => '');
  if (!html || isCfChallenge(pageRes, html)) {
    if (trace) trace.push({ step: 'vcloud:2', host: hostOf(target), cfChallenge: true });
    return [];
  }

  const out = [];
  const seen = new Set();
  const anchors = extractAnchors(html);

  for (const { href, label } of anchors) {
    if (BUTTON_JUNK_RE.test(href)) continue;
    const sName = serverNameOf(label, href);
    if (!sName) continue;

    if (sName === 'FSLv2' || sName === 'FSL') {
      let finalUrl = href;
      let trustOnCfChallenge = false;
      if (!TRUSTED_CDN_RE.test(href) && budget.canSpend(1)) {
        // vcloud serves non-R2 FSLv2 redirectors (e.g. p1.greenmotors.club) to datacenter IPs.
        // Try unwrapping a 302 Location via raw socket first; if Cloudflare challenges our Worker IP,
        // keep the mirror URL so the user's player can follow it directly from their home IP.
        const redir = await budgetedFetch(budget, href, {
          headers: browserHeaders(originOf(target)),
          redirect: 'manual',
        }, 5000, true, trace, 'fsl:unwrap');
        if (redir) {
          const loc = redir.headers?.get?.('location') || '';
          const cfMit = redir.headers?.get?.('cf-mitigated') || '';
          if (redir.status >= 301 && redir.status <= 308 && loc) {
            const absLoc = loc.startsWith('http') ? loc : new URL(loc, href).toString();
            finalUrl = absLoc;
            if (trace) trace.push({ step: 'fsl:redirect', from: hostOf(href), to: hostOf(absLoc), status: redir.status });
          } else if (redir.status === 403 && cfMit === 'challenge') {
            trustOnCfChallenge = true;
          }
          try { redir.body?.cancel?.(); } catch {}
        }
      }
      if (!seen.has(finalUrl)) {
        seen.add(finalUrl);
        out.push({ name: sName, url: finalUrl, trustOnCfChallenge });
      }
    } else if (sName === 'PixelDrain') {
      const api = pixelApiUrl(href);
      if (!seen.has(api)) {
        seen.add(api);
        out.push({ name: sName, url: api });
      }
    } else if (sName === '10Gbps' && budget.remaining() > 2) {
      const d = await resolveGpdl(href, budget);
      if (d && !seen.has(d)) {
        seen.add(d);
        out.push({ name: sName, url: d });
      }
    } else if (sName === 'GoFile' && budget.remaining() > 4) {
      const d = await resolveGofile(href, budget);
      if (d && !seen.has(d)) {
        seen.add(d);
        out.push({ name: sName, url: d });
      }
    }
  }

  const pxlVar = html.match(/var\s+pxl\s*=\s*["']([^"']+)["']/);
  if (pxlVar?.[1]?.startsWith('http') && /pixeldrain/i.test(pxlVar[1])) {
    const api = pixelApiUrl(pxlVar[1]);
    if (!seen.has(api)) {
      seen.add(api);
      out.push({ name: 'PixelDrain', url: api });
    }
  }

  if (trace) {
    trace.push({
      step: 'vcloud:2:parsed',
      htmlLen: html.length,
      encoding: pageRes.headers?.get?.('content-encoding') || undefined,
      anchors: anchors.length,
      out: out.map(o => `${o.name}:${hostOf(o.url)}`),
      sample: out.length === 0 ? anchors.slice(0, 8).map(a => `${a.label.slice(0, 30)}=>${hostOf(a.href)}`) : undefined,
      title: out.length === 0 ? (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim().slice(0, 60) : undefined,
      hasR2: out.length === 0 ? html.includes('r2.') : undefined,
      snippet: out.length === 0 ? html.replace(/\s+/g, ' ').slice(0, 220) : undefined,
    });
  }

  return out;
}

async function resolveFastdl(url, budget) {
  const res = await budgetedFetch(budget, url, { headers: browserHeaders() }, 9000);
  if (!res || !res.ok) return null;
  const txt = await res.text().catch(() => '');
  const reurl = (txt.match(/var\s+reurl\s*=\s*"([^"]+)"/) ||
    txt.match(/'(https:\/\/fastdl[^']*dl\.php\?link=[^']+)'/))?.[1];
  if (!reurl) return null;

  let carrier = reurl;
  const rm = reurl.match(/[?&]r=([A-Za-z0-9+/=_-]+)/);
  if (rm?.[1]) {
    try {
      carrier = b64DecodeUtf8(rm[1]);
    } catch {}
  }
  const lm = carrier.match(/link=(https?:\/\/[^&"']+)/);
  if (!lm?.[1]) return null;
  try {
    const direct = decodeURIComponent(lm[1]);
    return direct.startsWith('http') ? direct : null;
  } catch {
    return null;
  }
}

async function resolveHubcloud(url, budget) {
  const res = await budgetedFetch(budget, url, { headers: browserHeaders() }, 9000);
  if (!res || !res.ok) return [];
  const html = await res.text().catch(() => '');
  const headerMatch = html.match(/<div[^>]*class=["'][^"']*card-header[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (headerMatch && /\.(zip|rar|7z)\s*$/i.test(stripTags(headerMatch[1]))) return [];

  const genAnchor = extractAnchors(html).find(a => /generate/i.test(a.label));
  if (!genAnchor) return [];
  const genUrl = genAnchor.href.startsWith('http') ? genAnchor.href : `${originOf(res.url || url)}${genAnchor.href.startsWith('/') ? '' : '/'}${genAnchor.href}`;
  const genRes = await budgetedFetch(budget, genUrl, { headers: browserHeaders(res.url || url) }, 9000);
  if (!genRes || !genRes.ok) return [];
  const genHtml = await genRes.text().catch(() => '');

  const out = [];
  const seen = new Set();
  for (const { href, label } of extractAnchors(genHtml)) {
    if (BUTTON_JUNK_RE.test(href)) continue;
    const sName = serverNameOf(label, href);
    if (!sName) continue;
    if ((sName === 'FSLv2' || sName === 'FSL') && !seen.has(href)) {
      seen.add(href);
      out.push({ name: sName, url: href });
    } else if (sName === 'PixelDrain') {
      const api = pixelApiUrl(href);
      if (!seen.has(api)) {
        seen.add(api);
        out.push({ name: sName, url: api });
      }
    }
  }
  return out;
}

async function resolveFilepress(url, budget) {
  const idMatch = url.match(/\/file\/([a-f0-9]{16,40})/i);
  if (!idMatch?.[1]) return null;
  const id = idMatch[1];

  for (const base of ['https://new4.filepress.lat', 'https://filebee.xyz']) {
    if (!budget.canSpend(2)) break;
    const hdrs = browserHeaders(`${base}/`, {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: base,
    });
    const r1 = await budgetedFetch(budget, `${base}/api/file/downlaod/`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ captchaValue: '', id, method: 'indexDownlaod' }),
    }, 8000);
    if (!r1 || !r1.ok) continue;
    const j1 = await r1.json().catch(() => null);
    const taskId = j1?.status && typeof j1.data === 'string' ? j1.data : null;
    if (!taskId || !/^[a-f0-9]{16,40}$/i.test(taskId)) continue;

    const r2 = await budgetedFetch(budget, `${base}/api/file/downlaod2/`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ captchaValue: null, id: taskId, method: 'indexDownlaod' }),
    }, 10000);
    if (!r2 || !r2.ok) continue;
    const j2 = await r2.json().catch(() => null);
    if (!j2?.status) continue;
    if (typeof j2.data === 'string' && j2.data.startsWith('http')) return j2.data;
    if (Array.isArray(j2.data)) {
      const hit = j2.data.find(x => typeof x === 'string' && x.startsWith('http'));
      if (hit) return hit;
    }
  }
  return null;
}

async function resolveServerHref(href, budget, trace = null) {
  if (!href || !href.startsWith('http') || DEAD_HOSTS_RE.test(href)) return [];
  const host = hostOf(href);
  try {
    if (host.includes('vcloud')) return await resolveVcloud(href, budget, trace);
    if (host.includes('fastdl')) {
      const d = await resolveFastdl(href, budget);
      return d ? [{ name: 'G-Direct', url: d }] : [];
    }
    if (host.includes('hubcloud')) return await resolveHubcloud(href, budget);
    if (host.includes('filebee') || host.includes('filepress') || host.includes('fpgo')) {
      const d = await resolveFilepress(href, budget);
      return d ? [{ name: 'Filepress', url: d }] : [];
    }
    if (host.includes('gofile')) {
      const d = await resolveGofile(href, budget);
      return d ? [{ name: 'GoFile', url: d }] : [];
    }
    if (host.includes('gpdl')) {
      const d = await resolveGpdl(href, budget);
      return d ? [{ name: '10Gbps', url: d }] : [];
    }
    if (host.includes('.r2.cloudflarestorage.com')) return [{ name: 'FSLv2', url: href }];
    if (host.includes('.r2.dev')) return [{ name: 'FSL', url: href }];
    if (host.includes('pixeldrain')) return [{ name: 'PixelDrain', url: pixelApiUrl(href) }];
  } catch {}
  return [];
}

async function isMirrorAlive(url, budget, trace = null, allowCfChallenge = false) {
  if (!url || !url.startsWith('http')) return false;
  if (TRUSTED_CDN_RE.test(url)) return true;
  if (allowCfChallenge) return true;
  if (!budget.canSpend(1)) return false;

  // Use standard fetch (NOT socketHttpRequest, which buffers the full body!)
  // so Range responses and redirects return headers immediately.
  const res = await budgetedFetch(budget, url, {
    headers: browserHeaders(null, { Range: 'bytes=0-1023' }),
    redirect: 'manual',
  }, 5000, false, trace, 'alive');
  if (!res) return false;
  const loc = res.headers?.get?.('location') || '';
  const status = res.status;
  try { res.body?.cancel?.(); } catch {}
  if (trace) {
    trace.push({ step: 'alive:detail', host: hostOf(url), status, locHost: loc ? hostOf(loc) : undefined, contentType: res.headers?.get?.('content-type') || undefined });
  }
  return status >= 200 && status < 400;
}

function selectTargetGroups(groups = [], preferredQualities = []) {
  if (!Array.isArray(groups) || groups.length === 0) return [];
  const wanted = new Set(
    (Array.isArray(preferredQualities) ? preferredQualities : [])
      .map(q => parseQualityValue(String(q)))
      .filter(n => n > 0)
  );

  // Deduplicate by quality keeping the richest group (prefer V-Cloud / x264 / non-DV / bigger size)
  const sortGroups = (list) => [...list].sort((a, b) => {
    const qDiff = (b.qualityValue || 0) - (a.qualityValue || 0);
    if (qDiff !== 0) return qDiff;
    const aDv = /\bdv\b|dolby\s*vision/i.test(a.label) ? 1 : 0;
    const bDv = /\bdv\b|dolby\s*vision/i.test(b.label) ? 1 : 0;
    if (aDv !== bDv) return aDv - bDv;
    return (b.sizeBytes || 0) - (a.sizeBytes || 0);
  });

  if (wanted.size > 0) {
    const matched = sortGroups(groups.filter(g => wanted.has(g.qualityValue)));
    if (matched.length > 0) {
      const picked = [];
      const seenQ = new Set();
      for (const g of matched) {
        const key = g.qualityValue || g.label;
        if (seenQ.has(key)) continue;
        seenQ.add(key);
        picked.push(g);
      }
      return picked;
    }
  }

  // Fallback to best available (at most top 2 qualities to preserve subrequest budget)
  const picked = [];
  const seenQ = new Set();
  for (const g of sortGroups(groups)) {
    const key = g.qualityValue || g.label;
    if (seenQ.has(key)) continue;
    seenQ.add(key);
    picked.push(g);
    if (picked.length >= 2) break;
  }
  return picked;
}

function orderServerHrefs(links = []) {
  const rank = (item) => {
    const h = item.href.toLowerCase();
    const l = item.label.toLowerCase();
    if (h.includes('vcloud') || l.includes('v-cloud')) return 0;
    if (h.includes('nexdrive')) return 1;
    if (h.includes('hubcloud')) return 2;
    if (h.includes('fastdl') || l.includes('g-direct')) return 3;
    if (h.includes('filepress') || h.includes('filebee')) return 4;
    if (h.includes('gofile')) return 5;
    if (h.includes('gpdl')) return 6;
    if (h.includes('pixeldrain')) return 7;
    return 8;
  };
  return [...links].sort((a, b) => rank(a) - rank(b));
}

async function resolveGroupStreams(group, isMovie, targetEpisode, driveCache, budget, trace = null) {
  const results = [];
  const seenUrls = new Set();

  const fetchDrive = async (url) => {
    if (driveCache.has(url)) return driveCache.get(url);
    const res = await budgetedFetch(budget, url, { headers: browserHeaders('https://nexdrive.beer/') }, 10000, true, trace, 'nexdrive');
    if (!res || !res.ok) return null;
    const html = await res.text().catch(() => '');
    if (!html || isCfChallenge(res, html) || /file\s+(?:is\s+)?deleted|not\s+found/i.test(html.slice(0, 4000))) {
      if (trace && isCfChallenge(res, html)) trace.push({ step: 'nexdrive', host: hostOf(url), cfChallenge: true });
      return null;
    }
    const page = parseDrivePage(html);
    driveCache.set(url, page);
    return page;
  };

  const getTargets = (page) => {
    if (!page) return [];
    if (!isMovie && targetEpisode > 0) {
      if (page.episodes.has(targetEpisode)) return page.episodes.get(targetEpisode);
      return page.episodes.size === 0 ? page.servers : [];
    }
    return page.servers;
  };

  const tryHref = async (href, depth = 0) => {
    if (!budget.canSpend(1) || results.length >= 2) return;
    if (/nexdrive/i.test(href) && depth < 2) {
      const page = await fetchDrive(href);
      const targets = orderServerHrefs(getTargets(page));
      for (const t of targets) {
        if (results.some(r => TRUSTED_CDN_RE.test(r.streamUrl))) break;
        if (!budget.canSpend(1)) break;
        await tryHref(t.href, depth + 1);
      }
      return;
    }

    const mirrors = await resolveServerHref(href, budget, trace);
    for (const mirror of mirrors) {
      if (!mirror?.url || seenUrls.has(mirror.url)) continue;
      seenUrls.add(mirror.url);
      const alive = await isMirrorAlive(mirror.url, budget, trace, Boolean(mirror.trustOnCfChallenge));
      if (!alive) continue;

      const qualityVal = group.qualityValue || 0;
      const qualityLabel = qualityVal ? `${qualityVal}p` : 'Auto';
      const sizeBytes = group.sizeBytes || 0;
      const estDurationSec = isMovie ? 7200 : 2700;
      const bandwidth = sizeBytes > 0
        ? Math.round((sizeBytes * 8) / estDurationSec)
        : (qualityVal >= 2160 ? 12000000 : qualityVal >= 1080 ? 3500000 : 1500000);

      results.push({
        serverName: 'Nuvibox',
        mirrorName: mirror.name,
        streamUrl: mirror.url,
        format: /\.mp4(\?|$)/i.test(mirror.url) ? 'MP4' : 'MKV',
        audioLanguage: group.audioLanguage || 'English',
        quality: qualityLabel,
        qualityValue: qualityVal,
        sizeBytes,
        durationSec: estDurationSec,
        bandwidth,
        subtitles: [],
        headers: {},
      });

      // One verified trusted mirror per quality group is fast and avoids burning subrequests
      if (TRUSTED_CDN_RE.test(mirror.url) || mirror.trustOnCfChallenge) break;
    }
  };

  for (const link of orderServerHrefs(group.urls)) {
    if (results.some(r => TRUSTED_CDN_RE.test(r.streamUrl))) break;
    if (!budget.canSpend(1)) break;
    await tryHref(link.href, 0);
  }

  return results;
}

async function fetchStreams({
  mediaInfo,
  titles = [],
  preferredLanguages = ['all'],
  preferredQualities = ['1080p', '720p'],
  debugTrace = null,
} = {}) {
  const budget = createBudget(MAX_SUBREQUESTS_PER_FETCH);

  try {
    const isMovie = mediaInfo?.mediaType === 'movie';
    const targetType = isMovie ? 'movie' : 'series';
    const targetSeason = isMovie ? 0 : (mediaInfo?.season || 1);
    const targetEpisode = isMovie ? 0 : (mediaInfo?.episode || 1);
    const targetYear = mediaInfo?.seasonYear || null;
    const targetImdbId = mediaInfo?.imdbId ? String(mediaInfo.imdbId).toLowerCase() : null;

    const queryCandidates = [
      mediaInfo?.titles?.baseEnglish,
      mediaInfo?.titles?.english,
      ...(Array.isArray(titles) ? titles : []),
    ].filter((q, i, arr) => q && typeof q === 'string' && arr.indexOf(q) === i);

    if (queryCandidates.length === 0) return [];

    await refreshDomains(budget, debugTrace);

    const primaryQuery = queryCandidates[0];
    const searchArrays = await Promise.all(
      SITES.map(site => tsSearchSite(site, primaryQuery, budget, debugTrace))
    );
    let candidates = searchArrays.flat();

    if (candidates.length === 0 && queryCandidates[1] && budget.canSpend(2)) {
      const retryArrays = await Promise.all(
        SITES.map(site => tsSearchSite(site, queryCandidates[1], budget, debugTrace))
      );
      candidates = retryArrays.flat();
    }

    if (debugTrace) {
      debugTrace.push({ step: 'search_summary', query: primaryQuery, domains: SITES.map(s => s.base), hits: candidates.length });
    }

    if (candidates.length === 0) return [];

    const scored = candidates
      .map(cand => ({
        cand,
        score: scoreVegaCandidate(cand, queryCandidates, targetType, targetYear, targetSeason),
      }))
      .filter(x => x.score >= 50)
      .sort((a, b) => b.score - a.score);

    if (debugTrace) {
      debugTrace.push({ step: 'scored', count: scored.length, top: scored.slice(0, 2).map(x => ({ title: x.cand.rawTitle.slice(0, 60), score: x.score, url: x.cand.url })) });
    }

    if (scored.length === 0) return [];

    // Try up to top 2 candidates; verify IMDb ID when present on the detail page
    let chosenDetail = null;
    let chosenCand = null;

    for (const { cand } of scored.slice(0, 2)) {
      if (!budget.canSpend(1)) break;
      const res = await budgetedFetch(budget, cand.url, {
        headers: browserHeaders(`${cand.site.base}/`),
      }, 10000, true, debugTrace, 'detail');
      if (!res || !res.ok) continue;
      const html = await res.text().catch(() => '');
      if (!html || isCfChallenge(res, html)) {
        if (debugTrace) debugTrace.push({ step: 'detail', host: hostOf(cand.url), cfChallenge: true });
        continue;
      }

      const parsed = parseDetailHtml(html, cand.rawTitle);
      if (parsed.imdbId && targetImdbId && parsed.imdbId !== targetImdbId) {
        if (debugTrace) debugTrace.push({ step: 'detail_imdb_mismatch', got: parsed.imdbId, want: targetImdbId });
        // Explicit IMDb mismatch (e.g., spin-off or remake) — skip
        continue;
      }

      const groups = isMovie
        ? parsed.movieGroups
        : (parsed.seasons.find(s => s.number === targetSeason)?.groups || []);

      if (debugTrace) {
        debugTrace.push({ step: 'detail_parsed', movieGroups: parsed.movieGroups.length, seasons: parsed.seasons.length, matchedGroups: groups.length });
      }

      if (groups.length === 0) continue;

      chosenDetail = parsed;
      chosenCand = cand;
      break;
    }

    if (!chosenDetail || !chosenCand) return [];

    const availableGroups = isMovie
      ? chosenDetail.movieGroups
      : (chosenDetail.seasons.find(s => s.number === targetSeason)?.groups || []);

    const targetGroups = selectTargetGroups(availableGroups, preferredQualities);
    if (targetGroups.length === 0) return [];

    const driveCache = new Map();
    const allStreams = [];
    const seenStreamUrls = new Set();

    // Resolve target quality groups (sequential if tight budget, parallel up to 2)
    for (let i = 0; i < targetGroups.length; i += 2) {
      if (!budget.canSpend(1)) break;
      const batch = targetGroups.slice(i, i + 2);
      const batchResults = await Promise.all(
        batch.map(g => resolveGroupStreams(g, isMovie, targetEpisode, driveCache, budget, debugTrace))
      );
      for (const list of batchResults) {
        for (const st of list) {
          if (st?.streamUrl && !seenStreamUrls.has(st.streamUrl)) {
            seenStreamUrls.add(st.streamUrl);
            allStreams.push(st);
          }
        }
      }
    }

    allStreams.sort((a, b) => {
      const qDiff = (b.qualityValue || 0) - (a.qualityValue || 0);
      if (qDiff !== 0) return qDiff;
      const aEng = /english/i.test(a.audioLanguage) ? 0 : 1;
      const bEng = /english/i.test(b.audioLanguage) ? 0 : 1;
      return aEng - bEng;
    });

    return allStreams;
  } catch (err) {
    console.warn('[VegaMovies Warning]:', err.message);
    return [];
  }
}

module.exports = {
  fetchStreams,
  cleanPostTitle,
  parseQualityValue,
  parseSizeBytes,
  parseAudioLanguage,
  parseSeasonRange,
  parseDetailHtml,
  parseDrivePage,
  scoreVegaCandidate,
  refreshDomains,
};
