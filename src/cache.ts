interface CacheEntry {
  expiresAt: number;
  value?: unknown;
  pending?: Promise<unknown>;
}

const entries = new Map<string, CacheEntry>();

/**
 * 短时会话内缓存并合并并发的同一请求。失败不缓存，下一次调用会重新请求。
 */
export async function cached<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  const existing = entries.get(key);
  if (existing && existing.expiresAt > now) {
    if (existing.pending) return existing.pending as Promise<T>;
    return existing.value as T;
  }

  let pending: Promise<T>;
  try {
    pending = loader();
  } catch (error) {
    entries.delete(key);
    throw error;
  }
  const shared = pending.then(
    (value) => {
      entries.set(key, { expiresAt: Date.now() + ttlMs, value });
      return value;
    },
    (error: unknown) => {
      if (entries.get(key)?.pending === shared) entries.delete(key);
      throw error;
    },
  );
  entries.set(key, { expiresAt: now + ttlMs, pending: shared });
  return shared;
}

export function clearCache(): void {
  entries.clear();
}
