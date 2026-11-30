const QUALITY_RANKS = {
  '4k': 2160,
  '2160p': 2160,
  '1440p': 1440,
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
  '360p': 360,
};

function parseQualityRank(stream) {
  const q = String(stream._meta?.quality || stream.title || stream.name || '').toLowerCase();
  for (const [key, val] of Object.entries(QUALITY_RANKS)) {
    if (q.includes(key)) return val;
  }
  return 0;
}

function parseBandwidth(stream) {
  if (typeof stream._meta?.bandwidth === 'number' && stream._meta.bandwidth > 0) {
    return stream._meta.bandwidth;
  }
  const match = (stream.title || '').match(/([\d.]+)\s*(?:mbps|Mbps)/);
  if (match) return parseFloat(match[1]) * 1000000;
  return 0;
}

function isEnglishStream(stream) {
  const lang = String(stream._meta?.audioLanguage || stream.name || '').toLowerCase();
  return lang.includes('english') ? 0 : 1;
}

function sortStreams(streams, sortMode = 'english_first') {
  if (!Array.isArray(streams) || streams.length <= 1) return streams || [];

  const notices = [];
  const playable = [];
  for (const s of streams) {
    if (s.name?.includes('Notice')) notices.push(s);
    else playable.push(s);
  }

  playable.forEach((s, idx) => { s._sortIndex = idx; });

  switch (sortMode) {
    case 'quality_desc':
      playable.sort((a, b) => {
        const qDiff = parseQualityRank(b) - parseQualityRank(a);
        if (qDiff !== 0) return qDiff;
        const eDiff = isEnglishStream(a) - isEnglishStream(b);
        if (eDiff !== 0) return eDiff;
        return a._sortIndex - b._sortIndex;
      });
      break;

    case 'quality_asc':
      playable.sort((a, b) => {
        const qDiff = parseQualityRank(a) - parseQualityRank(b);
        if (qDiff !== 0) return qDiff;
        const eDiff = isEnglishStream(a) - isEnglishStream(b);
        if (eDiff !== 0) return eDiff;
        return a._sortIndex - b._sortIndex;
      });
      break;

    case 'bitrate_desc':
      playable.sort((a, b) => {
        const bwDiff = parseBandwidth(b) - parseBandwidth(a);
        if (bwDiff !== 0) return bwDiff;
        return parseQualityRank(b) - parseQualityRank(a) || (a._sortIndex - b._sortIndex);
      });
      break;

    case 'english_first':
    default:
      playable.sort((a, b) => {
        const eDiff = isEnglishStream(a) - isEnglishStream(b);
        if (eDiff !== 0) return eDiff;
        const qDiff = parseQualityRank(b) - parseQualityRank(a);
        if (qDiff !== 0) return qDiff;
        return a._sortIndex - b._sortIndex;
      });
      break;
  }

  for (const s of playable) {
    delete s._sortIndex;
    delete s._meta;
  }

  return [...notices, ...playable];
}

module.exports = { sortStreams };
