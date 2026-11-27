/** A small fixed-window limiter held in memory; enough for one app process. */
export function createRateLimiter(options: { max: number; windowMs: number; now?: () => number }) {
  const now = options.now ?? Date.now;
  const windows = new Map<string, { startedAt: number; count: number }>();

  return {
    /** Counts one attempt. Returns 0 if allowed, otherwise the seconds to wait. */
    take(key: string): number {
      const time = now();
      for (const [k, w] of windows) {
        if (time - w.startedAt >= options.windowMs) windows.delete(k);
      }
      const window = windows.get(key) ?? { startedAt: time, count: 0 };
      windows.set(key, window);
      window.count += 1;
      if (window.count <= options.max) return 0;
      return Math.ceil((window.startedAt + options.windowMs - time) / 1000);
    },
  };
}
