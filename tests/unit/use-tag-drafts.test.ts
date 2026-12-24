import { describe, expect, it, vi } from 'vitest'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useTagDrafts } from '../../app/composables/useTagDrafts'
import type { LibraryItem } from '../../app/composables/useLibrary'

// 006 · R-DRAFTS — an in-memory, session-scoped per-recording staged-edit (dirty)
// buffer. The inspector edits the draft for the active recording; switching
// selection AUTO-PRESERVES the staged edits (Q4 — no prompt) and returning restores
// them. Explicit Save commits the active recording's draft via the injected
// `update` (the page wires useLibrary.update) and clears it on success. Node-env
// unit test: shim the Vue reactivity auto-imports.

const g = globalThis as unknown as Record<string, unknown>
g.ref = ref
g.computed = computed
g.reactive = reactive
g.watch = watch

function item(over: Partial<LibraryItem> & { id: string }): LibraryItem {
  return {
    id: over.id,
    text: 't',
    voiceId: 'alloy',
    model: null,
    format: 'mp3',
    speed: null,
    createdAt: '2026-06-15T10:00:00.000Z',
    filename: `${over.id}.mp3`,
    audioUrl: `/api/library/${over.id}/audio`,
    metadata: {},
    ...over,
  }
}

describe('useTagDrafts', () => {
  it('starts clean: a freshly seeded draft is not dirty', () => {
    const { draftFor, isDirty, dirtyCount } = useTagDrafts({ update: vi.fn() })
    const it1 = item({ id: '1', filename: 'a.mp3', metadata: { title: 'A' } })
    const draft = draftFor('1', it1)
    expect(draft.filenameBase).toBe('a')
    expect(draft.metadata.title).toBe('A')
    expect(isDirty('1')).toBe(false)
    expect(dirtyCount.value).toBe(0)
  })

  it('marks an id dirty once a field diverges from the saved value', () => {
    const { draftFor, isDirty, dirtyCount } = useTagDrafts({ update: vi.fn() })
    const draft = draftFor('1', item({ id: '1', metadata: { title: 'A' } }))
    draft.metadata.title = 'Changed'
    expect(isDirty('1')).toBe(true)
    expect(dirtyCount.value).toBe(1)
  })

  it('tracks a filename (base) edit as dirty', () => {
    const { draftFor, isDirty } = useTagDrafts({ update: vi.fn() })
    const draft = draftFor('1', item({ id: '1', filename: 'a.mp3' }))
    draft.filenameBase = 'renamed'
    expect(isDirty('1')).toBe(true)
  })

  it('auto-preserves staged edits across a selection switch and restores them on return', () => {
    const { draftFor } = useTagDrafts({ update: vi.fn() })
    const it1 = item({ id: '1', metadata: { title: 'A' } })
    const it2 = item({ id: '2', metadata: { title: 'B' } })
    const d1 = draftFor('1', it1)
    d1.metadata.title = 'A-edited'
    // Switch away…
    draftFor('2', it2)
    // …and back: the same staged edit is restored (Q4 auto-preserve, no prompt).
    const d1again = draftFor('1', it1)
    expect(d1again.metadata.title).toBe('A-edited')
  })

  it('counts multiple dirty recordings simultaneously', () => {
    const { draftFor, dirtyCount } = useTagDrafts({ update: vi.fn() })
    draftFor('1', item({ id: '1', metadata: { title: 'A' } })).metadata.title = 'A2'
    draftFor('2', item({ id: '2', metadata: { title: 'B' } })).metadata.title = 'B2'
    expect(dirtyCount.value).toBe(2)
  })

  it('commit sends only the changed parts and clears the draft on success', async () => {
    const update = vi.fn(async () => ({ id: '1' }))
    const { draftFor, isDirty, commit } = useTagDrafts({ update })
    const draft = draftFor('1', item({ id: '1', filename: 'a.mp3', metadata: { title: 'A' } }))
    draft.metadata.title = 'A2'
    const res = await commit('1')
    expect(res.ok).toBe(true)
    expect(update).toHaveBeenCalledWith('1', { metadata: { title: 'A2' }, base: { title: 'A' } })
    expect(isDirty('1')).toBe(false)
  })

  it('commit includes a renamed filename when the base changed', async () => {
    const update = vi.fn(async () => ({ id: '1' }))
    const { draftFor, commit } = useTagDrafts({ update })
    const draft = draftFor('1', item({ id: '1', filename: 'a.mp3', metadata: { title: 'A' } }))
    draft.filenameBase = 'renamed'
    await commit('1')
    expect(update).toHaveBeenCalledWith('1', { filename: 'renamed' })
  })

  it('commit keeps the draft (stays dirty) when the update fails', async () => {
    const update = vi.fn(async () => undefined) // useLibrary.update returns undefined on failure
    const { draftFor, isDirty, commit } = useTagDrafts({ update })
    draftFor('1', item({ id: '1', metadata: { title: 'A' } })).metadata.title = 'A2'
    const res = await commit('1')
    expect(res.ok).toBe(false)
    expect(isDirty('1')).toBe(true)
  })

  it('discard drops the staged edit so a re-seed returns the saved values', () => {
    const { draftFor, isDirty, discard } = useTagDrafts({ update: vi.fn() })
    const it1 = item({ id: '1', metadata: { title: 'A' } })
    draftFor('1', it1).metadata.title = 'A2'
    discard('1')
    expect(isDirty('1')).toBe(false)
    expect(draftFor('1', it1).metadata.title).toBe('A')
  })

  it('a no-op commit (nothing changed) reports ok without calling update', async () => {
    const update = vi.fn(async () => ({ id: '1' }))
    const { draftFor, commit } = useTagDrafts({ update })
    draftFor('1', item({ id: '1', metadata: { title: 'A' } }))
    const res = await commit('1')
    expect(res.ok).toBe(true)
    expect(update).not.toHaveBeenCalled()
  })

  it('reseeds a CLEAN draft when the saved item changed underneath (e.g. bulk retag)', async () => {
    const update = vi.fn(async () => ({ id: '1' }))
    const { draftFor, isDirty, commit } = useTagDrafts({ update })
    // Seed from the pre-bulk item; the draft stays clean (no user edit).
    draftFor('1', item({ id: '1', metadata: { title: 'A', genre: 'Speech' } }))
    // A bulk tag edit patches the saved item (genre → Jazz) outside the draft.
    const patched = item({ id: '1', metadata: { title: 'A', genre: 'Jazz' } })
    const reseeded = draftFor('1', patched)
    // The clean buffer must mirror the saved values…
    expect(reseeded.metadata.genre).toBe('Jazz')
    expect(isDirty('1')).toBe(false)
    // …and a later Save sends only the edit, so it cannot revert the bulk edit.
    reseeded.metadata.title = 'A2'
    await commit('1')
    expect(update).toHaveBeenCalledWith('1', { metadata: { title: 'A2' }, base: { title: 'A' } })
  })

  it('preserves a DIRTY draft (user edits win) when the saved item changes', () => {
    const { draftFor, isDirty } = useTagDrafts({ update: vi.fn() })
    const d = draftFor('1', item({ id: '1', metadata: { title: 'A', genre: 'Speech' } }))
    d.metadata.title = 'A-edited'
    const again = draftFor('1', item({ id: '1', metadata: { title: 'A', genre: 'Jazz' } }))
    // Q4 auto-preserve: staged edits are never silently discarded.
    expect(again.metadata.title).toBe('A-edited')
    expect(isDirty('1')).toBe(true)
  })

  // pcsontos/issue-tracker#247: a Re-read refreshes the saved values under unsaved edits.
  it('refreshes the saved values under a DIRTY draft, says so, and saves only the edits', async () => {
    const update = vi.fn(async () => ({ id: '1' }))
    const { draftFor, baseFor, savedTagsChanged, commit } = useTagDrafts({ update })
    const saved = { title: 'A', artist: 'X', album: 'Al', genre: 'G' }
    const d = draftFor('1', item({ id: '1', metadata: saved }))
    d.metadata = { ...d.metadata, title: 'Mine', genre: undefined }
    expect(savedTagsChanged('1')).toBe(false)

    const outside = { title: 'Theirs', artist: 'Outside', genre: 'G2' }
    const again = draftFor('1', item({ id: '1', metadata: outside }))

    expect(JSON.parse(JSON.stringify(again.metadata))).toEqual({ title: 'Mine', artist: 'Outside' })
    expect(baseFor('1')!.metadata).toEqual(outside)
    expect(savedTagsChanged('1')).toBe(true)
    await commit('1')
    expect(update).toHaveBeenCalledWith('1', {
      metadata: { title: 'Mine', genre: null },
      base: { title: 'Theirs', genre: 'G2' },
    })
    expect(savedTagsChanged('1')).toBe(false)
  })

  it('forgets that the saved values changed once the edit is undone', async () => {
    const { draftFor, savedTagsChanged } = useTagDrafts({ update: vi.fn() })
    draftFor('1', item({ id: '1', metadata: { title: 'A' } })).metadata.title = 'Mine'
    const draft = draftFor('1', item({ id: '1', metadata: { title: 'A', artist: 'Outside' } }))
    expect(savedTagsChanged('1')).toBe(true)
    draft.metadata.title = 'A'
    await nextTick()
    draft.metadata.title = 'Another edit'
    await nextTick()
    expect(savedTagsChanged('1')).toBe(false)
  })

  // pcsontos/issue-tracker#255: these are the values a Save would overwrite.
  it('names the edited Tags whose saved value changed, until their edit is undone', async () => {
    const { draftFor, conflicts } = useTagDrafts({ update: vi.fn() })
    const d = draftFor('1', item({ id: '1', metadata: { title: 'A', artist: 'X', genre: 'G', notes: 'N' } }))
    d.metadata = { ...d.metadata, title: 'Mine', genre: 'Mine', notes: 'Mine' }
    expect(conflicts('1')).toEqual([])
    // Title and Notes change under an edit, Artist without one, Genre not at all.
    const again = draftFor('1', item({ id: '1', metadata: { title: 'Theirs', artist: 'Theirs', genre: 'G' } }))
    expect(conflicts('1')).toEqual(['title', 'notes'])

    again.metadata = { ...again.metadata, title: 'Theirs' }
    await nextTick()
    again.metadata = { ...again.metadata, title: 'Mine again' }
    await nextTick()
    expect(conflicts('1')).toEqual(['notes'])
  })

  it('has nothing left to save when the file already holds the same edit', () => {
    const { draftFor, isDirty, savedTagsChanged } = useTagDrafts({ update: vi.fn() })
    const d = draftFor('1', item({ id: '1', metadata: { title: 'A' } }))
    d.metadata.title = 'Same'
    draftFor('1', item({ id: '1', metadata: { artist: 'X', title: 'Same' } }))
    expect(isDirty('1')).toBe(false)
    expect(savedTagsChanged('1')).toBe(false)
  })

  it('keeps a staged filename when the saved values change', () => {
    const { draftFor, isDirty } = useTagDrafts({ update: vi.fn() })
    draftFor('1', item({ id: '1', metadata: { title: 'A' } })).filenameBase = 'renamed'
    const again = draftFor('1', item({ id: '1', metadata: { title: 'B' } }))
    expect(again).toEqual({ filenameBase: 'renamed', metadata: { title: 'B' } })
    expect(isDirty('1')).toBe(true)
  })
})
