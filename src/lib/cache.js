class MemoryStreamCache {
  constructor(ttlMs = 2 * 60 * 60 * 1000) {
    this.ttlMs = ttlMs;
    this.store = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.data;
  }

  set(key, data) {
    if (!data) return;
    if (this.store.size >= 500) {
      const oldestKey = this.store.keys().next().value;
      this.store.delete(oldestKey);
    }
    this.store.set(key, {
      data,
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  clear() {
    const count = this.store.size;
    this.store.clear();
    return count;
  }
}

module.exports = {
  cache: new MemoryStreamCache(),
  MemoryStreamCache,
};
