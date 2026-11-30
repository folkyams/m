const { getIdPrefixes } = require('./config');

function createManifest(_config = {}, origin = '') {
  return {
    id: 'community.nuvibox.addon',
    version: '1.0.0',
    name: 'Nuvibox',
    description: 'Nuvibox — Movies & TV Series streams with multi-language audio, subtitles, and zero-buffering streaming proxy.',
    logo: origin ? `${origin}/mblogo_clear.png` : undefined,
    resources: [
      {
        name: 'stream',
        types: ['movie', 'series'],
        idPrefixes: getIdPrefixes(),
      },
      {
        name: 'subtitles',
        types: ['movie', 'series'],
        idPrefixes: getIdPrefixes(),
      },
    ],
    types: ['movie', 'series'],
    idPrefixes: getIdPrefixes(),
    catalogs: [],
    behaviorHints: {
      configurable: true,
      configurationRequired: false,
    },
  };
}

module.exports = { createManifest };
