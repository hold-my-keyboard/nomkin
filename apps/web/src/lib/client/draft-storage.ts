const DRAFT_PREFIX = 'nomkin:draft:v1:'
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export interface StoredDraft<T> {
  v: 1
  savedAt: number
  userId?: string | null
  data: T
}

export function toDraftNumericString(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (value === null) return ''
  return null
}

function getStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function loadDraft<T>(
  key: string,
  options?: { maxAgeMs?: number; now?: number; userId?: string | null; storage?: Storage | null },
): { data: T; savedAt: number } | null {
  const store = getStorage(options?.storage)
  if (!store) return null
  const fullKey = `${DRAFT_PREFIX}${key}`
  try {
    const raw = store.getItem(fullKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredDraft<T>> | null
    if (!parsed || parsed.v !== 1 || typeof parsed.savedAt !== 'number' || !('data' in parsed)) {
      store.removeItem(fullKey)
      return null
    }
    if (options?.userId !== undefined && parsed.userId !== options.userId) {
      store.removeItem(fullKey)
      return null
    }
    const maxAgeMs = options?.maxAgeMs ?? DEFAULT_MAX_AGE_MS
    const now = options?.now ?? Date.now()
    if (maxAgeMs > 0 && now - parsed.savedAt > maxAgeMs) {
      store.removeItem(fullKey)
      return null
    }
    return { data: parsed.data as T, savedAt: parsed.savedAt }
  } catch {
    try {
      store.removeItem(fullKey)
    } catch {
      // ignore storage errors
    }
    return null
  }
}

export function saveDraft<T>(
  key: string,
  data: T,
  options?: { now?: number; userId?: string | null; storage?: Storage | null },
): void {
  const store = getStorage(options?.storage)
  if (!store) return
  try {
    const payload: StoredDraft<T> = {
      v: 1,
      savedAt: options?.now ?? Date.now(),
      ...(options?.userId !== undefined ? { userId: options.userId } : {}),
      data,
    }
    store.setItem(`${DRAFT_PREFIX}${key}`, JSON.stringify(payload))
  } catch {
    // ignore quota / private mode errors
  }
}

export function clearDraftsForOtherUsers(
  currentUserId: string,
  options?: { storage?: Storage | null },
): void {
  const store = getStorage(options?.storage)
  if (!store) return
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i)
      if (!k || !k.startsWith(DRAFT_PREFIX)) continue
      try {
        const raw = store.getItem(k)
        const parsed = raw ? (JSON.parse(raw) as Partial<StoredDraft<unknown>> | null) : null
        if (!parsed || parsed.userId !== currentUserId) {
          keysToRemove.push(k)
        }
      } catch {
        keysToRemove.push(k)
      }
    }
    for (const k of keysToRemove) {
      store.removeItem(k)
    }
  } catch {
    // ignore storage errors
  }
}

export function clearDraft(key: string, options?: { storage?: Storage | null }): void {
  const store = getStorage(options?.storage)
  if (!store) return
  try {
    store.removeItem(`${DRAFT_PREFIX}${key}`)
  } catch {
    // ignore storage errors
  }
}

export function clearAllDrafts(options?: { storage?: Storage | null }): void {
  const store = getStorage(options?.storage)
  if (!store) return
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i)
      if (k && k.startsWith(DRAFT_PREFIX)) {
        keysToRemove.push(k)
      }
    }
    for (const k of keysToRemove) {
      store.removeItem(k)
    }
  } catch {
    // ignore storage errors
  }
}
