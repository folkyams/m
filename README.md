# MovieBox Stremio & Nuvio Addon

Standalone **MovieBox** streaming addon for **Stremio** and **Nuvio** supporting **Movies** and **TV Series** (via IMDb `tt...` IDs), multi-language audio tracks, converted WebVTT subtitles, and a zero-buffering `/proxy/video` streaming pass-through.

Runs on both **Cloudflare Workers** (`src/index.js`) and **Node.js Express** (`server.js`).

## Endpoints

| Route | Description |
| :--- | :--- |
| `GET /configure` | Web configuration page (`Audio Languages`, `Subtitles`, `Qualities`, `Sorting`) |
| `GET /manifest.json` | Default Stremio/Nuvio addon manifest |
| `GET /c/:config/manifest.json` | Configured addon manifest |
| `GET /stream/:type/:id.json` | Stream resolver for `movie` (`tt...`) and `series` (`tt...:se:ep`) |
| `GET /subtitles/:type/:id.json` | Subtitles resource endpoint |
| `GET /debug/:type/:id` | Diagnostic JSON view of resolved metadata & streams |
| `GET /proxy/video?d=...` | Zero-buffering streaming pass-through forwarding `Range` & CDN headers |
| `GET /sub-proxy/sub.vtt?url=...` | CORS-enabled SRT-to-WebVTT subtitle proxy |

## Quick Start (Local / Node.js)

```bash
npm install
npm start
# Configure UI: http://127.0.0.1:7000/configure
```

## Testing

```bash
npm test
```

## Cloudflare Workers Deployment

```bash
npm run build
npx wrangler deploy
```
