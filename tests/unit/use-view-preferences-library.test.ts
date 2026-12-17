import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ref, watch } from 'vue'
import { useViewPreferences } from '../../app/composables/useViewPreferences'

// 006 · R-FIELDS — the Library view preferences in useViewPreferences: an ORDERED,
// toggleable inspector field set (Name is always-on and NOT in the set) that persists
// to localStorage, merges stored-over-defaults (new ids default visible), and enforces
// a not-all-hidden guard; plus the SSR fallback of the Library table's column set.
// Node-env unit test: shim the Vue reactivity auto-imports and provide an in-memory
// localStorage (SSR-safe).

const g = globalThis as unknown as Record<string, unknown>
g.ref = ref
g.watch = watch

class MemoryStorage {
  private store = new Map<string, string>()
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value))
  }
  removeItem(key: string): void {
    this.store.delete(key)
  }
  clear(): void {
    this.store.clear()
  }
}

beforeEach(() => {
  g.localStorage = new MemoryStorage()
})
afterEach(() => {
  delete g.localStorage
})

const LIBRARY_IDS = [
  'title',
  'artist',
  'album',
  'year',
  'track',
  'genre',
  'comment',
  'date',
  'composer',
  'duration',
  'bitrate',
]
// #133 adds `sourceText` (the read-only source text block, switchable in the inspector).
const INSPECTOR_IDS = [
  'sourceText',
  'text',
  'title',
  'artist',
  'album',
  'comment',
  'date',
  'track',
  'genre',
  'encodedBy',
  'language',
  'albumArtist',
  'composer',
  'bpm',
  'rating',
]

describe('useViewPreferences – inspector fields (R-FIELDS)', () => {
  it('exposes the 15 toggleable inspector fields as an ordered array, all visible by default', () => {
    const { inspectorFields } = useViewPreferences()
    expect(inspectorFields.value.map((f) => f.id)).toEqual(INSPECTOR_IDS)
    expect(inspectorFields.value.every((f) => f.visible)).toBe(true)
  })

  it('never includes the always-on Name field in the toggle set', () => {
    const { inspectorFields } = useViewPreferences()
    expect(inspectorFields.value.some((f) => (f.id as string) === 'name')).toBe(false)
  })

  it('persists visibility + order and restores them for a fresh instance', () => {
    const { inspectorFields, setInspectorFields } = useViewPreferences()
    setInspectorFields([
      { id: 'rating' as const, visible: false },
      ...inspectorFields.value.filter((f) => f.id !== 'rating'),
    ])
    const fresh = useViewPreferences()
    expect(fresh.inspectorFields.value[0]).toEqual({ id: 'rating', visible: false })
  })

  it('puts the source text first for a choice saved before it existed (#133), keeping the rest', () => {
    ;(g.localStorage as MemoryStorage).setItem('echorecall:viewprefs:inspectorFields', JSON.stringify([
      { id: 'title', visible: true },
      { id: 'text', visible: false },
    ]))
    const { inspectorFields } = useViewPreferences()
    expect(inspectorFields.value.slice(0, 3)).toEqual([
      { id: 'sourceText', visible: true },
      { id: 'title', visible: true },
      { id: 'text', visible: false },
    ])
    expect(inspectorFields.value).toHaveLength(INSPECTOR_IDS.length)
  })

  it('refuses a commit that would hide every field (not-all-hidden guard)', () => {
    const { inspectorFields, setInspectorFields } = useViewPreferences()
    setInspectorFields(inspectorFields.value.map((f) => ({ ...f, visible: false })))
    expect(inspectorFields.value.some((f) => f.visible)).toBe(true)
  })
})

describe('useViewPreferences – SSR safety', () => {
  it('falls back to defaults without localStorage (no throw)', () => {
    delete g.localStorage
    expect(() => {
      const { libraryTableColumns, inspectorFields } = useViewPreferences()
      expect(libraryTableColumns.value.map((c) => c.id)).toEqual(LIBRARY_IDS)
      expect(inspectorFields.value).toHaveLength(INSPECTOR_IDS.length)
    }).not.toThrow()
  })
})
