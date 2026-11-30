const { fetchWithTimeout, BROWSER_USER_AGENT } = require('./utils/http');

const IN_MEMORY_CACHE = new Map();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_UA = BROWSER_USER_AGENT;

function safeDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function parseMediaId(type, rawId) {
  if (!rawId || typeof rawId !== 'string') return null;

  let cleanId = safeDecode(rawId.trim());
  if (cleanId.endsWith('.json')) {
    cleanId = cleanId.slice(0, -5);
  }

  if (!cleanId.startsWith('tt')) {
    return null;
  }

  const parts = cleanId.split(':');
  const imdbId = parts[0].toLowerCase();
  const isSeries = type === 'series' || parts.length >= 3;
  const season = isSeries ? (parseInt(parts[1], 10) || 1) : 0;
  const episode = isSeries ? (parseInt(parts[2], 10) || 1) : 0;

  return {
    imdbId,
    mediaType: isSeries ? 'series' : 'movie',
    season,
    episode,
    rawId: cleanId,
  };
}

async function fetchCinemeta(imdbId, type = 'series', timeoutMs = 4500) {
  try {
    const res = await fetchWithTimeout(
      `https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`,
      { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA } },
      timeoutMs
    );
    if (!res.ok) return null;
    const json = await res.json();
    return json?.meta || null;
  } catch {
    return null;
  }
}

async function fetchTmdbFind(imdbId, timeoutMs = 4500) {
  const tmdbKey = (typeof process !== 'undefined' && process.env?.TMDB_KEY) || '41b2e452a32c2560383a8b429be1be33';
  if (!tmdbKey) return null;
  try {
    const url = `https://api.themoviedb.org/3/find/${imdbId}?api_key=${tmdbKey}&external_source=imdb_id`;
    const res = await fetchWithTimeout(
      url,
      { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA } },
      timeoutMs
    );
    if (!res.ok) return null;
    const json = await res.json();
    const tv = json.tv_results?.[0];
    const movie = json.movie_results?.[0];
    if (tv?.id) {
      return {
        tmdbId: tv.id,
        type: 'series',
        name: tv.name,
        originalName: tv.original_name || null,
        releaseDate: tv.first_air_date || null,
      };
    }
    if (movie?.id) {
      return {
        tmdbId: movie.id,
        type: 'movie',
        name: movie.title,
        originalName: movie.original_title || null,
        releaseDate: movie.release_date || null,
      };
    }
  } catch {}
  return null;
}

async function getCachedMedia(type, rawId) {
  const key = `${type}:${rawId}`;
  const mem = IN_MEMORY_CACHE.get(key);
  if (mem && Date.now() - mem.timestamp < CACHE_TTL_MS) {
    return mem.data;
  }
  if (typeof caches !== 'undefined' && caches.default) {
    try {
      const syntheticUrl = `https://internal-moviebox-cache/v1/${type}/${encodeURIComponent(rawId)}`;
      const cachedRes = await caches.default.match(syntheticUrl);
      if (cachedRes && cachedRes.ok) {
        const data = await cachedRes.json();
        if (data) {
          IN_MEMORY_CACHE.set(key, { data, timestamp: Date.now() });
          return data;
        }
      }
    } catch {}
  }
  return null;
}

async function setCachedMedia(type, rawId, data) {
  if (!data) return;
  const key = `${type}:${rawId}`;
  IN_MEMORY_CACHE.set(key, { data, timestamp: Date.now() });
  if (typeof caches !== 'undefined' && caches.default) {
    try {
      const syntheticUrl = `https://internal-moviebox-cache/v1/${type}/${encodeURIComponent(rawId)}`;
      await caches.default.put(
        syntheticUrl,
        new Response(JSON.stringify(data), {
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400' },
        })
      );
    } catch {}
  }
}

async function resolveMedia(type, rawId) {
  const parsed = parseMediaId(type, rawId);
  if (!parsed) return null;

  const cached = await getCachedMedia(parsed.mediaType, parsed.rawId);
  if (cached) return cached;

  const [cinemetaRes, tmdbRes] = await Promise.allSettled([
    fetchCinemeta(parsed.imdbId, parsed.mediaType, 4500),
    fetchTmdbFind(parsed.imdbId, 4500),
  ]);

  const cinemeta = cinemetaRes.status === 'fulfilled' ? cinemetaRes.value : null;
  const tmdb = tmdbRes.status === 'fulfilled' ? tmdbRes.value : null;

  const rawTitle = cinemeta?.name || tmdb?.name;
  if (!rawTitle) return null;

  const baseTitle = rawTitle.replace(/\s*\(\d{4}\)$/, '').trim() || rawTitle;
  const yearMatch = String(cinemeta?.year || cinemeta?.releaseInfo || tmdb?.releaseDate || '').match(/\d{4}/);
  const seasonYear = yearMatch ? parseInt(yearMatch[0], 10) : null;

  let episodeTitle = null;
  if (parsed.mediaType === 'series' && Array.isArray(cinemeta?.videos)) {
    const targetVideo = cinemeta.videos.find(
      v => v.season === parsed.season && (v.episode === parsed.episode || v.number === parsed.episode)
    );
    episodeTitle = targetVideo?.name || targetVideo?.title || null;
  }

  const aliases = Array.isArray(cinemeta?.aliases) ? cinemeta.aliases : [];
  const searchTitles = [...new Set([baseTitle, tmdb?.name, tmdb?.originalName, ...aliases].filter(Boolean))];

  const resolved = {
    imdbId: parsed.imdbId,
    tmdbId: tmdb?.tmdbId || cinemeta?.moviedb_id || null,
    mediaType: parsed.mediaType,
    title: baseTitle,
    searchTitles,
    season: parsed.season,
    episode: parsed.episode,
    seasonYear,
    episodeTitle,
    titles: {
      english: baseTitle,
      baseEnglish: baseTitle,
      synonyms: aliases,
    },
  };

  await setCachedMedia(parsed.mediaType, parsed.rawId, resolved);
  return resolved;
}

function clearResolverCache() {
  const count = IN_MEMORY_CACHE.size;
  IN_MEMORY_CACHE.clear();
  return count;
}

module.exports = {
  safeDecode,
  parseMediaId,
  resolveMedia,
  fetchCinemeta,
  fetchTmdbFind,
  clearResolverCache,
};
