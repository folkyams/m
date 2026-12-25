const vegamovies = require('./vegamovies');
// Temporarily disable outbound stream fetching while sources are under maintenance.
// Set MAINTENANCE_MODE = false to re-enable VegaMovies.
const MAINTENANCE_MODE = true;
const { formatMovieBoxStream } = require('../utils/formatter');
const { sortStreams } = require('../utils/sorter');
const { cache } = require('../lib/cache');
const { VALID_QUALITIES } = require('../configHelper');

function getEffectiveTimeoutMs(config) {
  let sec = config?.providerTimeout || config?.timeout;
  if (typeof sec !== 'number' || isNaN(sec)) sec = 25;
  const ms = sec < 100 ? sec * 1000 : sec;
  return Math.min(30000, Math.max(3000, Math.round(ms)));
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function matchesRequestedLanguage(audioLanguage, requestedLanguages = ['all']) {
  if (!Array.isArray(requestedLanguages) || requestedLanguages.length === 0 || requestedLanguages.includes('all')) {
    return true;
  }
  const tokens = String(audioLanguage || '')
    .toLowerCase()
    .split(/[,/+&|;-]+/)
    .map(t => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;
  return requestedLanguages.some(lang =>
    tokens.some(tok => tok === lang || tok.startsWith(lang) || lang.startsWith(tok.slice(0, 3)))
  );
}

async function aggregateStreams({
  mediaInfo,
  config = {},
  proxyBase = null,
  originBase = null,
  videoProxyBase = undefined,
  subProxyBase = undefined,
}) {
  if (!mediaInfo || MAINTENANCE_MODE) return [];

  const requestedLanguages = Array.isArray(config.languages) && config.languages.length > 0
    ? config.languages.map(l => String(l).trim().toLowerCase())
    : ['all'];
  const langScope = requestedLanguages.includes('all') ? 'all' : [...requestedLanguages].sort().join(',');

  const rawQualities = Array.isArray(config.qualities) && config.qualities.length > 0
    ? config.qualities
    : ['1080p', '720p'];
  const requestedQualities = [...new Set(rawQualities.map(q => String(q).toLowerCase()))]
    .filter(q => VALID_QUALITIES.includes(q));
  if (requestedQualities.length === 0) requestedQualities.push('1080p', '720p');
  const qualScope = [...requestedQualities].sort().join(',');

  const effectiveTimeoutMs = getEffectiveTimeoutMs(config);
  const season = mediaInfo.season || 0;
  const episode = mediaInfo.episode || 0;
  const title = mediaInfo.title || mediaInfo.titles?.english || 'Unknown';
  const cacheKey = `${mediaInfo.imdbId}:${mediaInfo.mediaType}:${season}:${episode}:${langScope}:${qualScope}`;

  let rawStreams = cache.get(cacheKey);
  if (!rawStreams) {
    rawStreams = await withTimeout(
      vegamovies.fetchStreams({
        mediaInfo,
        titles: mediaInfo.searchTitles || [title],
        preferredLanguages: requestedLanguages,
        preferredQualities: requestedQualities,
      }),
      effectiveTimeoutMs,
      'Nuvibox'
    ).catch(err => {
      console.warn('[Nuvibox Aggregator Warning]:', err.message);
      return [];
    });
    if (Array.isArray(rawStreams) && rawStreams.length > 0) {
      cache.set(cacheKey, rawStreams);
    }
  }

  if (!Array.isArray(rawStreams) || rawStreams.length === 0) {
    return [];
  }

  const userSubs = config.subs || config.preferredSubs || ['eng'];
  const effectiveProxyBase = originBase || proxyBase;
  const resolvedVideoProxyBase = videoProxyBase !== undefined ? videoProxyBase : effectiveProxyBase;
  const resolvedSubProxyBase = subProxyBase !== undefined ? subProxyBase : effectiveProxyBase;

  const byLang = new Map();
  for (const s of rawStreams) {
    if (!s?.streamUrl) continue;
    const lang = s.audioLanguage || 'English';
    if (!matchesRequestedLanguage(lang, requestedLanguages)) continue;
    if (!byLang.has(lang)) byLang.set(lang, []);
    byLang.get(lang).push(s);
  }

  const formattedStreams = [];

  for (const [lang, langStreams] of byLang.entries()) {
    const emittedForLang = new Set();

    for (const qTarget of requestedQualities) {
      const picked = langStreams.find(s => String(s.quality || '').toLowerCase() === qTarget);
      if (!picked || emittedForLang.has(picked.quality)) continue;
      emittedForLang.add(picked.quality);

      const formatted = formatMovieBoxStream(picked, mediaInfo, {
        proxyBase: effectiveProxyBase,
        videoProxyBase: resolvedVideoProxyBase,
        subProxyBase: resolvedSubProxyBase,
        subs: userSubs,
      });
      formatted._meta = {
        quality: picked.quality,
        audioLanguage: lang,
        bandwidth: picked.bandwidth,
      };
      formattedStreams.push(formatted);
    }

    if (emittedForLang.size === 0 && langStreams.length > 0) {
      const fallback = langStreams[0];
      const formatted = formatMovieBoxStream(fallback, mediaInfo, {
        proxyBase: effectiveProxyBase,
        videoProxyBase: resolvedVideoProxyBase,
        subProxyBase: resolvedSubProxyBase,
        subs: userSubs,
      });
      formatted._meta = {
        quality: fallback.quality,
        audioLanguage: lang,
        bandwidth: fallback.bandwidth,
      };
      formattedStreams.push(formatted);
    }
  }

  return sortStreams(formattedStreams, config.sort || 'english_first');
}

async function debugAggregateStreams({
  mediaInfo,
  config = {},
  proxyBase = null,
  originBase = null,
  videoProxyBase = undefined,
  subProxyBase = undefined,
}) {
  const t0 = Date.now();
  if (MAINTENANCE_MODE) {
    return {
      resolvedMedia: mediaInfo,
      streams: [],
      totalStreams: 0,
      rawCount: 0,
      trace: [{ step: 'maintenance', active: true }],
      totalTimeMs: Date.now() - t0,
    };
  }
  const debugTrace = [];
  const requestedLanguages = Array.isArray(config.languages) && config.languages.length > 0
    ? config.languages.map(l => String(l).trim().toLowerCase())
    : ['all'];
  const rawQualities = Array.isArray(config.qualities) && config.qualities.length > 0
    ? config.qualities
    : ['1080p', '720p'];
  const requestedQualities = [...new Set(rawQualities.map(q => String(q).toLowerCase()))]
    .filter(q => VALID_QUALITIES.includes(q));
  if (requestedQualities.length === 0) requestedQualities.push('1080p', '720p');

  const rawStreams = await vegamovies.fetchStreams({
    mediaInfo,
    titles: mediaInfo.searchTitles || [mediaInfo.title || ''],
    preferredLanguages: requestedLanguages,
    preferredQualities: requestedQualities,
    debugTrace,
  });
  const effectiveProxyBase = originBase || proxyBase;
  const resolvedVideoProxyBase = videoProxyBase !== undefined ? videoProxyBase : effectiveProxyBase;
  const resolvedSubProxyBase = subProxyBase !== undefined ? subProxyBase : effectiveProxyBase;
  const userSubs = config.subs || config.preferredSubs || ['eng'];

  const filtered = rawStreams
    .filter(s => s?.streamUrl && matchesRequestedLanguage(s.audioLanguage || 'English', requestedLanguages))
    .map(s => {
      const formatted = formatMovieBoxStream(s, mediaInfo, {
        proxyBase: effectiveProxyBase,
        videoProxyBase: resolvedVideoProxyBase,
        subProxyBase: resolvedSubProxyBase,
        subs: userSubs,
      });
      formatted._meta = { quality: s.quality, audioLanguage: s.audioLanguage, bandwidth: s.bandwidth };
      return formatted;
    });
  const streams = sortStreams(filtered, config.sort || 'english_first');
  return {
    resolvedMedia: mediaInfo,
    streams,
    totalStreams: streams.length,
    rawCount: rawStreams.length,
    trace: debugTrace,
    totalTimeMs: Date.now() - t0,
  };
}

module.exports = {
  aggregateStreams,
  debugAggregateStreams,
  getEffectiveTimeoutMs,
};
