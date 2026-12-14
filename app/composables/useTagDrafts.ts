import type { Metadata } from '#core/client'
import type { LibraryItem } from './useLibrary'
import { splitFilename } from '../utils/splitFilename'

// 006 · R-DRAFTS (data-model §3.2) — an in-memory, session-scoped per-recording
// staged-edit (dirty) buffer. The tag-editor inspector reads/writes the draft for
// the active recording; switching selection AUTO-PRESERVES staged edits (Q4 — no
// prompt) and returning restores them. Explicit Save commits the active recording's
// draft via the injected `update` (the page wires useLibrary.update) and clears it on
// success. Nothing is persisted — drafts live only for the session. Multiple
// recordings may be dirty at once (the status bar reads `dirtyCount`).

/** The editable view the inspector binds to: the rename base + the tag set. */
export interface TagDraft {
  filenameBase: string
  metadata: Metadata
}

interface DraftEntry {
  /** The saved baseline captured when the draft was first seeded. */
  base: TagDraft
  /** The live, staged values the inspector mutates. */
  draft: TagDraft
}

export interface UseTagDraftsOptions {
  /** Commit path — the page passes `useLibrary.update`; truthy result == success. */
  update: (id: string, patch: { filename?: string; metadata?: Metadata }) => Promise<unknown>
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null)) as T
}

function snapshot(item: LibraryItem): TagDraft {
  return { filenameBase: splitFilename(item.filename).base, metadata: clone(item.metadata ?? {}) }
}

export function useTagDrafts(options: UseTagDraftsOptions) {
  // Map of staged edits keyed by recording id. A ref of a plain object (deeply
  // reactive) so inspector mutations drive isDirty / dirtyCount; removal replaces the
  // object immutably (no dynamic `delete`).
  const entries = ref<Record<string, DraftEntry>>({})

  function entryIsDirty(entry: DraftEntry): boolean {
    return JSON.stringify(entry.draft) !== JSON.stringify(entry.base)
  }

  function forget(id: string): void {
    const { [id]: _removed, ...rest } = entries.value
    entries.value = rest
  }

  /**
   * Return the staged editable view for `id`. Seeded from the saved item the first
   * time; a DIRTY draft is subsequently returned as the SAME staged object so edits
   * survive selection switches (Q4 auto-preserve). A CLEAN draft, however, is
   * reseeded whenever the saved item changed underneath it (e.g. a bulk retag
   * patched the row): the buffer must mirror the saved values, otherwise a later
   * edit+Save would send the stale set and silently revert the external change.
   */
  function draftFor(id: string, item: LibraryItem): TagDraft {
    const existing = entries.value[id]
    if (existing) {
      if (!entryIsDirty(existing)) {
        const base = snapshot(item)
        if (JSON.stringify(base) !== JSON.stringify(existing.base)) {
          entries.value = { ...entries.value, [id]: { base, draft: clone(base) } }
        }
      }
      return entries.value[id]!.draft
    }
    const base = snapshot(item)
    entries.value = { ...entries.value, [id]: { base, draft: clone(base) } }
    return entries.value[id]!.draft
  }

  /** The saved values a recording's draft started from (null when it has no draft). */
  function baseFor(id: string): TagDraft | null {
    return entries.value[id]?.base ?? null
  }

  function isDirty(id: string): boolean {
    const entry = entries.value[id]
    return entry ? entryIsDirty(entry) : false
  }

  const dirtyCount = computed(() => Object.values(entries.value).filter(entryIsDirty).length)

  /**
   * Commit the active recording's draft via the injected `update`, sending only the
   * changed parts (rename and/or retag). A no-op (nothing changed) succeeds without a
   * request. The draft is cleared on success; on failure it is kept so the edits and
   * the dirty state survive for a retry.
   */
  async function commit(id: string): Promise<{ ok: boolean }> {
    const entry = entries.value[id]
    if (!entry || !entryIsDirty(entry)) return { ok: true }

    const patch: { filename?: string; metadata?: Metadata } = {}
    if (entry.draft.filenameBase !== entry.base.filenameBase) {
      patch.filename = entry.draft.filenameBase
    }
    if (JSON.stringify(entry.draft.metadata) !== JSON.stringify(entry.base.metadata)) {
      patch.metadata = clone(entry.draft.metadata)
    }

    const result = await options.update(id, patch)
    if (result) {
      forget(id)
      return { ok: true }
    }
    return { ok: false }
  }

  /** Drop a recording's staged edits (a fresh draftFor re-seeds from the saved item). */
  function discard(id: string): void {
    forget(id)
  }

  return { draftFor, baseFor, isDirty, dirtyCount, commit, discard }
}
