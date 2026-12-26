export class ExpiringMap {
  #items = new Map();

  constructor(clock = Date.now) {
    this.clock = clock;
  }

  get size() {
    return this.#items.size;
  }

  set(key, value, ms) {
    this.#items.set(key, { value, until: this.clock() + ms });
  }

  get(key) {
    const item = this.#items.get(key);
    if (!item) return undefined;
    if (item.until <= this.clock()) {
      this.delete(key);
      return undefined;
    }
    return item.value;
  }

  take(key) {
    const value = this.get(key);
    this.delete(key);
    return value;
  }

  delete(key) {
    this.#items.delete(key);
  }

  entries() {
    this.sweep();
    return [...this.#items].map(([key, { value }]) => [key, value]);
  }

  sweep() {
    for (const key of [...this.#items.keys()]) this.get(key);
  }
}

export class Limiter {
  constructor(max, ms, clock = Date.now) {
    this.max = max;
    this.ms = ms;
    this.hits = new ExpiringMap(clock);
  }

  allow(key) {
    const hit = this.hits.get(key);
    if (!hit) {
      this.hits.set(key, { count: 1 }, this.ms);
      return true;
    }
    hit.count += 1;
    return hit.count <= this.max;
  }
}

export class Locks {
  #tails = new Map();

  async run(key, job) {
    const before = this.#tails.get(key) ?? Promise.resolve();
    const result = before.then(job);
    const tail = result.catch(() => {});
    this.#tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}
