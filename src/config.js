const {
  VALID_SORT_MODES,
  VALID_QUALITIES,
  DEFAULT_SETTINGS,
  encodeCompactConfig,
  decodeCompactConfig,
  createNormalizedConfig,
} = require('./configHelper');

const DEFAULT_CONFIG = createNormalizedConfig(DEFAULT_SETTINGS);

function encodeConfig(config) {
  try {
    const merged = createNormalizedConfig(config || {});
    return Buffer.from(JSON.stringify(merged), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  } catch {
    return '';
  }
}

function decodeConfig(configStr) {
  if (!configStr || typeof configStr !== 'string') {
    return { ...DEFAULT_CONFIG };
  }
  if (configStr.includes('|') || (configStr.includes('=') && !configStr.endsWith('='))) {
    return decodeCompactConfig(configStr);
  }
  try {
    let base64 = configStr.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    const parsed = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
    return createNormalizedConfig(parsed);
  } catch {
    return decodeCompactConfig(configStr);
  }
}

function getIdPrefixes() {
  return ['tt'];
}

module.exports = {
  VALID_SORT_MODES,
  VALID_QUALITIES,
  DEFAULT_SETTINGS,
  DEFAULT_CONFIG,
  encodeConfig,
  decodeConfig,
  encodeCompactConfig,
  decodeCompactConfig,
  getIdPrefixes,
};
