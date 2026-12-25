import { describe, expect, test } from 'bun:test'
import { clearAllDrafts, clearDraft, loadDraft, saveDraft } from '../src/lib/client/draft-storage'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear() {
      map.clear()
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    removeItem(key: string) {
      map.delete(key)
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    },
  }
}

describe('draft-storage client persistence', () => {
  test('saves and loads typed form drafts across reloads', () => {
    const storage = createMemoryStorage()
    saveDraft(
      'profile:member-1',
      { heightCm: 180.3, weightKg: 82.5, birthDate: '1986-04-12', birthYear: 1986 },
      { now: 1000, storage },
    )

    const loaded = loadDraft<{
      heightCm: number
      weightKg: number
      birthDate: string
      birthYear: number
    }>('profile:member-1', { now: 2000, storage })

    expect(loaded).not.toBeNull()
    expect(loaded!.savedAt).toBe(1000)
    expect(loaded!.data).toEqual({
      heightCm: 180.3,
      weightKg: 82.5,
      birthDate: '1986-04-12',
      birthYear: 1986,
    })
  })

  test('expires stale drafts and clears corrupted entries automatically', () => {
    const storage = createMemoryStorage()
    saveDraft('profile:member-1', { heightCm: 175 }, { now: 1000, storage })
    expect(loadDraft('profile:member-1', { maxAgeMs: 500, now: 2000, storage })).toBeNull()
    expect(storage.length).toBe(0)

    storage.setItem('nomkin:draft:v1:broken', '{not valid json')
    expect(loadDraft('broken', { storage })).toBeNull()
    expect(storage.length).toBe(0)
  })

  test('clearDraft removes one key and clearAllDrafts only removes nomkin draft keys', () => {
    const storage = createMemoryStorage()
    storage.setItem('nomkin:theme-pref:v1', '{"mode":"dark"}')
    saveDraft('profile:member-1', { heightCm: 175 }, { storage })
    saveDraft('family-household:hh-1', { hhName: 'Home' }, { storage })

    clearDraft('profile:member-1', { storage })
    expect(loadDraft('profile:member-1', { storage })).toBeNull()
    expect(loadDraft('family-household:hh-1', { storage })).not.toBeNull()

    clearAllDrafts({ storage })
    expect(loadDraft('family-household:hh-1', { storage })).toBeNull()
    expect(storage.getItem('nomkin:theme-pref:v1')).toBe('{"mode":"dark"}')
  })

  test('defaults to window.sessionStorage rather than localStorage', () => {
    const sessionStorage = createMemoryStorage()
    const localStorage = createMemoryStorage()
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = { sessionStorage, localStorage }
    try {
      saveDraft('profile:member-2', { displayName: 'Alex' })
      expect(sessionStorage.length).toBe(1)
      expect(localStorage.length).toBe(0)
      expect(loadDraft<{ displayName: string }>('profile:member-2')?.data).toEqual({
        displayName: 'Alex',
      })
      clearAllDrafts()
      expect(sessionStorage.length).toBe(0)
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWindow
      }
    }
  })
})
