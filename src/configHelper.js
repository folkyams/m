const VALID_SORT_MODES = [
  'english_first',
  'quality_desc',
  'quality_asc',
  'bitrate_desc',
];

const VALID_QUALITIES = ['2160p', '1080p', '720p', '480p', '360p'];

const DEFAULT_SETTINGS = {
  subs: ['eng'],
  qualities: ['1080p', '720p'],
  languages: ['english'],
  timeout: 25,
  sort: 'english_first',
};

function normalizeArrayParam(val, validList = null) {
  let list = val;
  if (!Array.isArray(list) && typeof list === 'string') {
    list = list.split(',');
  }
  if (!Array.isArray(list)) return [];
  const cleaned = list.map(s => String(s).trim().toLowerCase()).filter(Boolean);
  const filtered = validList ? cleaned.filter(item => validList.includes(item)) : cleaned;
  return [...new Set(filtered)];
}

function arraysEqualSorted(a, b) {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

function encodeCompactConfig(config = {}) {
  if (!config || typeof config !== 'object') return '';
  const parts = [];

  const subs = normalizeArrayParam(config.subs || config.preferredSubs);
  if (subs.length > 0 && !arraysEqualSorted(subs, DEFAULT_SETTINGS.subs)) {
    parts.push(`subs=${[...subs].sort().join(',')}`);
  }

  const qualities = normalizeArrayParam(config.qualities || config.includedQualities, VALID_QUALITIES);
  if (qualities.length > 0 && !arraysEqualSorted(qualities, DEFAULT_SETTINGS.qualities)) {
    parts.push(`qualities=${[...qualities].sort().join(',')}`);
  }

  const languages = normalizeArrayParam(config.languages || config.langs);
  if (languages.length > 0 && !arraysEqualSorted(languages, DEFAULT_SETTINGS.languages)) {
    parts.push(`langs=${[...languages].sort().join(',')}`);
  }

  let timeout = config.timeout || config.providerTimeout;
  if (typeof timeout === 'number' && !isNaN(timeout)) {
    timeout = Math.min(30, Math.max(3, Math.round(timeout)));
    if (timeout !== DEFAULT_SETTINGS.timeout) {
      parts.push(`timeout=${timeout}`);
    }
  }

  const sort = typeof config.sort === 'string' ? config.sort.trim().toLowerCase() : '';
  if (VALID_SORT_MODES.includes(sort) && sort !== DEFAULT_SETTINGS.sort) {
    parts.push(`sort=${sort}`);
  }

  return parts.join('|');
}

function createNormalizedConfig(raw = {}) {
  const subs = normalizeArrayParam(raw.subs || raw.preferredSubs);
  const qualities = normalizeArrayParam(raw.qualities || raw.includedQualities, VALID_QUALITIES);
  const languages = normalizeArrayParam(raw.languages || raw.langs);

  let timeout = DEFAULT_SETTINGS.timeout;
  const rawTimeout = raw.timeout ?? raw.providerTimeout;
  if (typeof rawTimeout === 'number' && !isNaN(rawTimeout)) {
    timeout = Math.min(30, Math.max(3, Math.round(rawTimeout)));
  }

  const rawSort = typeof raw.sort === 'string' ? raw.sort.trim().toLowerCase() : '';
  const sort = VALID_SORT_MODES.includes(rawSort) ? rawSort : DEFAULT_SETTINGS.sort;

  const finalSubs = subs.length > 0 ? subs : [...DEFAULT_SETTINGS.subs];
  const finalQualities = qualities.length > 0 ? qualities : [...DEFAULT_SETTINGS.qualities];
  const finalLanguages = languages.length > 0 ? languages : [...DEFAULT_SETTINGS.languages];

  return {
    subs: finalSubs,
    preferredSubs: finalSubs,
    qualities: finalQualities,
    includedQualities: finalQualities,
    languages: finalLanguages,
    timeout,
    providerTimeout: timeout,
    sort,
  };
}

function decodeCompactConfig(str = '') {
  if (!str || typeof str !== 'string') {
    return createNormalizedConfig(DEFAULT_SETTINGS);
  }

  const trimmed = str.trim();

  if (!trimmed.includes('=') && !trimmed.includes('|')) {
    try {
      let base64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
      while (base64.length % 4) base64 += '=';
      const parsed = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
      if (parsed && typeof parsed === 'object') {
        return createNormalizedConfig(parsed);
      }
    } catch {}
  }

  const configObj = {
    subs: [...DEFAULT_SETTINGS.subs],
    qualities: [...DEFAULT_SETTINGS.qualities],
    languages: [...DEFAULT_SETTINGS.languages],
    timeout: DEFAULT_SETTINGS.timeout,
    sort: DEFAULT_SETTINGS.sort,
  };

  for (const seg of trimmed.split('|')) {
    const eqIdx = seg.indexOf('=');
    if (eqIdx === -1) continue;
    const key = seg.slice(0, eqIdx).trim().toLowerCase();
    const val = seg.slice(eqIdx + 1).trim();

    if (key === 'subs') {
      const list = normalizeArrayParam(val);
      if (list.length > 0) configObj.subs = list;
    } else if (key === 'qualities') {
      const list = normalizeArrayParam(val, VALID_QUALITIES);
      if (list.length > 0) configObj.qualities = list;
    } else if (key === 'langs' || key === 'languages') {
      const list = normalizeArrayParam(val);
      if (list.length > 0) configObj.languages = list;
    } else if (key === 'timeout') {
      const num = parseFloat(val);
      if (!isNaN(num)) configObj.timeout = Math.min(30, Math.max(3, Math.round(num)));
    } else if (key === 'sort') {
      const s = val.toLowerCase().trim();
      if (VALID_SORT_MODES.includes(s)) configObj.sort = s;
    }
  }

  return createNormalizedConfig(configObj);
}

module.exports = {
  VALID_SORT_MODES,
  VALID_QUALITIES,
  DEFAULT_SETTINGS,
  encodeCompactConfig,
  decodeCompactConfig,
  createNormalizedConfig,
};
