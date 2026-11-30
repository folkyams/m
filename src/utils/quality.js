function normalizeQuality(raw) {
  if (!raw) return 'Auto';
  const str = String(raw).toLowerCase();
  if (str.includes('2160') || str.includes('4k')) return '4K';
  if (str.includes('1080')) return '1080p';
  if (str.includes('720')) return '720p';
  if (str.includes('480')) return '480p';
  if (str.includes('360')) return '360p';
  return 'Auto';
}

function formatQualityLabel(normQuality) {
  switch (normQuality) {
    case '4K':
      return '4K UHD';
    case '1080p':
      return '1080p HD';
    case '720p':
      return '720p HD';
    case '480p':
      return '480p SD';
    case '360p':
      return '360p SD';
    default:
      return 'Auto';
  }
}

module.exports = {
  normalizeQuality,
  formatQualityLabel,
};
