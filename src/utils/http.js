const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_BROWSER_HEADERS = {
  'User-Agent': BROWSER_USER_AGENT,
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
};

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
};
