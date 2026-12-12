// Brute-force protection for the login: after too many wrong passwords for one
// user name, or from one internet address, further tries are refused for a while.
// Kept in memory: a restart clears it, which is fine for a small team server.
export class FailureLimiter {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number) {}

  private recent(key: string, now: number) {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.hits.set(key, list); else this.hits.delete(key);
    return list;
  }
  blocked(key: string, now = Date.now()) { return this.recent(key, now).length >= this.max; }
  fail(key: string, now = Date.now()) {
    const list = this.recent(key, now);
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const k of [...this.hits.keys()].slice(0, 5_000)) this.hits.delete(k);
  }
  reset(key: string) { this.hits.delete(key); }
}

// Simple per-user cap for costly calls (AI drafts).
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number) {}
  take(key: string, now = Date.now()) {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) { this.hits.set(key, list); return false; }
    list.push(now);
    this.hits.set(key, list);
    return true;
  }
}

// Web Push only ever goes to the browsers' own push services. Refusing anything
// else stops the server from being used to call addresses inside its network.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^(.+\.)?push\.services\.mozilla\.com$/, /^(.+\.)?notify\.windows\.com$/, /^(.+\.)?push\.apple\.com$/];
export function isPushEndpoint(endpoint: string) {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.port && PUSH_HOSTS.some((r) => r.test(u.hostname));
  } catch { return false; }
}
