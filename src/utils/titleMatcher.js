const DISTINGUISHING_KEYWORDS = new Set([
  'season',
  'part',
  'movie',
  'final',
  'special',
  'spinoff',
  'reloaded',
  'returns',
  'resurrection',
  'origins',
  'chronicles',
]);

function tokenizeTitle(title) {
  if (!title || typeof title !== 'string') return [];

  let str = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  str = str.replace(/\((?:hindi|english|spanish|tamil|telugu|dub|dubbed|subbed|multi-audio|dual-audio)[^)]*\)/gi, ' ');
  str = str.replace(/\[(?:hindi|english|spanish|tamil|telugu|dub|dubbed|subbed|multi-audio|dual-audio)[^\]]*\]/gi, ' ');
  str = str.replace(/\bspin-off\b/g, 'spinoff');
  str = str.replace(/&/g, ' and ');
  str = str.replace(/\b(\d+)(st|nd|rd|th)\b/g, '$1');
  str = str.replace(/\bs(\d+)\b/g, 'season $1');
  str = str.replace(/[-_:'"!?,.~*()[\]{}+/|\\`@#$%^&=<>]/g, ' ');

  return str.split(/\s+/).filter(Boolean);
}

function isTitleMatch(candidateTitle, targetTitle, targetSeason = 1) {
  if (!candidateTitle || !targetTitle) return false;
  const tTokens = tokenizeTitle(targetTitle);
  const cTokens = tokenizeTitle(candidateTitle);
  if (tTokens.length === 0 || cTokens.length === 0) return false;

  const tSet = new Set(tTokens);
  const cSet = new Set(cTokens);
  const sTarget = parseInt(targetSeason, 10) || 1;

  for (const token of tTokens) {
    if (sTarget > 1 && (token === 'season' || token === 'part') && cSet.has(String(sTarget))) {
      continue;
    }
    if (!cSet.has(token)) return false;
  }

  for (const kw of DISTINGUISHING_KEYWORDS) {
    const tHas = tSet.has(kw);
    const cHas = cSet.has(kw);
    if (cHas !== tHas) {
      if (sTarget > 1 && (kw === 'season' || kw === 'part')) continue;
      return false;
    }
  }

  return true;
}

function scoreTitleMatch(candidateTitle, targetTitle, targetSeason = 1) {
  if (!isTitleMatch(candidateTitle, targetTitle, targetSeason)) return -1;
  const tTokens = tokenizeTitle(targetTitle);
  const cTokens = tokenizeTitle(candidateTitle);
  if (tTokens.join(' ') === cTokens.join(' ')) return 100;
  return Math.max(10, 80 - Math.abs(cTokens.length - tTokens.length) * 10);
}

module.exports = {
  tokenizeTitle,
  isTitleMatch,
  scoreTitleMatch,
};
