const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_BROWSER_HEADERS = {
  'User-Agent': BROWSER_USER_AGENT,
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
};

let cfConnectFnPromise = null;

async function getCfSocketConnect() {
  if (!cfConnectFnPromise) {
    cfConnectFnPromise = import('cloudflare:sockets')
      .then(mod => (typeof mod?.connect === 'function' ? mod.connect : null))
      .catch(() => null);
  }
  return cfConnectFnPromise;
}

function decodeChunkedBody(buf) {
  const chunks = [];
  let offset = 0;
  while (offset < buf.length) {
    const lineEnd = buf.indexOf('\r\n', offset);
    if (lineEnd === -1) break;
    const sizeHex = buf.subarray(offset, lineEnd).toString('ascii').split(';')[0].trim();
    const chunkSize = parseInt(sizeHex, 16);
    if (isNaN(chunkSize) || chunkSize === 0) break;
    const dataStart = lineEnd + 2;
    const dataEnd = Math.min(dataStart + chunkSize, buf.length);
    chunks.push(buf.subarray(dataStart, dataEnd));
    offset = dataEnd + 2;
  }
  return Buffer.concat(chunks);
}

async function socketHttpRequest(connect, url, options = {}, timeoutMs = 8000, redirectsLeft = 3) {
  const parsed = new URL(url);
  const isHttps = parsed.protocol === 'https:';
  const port = parsed.port ? parseInt(parsed.port, 10) : (isHttps ? 443 : 80);
  const method = String(options.method || 'GET').toUpperCase();
  const pathWithQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;

  const reqHeaders = {
    Host: parsed.host,
    'Accept-Encoding': 'identity',
    Connection: 'close',
    ...(options.headers || {}),
  };

  let bodyBuf = null;
  if (options.body !== undefined && options.body !== null) {
    bodyBuf = Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8');
    if (!Object.keys(reqHeaders).some(k => k.toLowerCase() === 'content-length')) {
      reqHeaders['Content-Length'] = String(bodyBuf.length);
    }
  }

  const headerLines = Object.entries(reqHeaders)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}: ${v}`);

  const headBytes = Buffer.from(`${method} ${pathWithQuery} HTTP/1.1\r\n${headerLines.join('\r\n')}\r\n\r\n`, 'utf8');
  const payload = bodyBuf ? Buffer.concat([headBytes, bodyBuf]) : headBytes;

  const sock = connect(
    { hostname: parsed.hostname, port },
    { secureTransport: isHttps ? 'on' : 'off', allowHalfOpen: false }
  );

  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Socket request to ${url} timed out after ${timeoutMs}ms`)), timeoutMs);
  });

  const execute = async () => {
    const writer = sock.writable.getWriter();
    await writer.write(payload);
    writer.releaseLock();

    const reader = sock.readable.getReader();
    const parts = [];
    let totalLen = 0;
    let headerEndIdx = -1;
    let contentLength = -1;
    let isChunked = false;

    while (true) {
      const { value, done } = await reader.read();
      if (value && value.byteLength > 0) {
        const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        parts.push(chunk);
        totalLen += chunk.length;

        if (headerEndIdx === -1) {
          const joined = Buffer.concat(parts, totalLen);
          const idx = joined.indexOf('\r\n\r\n');
          if (idx !== -1) {
            headerEndIdx = idx;
            const rawHead = joined.subarray(0, idx).toString('latin1');
            for (const line of rawHead.split('\r\n').slice(1)) {
              const colon = line.indexOf(':');
              if (colon === -1) continue;
              const k = line.slice(0, colon).trim().toLowerCase();
              const v = line.slice(colon + 1).trim();
              if (k === 'content-length') contentLength = parseInt(v, 10);
              if (k === 'transfer-encoding' && v.toLowerCase().includes('chunked')) isChunked = true;
            }
          }
        }

        if (headerEndIdx !== -1 && contentLength >= 0 && totalLen >= headerEndIdx + 4 + contentLength) {
          break;
        }
        if (headerEndIdx !== -1 && isChunked) {
          const bodyTail = Buffer.concat(parts, totalLen).subarray(headerEndIdx + 4);
          if (bodyTail.length >= 5 && bodyTail.subarray(bodyTail.length - 5).equals(Buffer.from('0\r\n\r\n'))) {
            break;
          }
        }
      }
      if (done) break;
    }

    const fullBuf = Buffer.concat(parts, totalLen);
    if (headerEndIdx === -1) {
      throw new Error(`Malformed HTTP response from ${parsed.hostname}`);
    }

    const rawHeaderLines = fullBuf.subarray(0, headerEndIdx).toString('latin1').split('\r\n');
    const statusMatch = (rawHeaderLines[0] || '').match(/^HTTP\/\S+\s+(\d{3})/);
    const status = statusMatch ? parseInt(statusMatch[1], 10) : 502;
    const headerMap = new Map();
    for (const line of rawHeaderLines.slice(1)) {
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      headerMap.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
    }

    if (options.redirect !== 'manual' && [301, 302, 303, 307, 308].includes(status) && redirectsLeft > 0) {
      const loc = headerMap.get('location');
      if (loc) {
        const nextUrl = new URL(loc, url).toString();
        return socketHttpRequest(connect, nextUrl, options, timeoutMs, redirectsLeft - 1);
      }
    }

    let bodyRaw = fullBuf.subarray(headerEndIdx + 4);
    if (isChunked) {
      bodyRaw = decodeChunkedBody(bodyRaw);
    } else if (contentLength >= 0 && bodyRaw.length > contentLength) {
      bodyRaw = bodyRaw.subarray(0, contentLength);
    }

    const bodyText = bodyRaw.toString('utf8');
    return {
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: {
        get(name) {
          return headerMap.get(String(name || '').toLowerCase()) ?? null;
        },
      },
      async text() {
        return bodyText;
      },
      async json() {
        return JSON.parse(bodyText);
      },
    };
  };

  try {
    return await Promise.race([execute(), timeoutPromise]);
  } finally {
    clearTimeout(timer);
    try { sock.close(); } catch {}
  }
}

async function fetchWithoutCfHeader(url, options = {}, timeoutMs = 8000) {
  const connect = await getCfSocketConnect();
  if (connect) {
    const mergedHeaders = {
      ...DEFAULT_BROWSER_HEADERS,
      ...(options.headers || {}),
    };
    try {
      return await socketHttpRequest(connect, url, { ...options, headers: mergedHeaders }, timeoutMs);
    } catch {
      // Fallback to standard fetch if raw socket is disallowed or fails
      return fetchWithTimeout(url, options, timeoutMs);
    }
  }
  return fetchWithTimeout(url, options, timeoutMs);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request to ${url} timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      controller.abort(options.signal.reason);
    } else {
      options.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        controller.abort(options.signal.reason);
      }, { once: true });
    }
  }

  const mergedHeaders = {
    ...DEFAULT_BROWSER_HEADERS,
    ...(options.headers || {}),
  };

  try {
    return await fetch(url, {
      ...options,
      headers: mergedHeaders,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  BROWSER_USER_AGENT,
  DEFAULT_BROWSER_HEADERS,
  fetchWithTimeout,
  fetchWithoutCfHeader,
  getCfSocketConnect,
};
