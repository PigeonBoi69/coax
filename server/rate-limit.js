// Counts failed logins in memory. Three windows:
//
//   per account, from anywhere   short, and below Navidrome's own lockout, so a
//                                stranger cannot trip that and interrupt the
//                                owner's signed-in players
//   per address and account      against guessing one password
//   per address                  against trying many accounts

const RULES = {
  account: { limit: 4, windowMs: 30_000 },
  pair: { limit: 10, windowMs: 15 * 60_000 },
  address: { limit: 30, windowMs: 15 * 60_000 },
};

export function createLoginLimiter({ now = Date.now } = {}) {
  const failures = new Map();

  const keys = (address, account) => [
    ['account', `a:${account}`],
    ['pair', `p:${address}:${account}`],
    ['address', `i:${address}`],
  ];

  function recent(rule, key) {
    const cutoff = now() - RULES[rule].windowMs;
    const times = (failures.get(key) ?? []).filter((time) => time > cutoff);
    if (times.length) failures.set(key, times);
    else failures.delete(key);
    return times;
  }

  return {
    /** Seconds to wait before another attempt is allowed; 0 when allowed now. */
    retryAfter(address, account) {
      let wait = 0;
      for (const [rule, key] of keys(address, account)) {
        const times = recent(rule, key);
        const { limit, windowMs } = RULES[rule];
        if (times.length >= limit) {
          wait = Math.max(wait, Math.ceil((times[times.length - limit] + windowMs - now()) / 1000));
        }
      }
      return wait;
    },

    fail(address, account) {
      // Bound memory if someone sprays random usernames.
      if (failures.size > 10_000) failures.clear();
      for (const [rule, key] of keys(address, account)) {
        failures.set(key, [...recent(rule, key), now()]);
      }
    },

    succeed(address, account) {
      failures.delete(`a:${account}`);
      failures.delete(`p:${address}:${account}`);
    },
  };
}
