const { normalizeQuality, formatQualityLabel } = require('./quality');
const { encodeProxyData } = require('./proxy');

function toIso6392(codeOrName) {
  if (!codeOrName) return null;
  const s = String(codeOrName).trim().toLowerCase();
  if (!s) return null;

  const direct = {
    en: 'eng', eng: 'eng', english: 'eng',
    es: 'spa', spa: 'spa', spanish: 'spa', español: 'spa', espanol: 'spa', esla: 'spa',
    fr: 'fre', fre: 'fre', fra: 'fre', french: 'fre', français: 'fre', francais: 'fre',
    de: 'ger', ger: 'ger', deu: 'ger', german: 'ger', deutsch: 'ger',
    pt: 'por', por: 'por', portuguese: 'por', português: 'por', portugues: 'por', 'pt-br': 'por', ptbr: 'por',
    it: 'ita', ita: 'ita', italian: 'ita', italiano: 'ita',
    ru: 'rus', rus: 'rus', russian: 'rus', 'русский': 'rus',
    ja: 'jpn', jpn: 'jpn', japanese: 'jpn', '日本語': 'jpn',
    zh: 'chi', chi: 'chi', zho: 'chi', chinese: 'chi', '中文': 'chi', '简体中文': 'chi', '繁體中文': 'chi',
    ar: 'ara', ara: 'ara', arb: 'ara', arabic: 'ara', 'العربية': 'ara', 'اَلْعَرَبِيَّةُ': 'ara',
    hi: 'hin', hin: 'hin', hindi: 'hin', 'हिन्दी': 'hin',
    ko: 'kor', kor: 'kor', korean: 'kor', '한국어': 'kor',
    id: 'ind', in: 'ind', in_id: 'ind', ind: 'ind', indonesian: 'ind',
    th: 'tha', tha: 'tha', thai: 'tha', 'ไทย': 'tha',
    vi: 'vie', vie: 'vie', vietnamese: 'vie', 'tiếng việt': 'vie',
    tr: 'tur', tur: 'tur', turkish: 'tur', 'türkçe': 'tur',
    bn: 'ben', ben: 'ben', bengali: 'ben', 'বাংলা': 'ben',
    fil: 'fil', tl: 'fil', filipino: 'fil', tagalog: 'fil',
    ms: 'may', msa: 'may', may: 'may', malay: 'may',
    pa: 'pan', pan: 'pan', punjabi: 'pan', 'ਪੰਜਾਬੀ': 'pan',
    ur: 'urd', urd: 'urd', urdu: 'urd', 'اُردُو': 'urd',
    ta: 'tam', tam: 'tam', tamil: 'tam',
    te: 'tel', tel: 'tel', telugu: 'tel',
    ml: 'mal', mal: 'mal', malayalam: 'mal',
    kn: 'kan', kan: 'kan', kannada: 'kan',
    mr: 'mar', mar: 'mar', marathi: 'mar',
    pl: 'pol', pol: 'pol', polish: 'pol',
    nl: 'dut', nld: 'dut', dut: 'dut', dutch: 'dut',
    sv: 'swe', swe: 'swe', swedish: 'swe',
    no: 'nor', nor: 'nor', norwegian: 'nor',
    da: 'dan', dan: 'dan', danish: 'dan',
    fi: 'fin', fin: 'fin', finnish: 'fin',
    el: 'gre', ell: 'gre', gre: 'gre', greek: 'gre',
    he: 'heb', iw: 'heb', heb: 'heb', hebrew: 'heb',
    uk: 'ukr', ukr: 'ukr', ukrainian: 'ukr',
    cs: 'cze', ces: 'cze', cze: 'cze', czech: 'cze',
    ro: 'rum', ron: 'rum', rum: 'rum', romanian: 'rum',
    hu: 'hun', hun: 'hun', hungarian: 'hun',
    fa: 'per', fas: 'per', per: 'per', persian: 'per',
    sw: 'swa', swa: 'swa', swahili: 'swa',
  };

  if (direct[s]) return direct[s];
  for (const part of s.split(/[-_]/)) {
    if (part && direct[part]) return direct[part];
  }
  if (s.includes('english')) return 'eng';
  if (s.includes('spanish') || s.includes('español')) return 'spa';
  if (s.includes('french') || s.includes('français')) return 'fre';
  if (s.includes('german') || s.includes('deutsch')) return 'ger';
  if (s.includes('portuguese') || s.includes('português')) return 'por';
  if (s.includes('italian')) return 'ita';
  if (s.includes('russian')) return 'rus';
  if (s.includes('arabic')) return 'ara';
  if (s.includes('hindi')) return 'hin';
  if (s.includes('japanese')) return 'jpn';
  if (s.includes('korean')) return 'kor';
  if (s.includes('chinese')) return 'chi';
  if (s.length === 3 && /^[a-z]{3}$/.test(s)) return s;
  return null;
}

function resolveSubtitleIsoCode(sub = {}) {
  const candidates = [sub.lang, sub.language, sub.label];
  for (const cand of candidates) {
    if (!cand || !String(cand).trim()) continue;
    const code = toIso6392(cand);
    if (code) return code;
  }
  return null;
}

function normalizeLanguageName(raw) {
  const code = toIso6392(raw);
  const map = {
    eng: 'English',
    spa: 'Spanish',
    fre: 'French',
    ger: 'German',
    por: 'Portuguese',
    ita: 'Italian',
    rus: 'Russian',
    ara: 'Arabic',
    hin: 'Hindi',
    jpn: 'Japanese',
    kor: 'Korean',
    chi: 'Chinese',
    ind: 'Indonesian',
    tha: 'Thai',
    vie: 'Vietnamese',
    tur: 'Turkish',
  };
  return map[code] || (raw ? String(raw).trim() : 'English');
}

function formatCompactBitrate(bps) {
  const num = Number(bps);
  if (!num || isNaN(num) || num <= 0) return null;
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)}mbps`;
  return `${Math.round(num / 1000)}kbps`;
}

function formatSizeMbGb(bytes) {
  const num = Number(bytes);
  if (!num || isNaN(num) || num <= 0) return null;
  const mb = num / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)}GB`;
  return `${Math.round(mb)}MB`;
}

function toTitleCaseCode(code) {
  if (!code) return '';
  const s = String(code).trim();
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

function formatMovieBoxStream(stream = {}, mediaInfo = {}, options = {}) {
  const resolution = formatQualityLabel(normalizeQuality(stream.quality || '1080p'));
  const audioLang = stream.audioLanguage || 'English';

  const baseTitle = mediaInfo.title || mediaInfo.titles?.english || 'Title';
  const isMovie = mediaInfo.mediaType === 'movie';
  const season = mediaInfo.season || 1;
  const episode = mediaInfo.episode || 1;
  const episodeTitle = mediaInfo.episodeTitle || null;
  const seasonYear = mediaInfo.seasonYear || null;

  let itemLabel;
  if (isMovie) {
    itemLabel = seasonYear && !baseTitle.includes(String(seasonYear))
      ? `${baseTitle} (${seasonYear})`
      : baseTitle;
  } else {
    const hasSeasonInTitle = new RegExp(`\\bSeason\\s*${season}\\b`, 'i').test(baseTitle);
    itemLabel = hasSeasonInTitle
      ? `${baseTitle} Episode ${episode}`
      : `${baseTitle} Season ${season} Episode ${episode}`;
    if (episodeTitle && String(episodeTitle).trim()) {
      itemLabel += ` - "${String(episodeTitle).trim()}"`;
    }
  }

  const name = `${itemLabel} • ${resolution} • ${audioLang}`;
  const line1 = 'Nuvibox';

  const userSubs = Array.isArray(options.subs) && options.subs.length > 0 ? options.subs : ['eng'];
  const preferredSubs = userSubs.map(toIso6392).filter(Boolean);
  if (preferredSubs.length === 0) preferredSubs.push('eng');
  const rawProxyBase = options.proxyBase ? String(options.proxyBase).trim().replace(/\/+$/, '') : null;
  const videoProxyBase = options.videoProxyBase !== undefined
    ? (options.videoProxyBase ? String(options.videoProxyBase).trim().replace(/\/+$/, '') : null)
    : rawProxyBase;
  const subProxyBase = options.subProxyBase !== undefined
    ? (options.subProxyBase ? String(options.subProxyBase).trim().replace(/\/+$/, '') : null)
    : rawProxyBase;
  const headers = stream.headers || {};

  const matchedSubtitles = [];
  const seenSubUrls = new Set();

  for (let idx = 0; idx < (stream.subtitles || []).length; idx++) {
    const sub = stream.subtitles[idx];
    if (!sub?.url || seenSubUrls.has(sub.url)) continue;

    const isoCode = resolveSubtitleIsoCode(sub);
    if (!isoCode || !preferredSubs.includes(isoCode)) continue;

    seenSubUrls.add(sub.url);
    const label = sub.label || normalizeLanguageName(isoCode);
    const finalSubUrl = subProxyBase
      ? `${subProxyBase}/sub-proxy/sub.vtt?url=${encodeURIComponent(sub.url)}`
      : sub.url;

    matchedSubtitles.push({
      id: sub.id || `mb-${isoCode}-${idx}`,
      url: finalSubUrl,
      lang: isoCode,
      language: isoCode,
      label,
      name: label,
      title: label,
      format: 'vtt',
      type: 'text/vtt',
      mimeType: 'text/vtt',
      kind: 'captions',
      _prefOrder: preferredSubs.indexOf(isoCode),
      _origIdx: idx,
    });
  }

  matchedSubtitles.sort((a, b) => (a._prefOrder - b._prefOrder) || (a._origIdx - b._origIdx));
  matchedSubtitles.forEach((s, i) => {
    delete s._prefOrder;
    delete s._origIdx;
    if (i === 0) s.default = true;
  });

  const subCodes = [...new Set(matchedSubtitles.map(s => toTitleCaseCode(s.lang)).filter(Boolean))];
  const subTag = subCodes.length > 0 ? `Sub: ${subCodes.join(', ')}` : null;
  const line2 = [resolution, audioLang, subTag].filter(Boolean).join(' • ');

  const bitrateStr = formatCompactBitrate(stream.bandwidth);
  const sizeStr = formatSizeMbGb(stream.sizeBytes);
  const line3 = [bitrateStr, sizeStr, 'Nuvibox'].filter(Boolean).join(' • ');

  const title = `${line1}\n${line2}\n${line3}`;

  const finalUrl = videoProxyBase
    ? `${videoProxyBase}/proxy/video?d=${encodeProxyData({ url: stream.streamUrl, headers })}`
    : stream.streamUrl;

  const behaviorHints = { notWebReady: true };
  if (!videoProxyBase && Object.keys(headers).length > 0) {
    behaviorHints.proxyHeaders = { request: headers };
  }

  return {
    name,
    title,
    url: finalUrl,
    subtitles: matchedSubtitles,
    behaviorHints,
  };
}

module.exports = {
  formatMovieBoxStream,
  toIso6392,
  normalizeLanguageName,
};
