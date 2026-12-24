import type { Metadata, MetadataPatch, RecordingEdit } from '#core/client'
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
  /** The saved values under the draft, refreshed whenever the saved item changes. */
  base: TagDraft
  /** The live, staged values the inspector mutates. */
  draft: TagDraft
  /** Whether the saved Tags changed under these unsaved edits (a Re-read, a bulk retag). */
  savedTagsChanged: boolean
  /** The edited Tags whose own saved value changed under the edit. */
  conflicts: (keyof Metadata)[]
}

export interface UseTagDraftsOptions {
  /** Commit path — the page passes `useLibrary.update`; truthy result == success. */
  update: (id: string, patch: RecordingEdit) => Promise<unknown>
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null)) as T
}

function snapshot(item: LibraryItem): TagDraft {
  return { filenameBase: splitFilename(item.filename).base, metadata: clone(item.metadata ?? {}) }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The Tags the user edited, with their staged values; `null` for a cleared one. */
function tagEdits({ base, draft }: DraftEntry): MetadataPatch {
  const keys = Object.keys({ ...base.metadata, ...draft.metadata }) as (keyof Metadata)[]
  return Object.fromEntries(
    keys.filter((k) => !same(draft.metadata[k], base.metadata[k])).map((k) => [k, draft.metadata[k] ?? null]),
  )
}

/** Put the unsaved edits of an entry on top of the new saved values. */
function rebase(entry: DraftEntry, base: TagDraft): DraftEntry {
  const edited = tagEdits(entry)
  const edits = Object.entries(edited).map(([k, v]) => [k, v ?? undefined])
  return {
    base,
    draft: {
      filenameBase: entry.draft.filenameBase === entry.base.filenameBase ? base.filenameBase : entry.draft.filenameBase,
      metadata: { ...clone(base.metadata), ...Object.fromEntries(edits) },
    },
    savedTagsChanged: entry.savedTagsChanged || !same(entry.base.metadata, base.metadata),
    conflicts: (Object.keys(edited) as (keyof Metadata)[]).filter(
      (k) => entry.conflicts.includes(k) || !same(entry.base.metadata[k], base.metadata[k]),
    ),
  }
}

export function useTagDrafts(options: UseTagDraftsOptions) {
  // Map of staged edits keyed by recording id. A ref of a plain object (deeply
  // reactive) so inspector mutations drive isDirty / dirtyCount; removal replaces the
  // object immutably (no dynamic `delete`).
  const entries = ref<Record<string, DraftEntry>>({})

  function entryIsDirty(entry: DraftEntry): boolean {
    return entry.draft.filenameBase !== entry.base.filenameBase || Object.keys(tagEdits(entry)).length > 0
  }

  // Undoing an edit by hand settles its notice: it must not come back with a later edit.
  watch(
    entries,
    (all) => {
      for (const entry of Object.values(all)) {
        if (entry.savedTagsChanged && !entryIsDirty(entry)) entry.savedTagsChanged = false
        const open = entry.conflicts.filter((k) => k in tagEdits(entry))
        if (open.length < entry.conflicts.length) entry.conflicts = open
      }
    },
    { deep: true },
  )

  function forget(id: string): void {
    const { [id]: _removed, ...rest } = entries.value
    entries.value = rest
  }

  /**
   * Return the staged editable view for `id`. Seeded from the saved item the first
   * time and returned as the SAME staged object afterwards, so edits survive selection
   * switches (Q4 auto-preserve). When the saved item changed underneath (a Re-read, a
   * bulk retag), the saved values are refreshed and only the user's own edits stay on top
   * of them; {@link savedTagsChanged} then tells that they moved.
   */
  function draftFor(id: string, item: LibraryItem): TagDraft {
    const existing = entries.value[id]
    const base = snapshot(item)
    if (!existing) {
      entries.value = { ...entries.value, [id]: { base, draft: clone(base), savedTagsChanged: false, conflicts: [] } }
    } else if (!same(base, existing.base)) {
      const dirty = entryIsDirty(existing)
      const entry = rebase(existing, base)
      entries.value = { ...entries.value, [id]: { ...entry, savedTagsChanged: dirty && entry.savedTagsChanged } }
    }
    return entries.value[id]!.draft
  }

  /** The saved values under a recording's draft (null when it has no draft). */
  function baseFor(id: string): TagDraft | null {
    return entries.value[id]?.base ?? null
  }

  function isDirty(id: string): boolean {
    const entry = entries.value[id]
    return entry ? entryIsDirty(entry) : false
  }

  /** Whether the saved Tags changed under this Recording's unsaved edits. */
  function savedTagsChanged(id: string): boolean {
    return isDirty(id) && entries.value[id]!.savedTagsChanged
  }

  /** The edited Tags whose own saved value changed under the edit: a Save overwrites that value. */
  function conflicts(id: string): (keyof Metadata)[] {
    const entry = entries.value[id]
    if (!entry) return []
    const edits = tagEdits(entry)
    return entry.conflicts.filter((k) => k in edits)
  }

  const dirtyCount = computed(() => Object.values(entries.value).filter(entryIsDirty).length)

  /**
   * Commit the active recording's draft via the injected `update`, sending only the
   * changed parts: the new filename and/or the edited Tags. These go with the saved values
   * the draft last knew, so the server can refuse an outdated edit. A no-op (nothing changed)
   * succeeds without a request. The draft is cleared on success; on failure it is kept so the edits and
   * the dirty state survive for a retry.
   */
  async function commit(id: string): Promise<{ ok: boolean }> {
    const entry = entries.value[id]
    if (!entry || !entryIsDirty(entry)) return { ok: true }

    const patch: RecordingEdit = {}
    if (entry.draft.filenameBase !== entry.base.filenameBase) {
      patch.filename = entry.draft.filenameBase
    }
    const metadata = tagEdits(entry)
    const edited = Object.keys(metadata) as (keyof Metadata)[]
    if (edited.length > 0) {
      patch.metadata = clone(metadata)
      patch.base = clone(Object.fromEntries(edited.map((k) => [k, entry.base.metadata[k] ?? null])))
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

  return { draftFor, baseFor, isDirty, savedTagsChanged, conflicts, dirtyCount, commit, discard }
}
