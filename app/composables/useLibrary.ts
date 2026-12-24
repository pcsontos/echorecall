import type { AudioProperties, BulkCleanFilter, Generation, LibraryFilterValues, LibraryQuery, Metadata, MetadataPatch, RecordingEdit } from '#core/client'

/**
 * A library entry as served by the REST API: the authoritative `path` stays
 * server-side and is surfaced as `filename` (basename) plus a replay/download
 * `audioUrl`. `skippedTags` is present after a retag when the format dropped
 * fields (FR-021). `audioProperties` (006 · R-AUDIOPROPS) is read-only, computed
 * server-side on read for the status bar + Duration/Bitrate columns.
 */
export interface LibraryItem extends Omit<Generation, 'path'> {
  filename: string
  audioUrl: string
  skippedTags?: string[]
  audioProperties?: AudioProperties
}

/**
 * The outcome of a bulk update: how many Recordings were updated, the ids that failed, and
 * how many of those failed because their file changed outside EchoRecall.
 */
export interface BulkResult {
  succeeded: number
  failed: string[]
  changedOutside: number
}

/** Pull the stable domain error code out of an `$fetch` failure, if any. */
function errorCode(err: unknown): string | undefined {
  const data = (err as { data?: { error?: { code?: string } } })?.data
  return data?.error?.code
}

/** Drop empty/undefined keys so the request URL only carries active filters. */
function toParams(query: LibraryQuery): Record<string, string | number> {
  const params: Record<string, string | number> = {}
  if (query.q) params.q = query.q
  if (query.voiceId) params.voiceId = query.voiceId
  if (query.format) params.format = query.format
  if (query.from) params.from = query.from
  if (query.to) params.to = query.to
  if (query.sort) params.sort = query.sort
  if (query.order) params.order = query.order
  if (query.page) params.page = query.page
  if (query.pageSize) params.pageSize = query.pageSize
  // 006 · R-FILTER — additive, read-only filters.
  if (query.genre) params.genre = query.genre
  if (query.language) params.language = query.language
  if (query.recordedFrom) params.recordedFrom = query.recordedFrom
  if (query.recordedTo) params.recordedTo = query.recordedTo
  return params
}

/**
 * Loads and manages the persisted library with a composable server-side query
 * (US6 / FR-034–037): search / filter / sort / pagination drive `load`, which
 * keeps `items`, `total`, and the effective `page`/`pageSize` in sync. Also:
 * rename a stored file, change some of an item's Tags (retag), permanently delete
 * an entry, and bulk-clean by date/voice. Rename/retag patch the local list in
 * place; delete and bulk-clean reload so `total` and pagination stay correct.
 * Replay is pure playback via each item's `audioUrl` (no provider call).
 */
export function useLibrary() {
  const { t } = useI18n()
  const items = ref<LibraryItem[]>([])
  const total = ref(0)
  const error = ref<string | null>(null)
  // Whether the last `update` was refused because the file changed outside EchoRecall: a
  // Re-read then helps (pcsontos/issue-tracker#247).
  const changedOutside = ref(false)

  // The single source of truth for search/filter/sort/page; the page binds it to
  // LibraryTable (v-model:query) and reloads whenever it changes. The default
  // pageSize matches the server's so the first load needs no write-back.
  const query = ref<LibraryQuery>({ sort: 'createdAt', order: 'desc', page: 1, pageSize: 20 })

  // Reads can overlap (a search typed on, a filter changed): only the latest one's answer is
  // kept, so an earlier read that answers late never replaces it.
  let latestRead = 0
  let readsRunning = 0

  // What the Genre and Language filters offer, from the whole Library
  // (pcsontos/issue-tracker#205). Read along with every page, which does not wait for it: a
  // failure is only logged and keeps the last known values.
  const filterValues = ref<LibraryFilterValues>({ genres: [], languages: [] })
  let valuesReads = 0
  let shownValuesRead = 0
  async function loadFilterValues() {
    const read = ++valuesReads
    try {
      const values = await $fetch<LibraryFilterValues>('/api/library/filter-values')
      // An earlier read that answers late never replaces a later one's answer.
      if (read < shownValuesRead) return
      shownValuesRead = read
      filterValues.value = values
    } catch (err) {
      console.error('[library] reading the filter values failed', err)
    }
  }

  const load = () => {
    loadFilterValues()
    return readPage(false)
  }
  /**
   * Read the page again without the user asking: a failure is only logged and keeps the rows
   * shown. Unless it takes the place of a read still running: then those rows may not match
   * the query any more, and the failure shows as usual.
   */
  const reloadQuietly = () => {
    loadFilterValues()
    return readPage(readsRunning === 0)
  }

  async function readPage(quiet: boolean) {
    const read = ++latestRead
    readsRunning++
    if (!quiet) error.value = null
    try {
      const res = await $fetch<{
        generations: LibraryItem[]
        total: number
        page: number
        pageSize: number
      }>('/api/generations', { query: toParams(query.value) })
      if (read !== latestRead) return
      if (quiet) error.value = null
      items.value = res.generations
      total.value = res.total
      // If we asked for a page past the end (e.g. after deleting the last item
      // on the last page, where the server echoes the now-out-of-range page and
      // returns no rows), read the last valid page instead, so the user is never
      // stranded on an empty page with the pager hidden.
      const lastPage = Math.max(1, Math.ceil(res.total / res.pageSize))
      if (res.page > lastPage) {
        query.value = { ...query.value, page: lastPage }
        await readPage(quiet)
      }
    } catch (err) {
      if (quiet) console.error('[library] quiet reload failed', err)
      else if (read === latestRead) error.value = t('library.loadError')
    } finally {
      readsRunning--
    }
  }

  /** Replace one item in the local list by id (no-op if it is no longer present). */
  function patchLocal(updated: LibraryItem) {
    items.value = items.value.map((item) => (item.id === updated.id ? updated : item))
  }

  /**
   * Rename a stored file and/or change some of its Tags in a single PATCH (FR-030/031);
   * a Tag left out keeps its value, `null` clears it. The server refuses an edit
   * whose `base` is outdated. Sending both in one request keeps the edit atomic — the editor
   * never lands in a partial-success state where one half saved and the other
   * failed. The server re-slugs the name (keeping the extension), retags the
   * stored file, and reports the final filename; the local list is patched on
   * success. An empty/un-sluggable name or a tagging failure yields a specific
   * message and leaves the item unchanged. Clears any prior error up front so a
   * corrected retry can succeed.
   */
  async function update(
    id: string,
    patch: RecordingEdit,
  ): Promise<LibraryItem | undefined> {
    error.value = null
    changedOutside.value = false
    try {
      const updated = await $fetch<LibraryItem>(`/api/generations/${id}`, {
        method: 'PATCH',
        body: patch,
      })
      patchLocal(updated)
      return updated
    } catch (err) {
      const code = errorCode(err)
      changedOutside.value = code === 'FILE_CHANGED'
      if (changedOutside.value) error.value = t('library.errors.changedOutside')
      else if (code === 'INVALID_FILENAME') error.value = t('library.errors.invalidFilename')
      else if (code === 'TAGGING_FAILED') error.value = t('library.errors.retag')
      // A generic failure is reported against whichever change was attempted.
      else error.value = patch.filename !== undefined ? t('library.errors.rename') : t('library.errors.retag')
    }
  }

  /**
   * Permanently delete an entry (FR-032) and reload so `total` and pagination
   * stay correct. The caller is responsible for confirming the action first.
   * Returns whether the entry was deleted: `error` then tells a failed delete
   * (false) from a failed reload after it (true).
   */
  async function remove(id: string): Promise<boolean> {
    error.value = null
    try {
      await $fetch(`/api/generations/${id}`, { method: 'DELETE' })
    } catch {
      error.value = t('library.errors.delete')
      return false
    }
    await load()
    return true
  }

  /**
   * Bulk-clean the library by date and/or voice (FR-037): remove every matching
   * item and its audio, then reload. Returns how many were removed and their ids
   * (undefined on failure: `error` then says so). The caller confirms first. An
   * empty filter is rejected server-side.
   */
  async function bulkClean(filter: BulkCleanFilter): Promise<{ deleted: number; ids: string[] } | undefined> {
    error.value = null
    let res: { deleted: number; ids: string[] }
    try {
      res = await $fetch<{ deleted: number; ids: string[] }>('/api/library/bulk-clean', {
        method: 'POST',
        body: filter,
      })
    } catch {
      error.value = t('library.errors.bulkClean')
      return
    }
    await load()
    return res
  }

  /**
   * How many Recordings a bulk-clean with this filter would delete: the list's `total`
   * for the same voice / created_at filter (the server builds both from one WHERE).
   * Throws on failure.
   */
  async function countMatching(filter: BulkCleanFilter): Promise<number> {
    const res = await $fetch<{ total: number }>('/api/generations', {
      query: toParams({ voiceId: filter.voiceId, from: filter.from, to: filter.to, pageSize: 1 }),
    })
    return res.total
  }

  /**
   * 006 · R-BULK — delete the ids one by one, isolating per-id failures (one bad
   * delete must not abandon the rest), then reload ONCE (not per item) so `total`
   * and pagination stay correct. Returns the per-id outcome so the caller can keep
   * failed ids selected for retry; any failure also surfaces the delete error.
   * The caller confirms first; the items watcher clears a dropped active selection.
   */
  async function removeMany(ids: string[]): Promise<{ succeeded: string[]; failed: string[] }> {
    error.value = null
    const succeeded: string[] = []
    const failed: string[] = []
    for (const id of ids) {
      try {
        await $fetch(`/api/generations/${id}`, { method: 'DELETE' })
        succeeded.push(id)
      } catch {
        failed.push(id)
      }
    }
    // After the reload (load() clears `error` as it starts), surface any failure, unless
    // the reload itself failed: that error must stay visible.
    await load()
    if (failed.length > 0 && !error.value) error.value = t('library.errors.delete')
    return { succeeded, failed }
  }

  /** Read one Library entry by id (it may be on a page that is not loaded); throws on failure. */
  function getOne(id: string): Promise<LibraryItem> {
    return $fetch<LibraryItem>(`/api/generations/${id}`)
  }

  /**
   * Read one Recording again and show it in place, without reading the page (so it stays
   * where it is even if it no longer matches the filter). Returns whether it could be read.
   */
  async function refresh(id: string): Promise<boolean> {
    try {
      patchLocal(await getOne(id))
      return true
    } catch {
      return false
    }
  }

  /**
   * Overwrite several tag fields across the selection (006 · R-BULK, extended to many
   * fields in #136), reusing the per-item retag (`update`): ONE update per Recording
   * carrying every change. Only the changed Tags are sent, the server keeps the others, so
   * a selected row may be on a page that is not loaded. Runs SEQUENTIALLY (keeps the
   * single-writer behaviour + deterministic reporting). An empty value clears its field.
   * Returns the succeeded count and the ids that failed (surface them, leave the rest
   * applied).
   */
  async function bulkRetagFields(
    ids: string[],
    changes: { field: keyof Metadata; value: unknown }[],
  ): Promise<BulkResult> {
    const metadata: MetadataPatch = Object.fromEntries(
      changes.map(({ field, value }) => [field, value === '' || value === undefined ? null : value]),
    )
    const result: BulkResult = { succeeded: 0, failed: [], changedOutside: 0 }
    for (const id of ids) {
      if (await update(id, { metadata })) {
        result.succeeded++
      } else {
        result.failed.push(id)
        if (changedOutside.value) result.changedOutside++
      }
    }
    return result
  }

  // --- 006 · R-NAV — cross-page Previous/Next over the filtered result set. Within
  // the loaded page they move by index; at a page boundary they load the adjacent
  // page and select its first (Next) / last (Prev) row. Disabled only at the GLOBAL
  // first/last, derived from total + page + pageSize. ---
  function effectivePage(): number {
    return query.value.page && query.value.page > 0 ? query.value.page : 1
  }
  function effectivePageSize(): number {
    return query.value.pageSize && query.value.pageSize > 0 ? query.value.pageSize : 20
  }
  function globalIndex(id: string | null): number {
    if (!id) return -1
    const within = items.value.findIndex((i) => i.id === id)
    return within < 0 ? -1 : (effectivePage() - 1) * effectivePageSize() + within
  }

  /** Whether a globally-previous recording exists (false at the very first row). */
  function hasPrev(id: string | null): boolean {
    return globalIndex(id) > 0
  }
  /** Whether a globally-next recording exists (false at the very last row). */
  function hasNext(id: string | null): boolean {
    const g = globalIndex(id)
    return g >= 0 && g < total.value - 1
  }

  /** Resolve the next active id, loading the next page at a boundary. */
  async function gotoNext(id: string | null): Promise<string | null> {
    const within = items.value.findIndex((i) => i.id === id)
    if (within < 0) return id
    if (within < items.value.length - 1) return items.value[within + 1]!.id
    if (!hasNext(id)) return id
    query.value = { ...query.value, page: effectivePage() + 1 }
    await load()
    return items.value[0]?.id ?? id
  }

  /** Resolve the previous active id, loading the previous page at a boundary. */
  async function gotoPrev(id: string | null): Promise<string | null> {
    const within = items.value.findIndex((i) => i.id === id)
    if (within < 0) return id
    if (within > 0) return items.value[within - 1]!.id
    if (!hasPrev(id)) return id
    query.value = { ...query.value, page: effectivePage() - 1 }
    await load()
    return items.value[items.value.length - 1]?.id ?? id
  }

  return {
    items,
    total,
    error,
    changedOutside,
    query,
    filterValues,
    loadFilterValues,
    load,
    reloadQuietly,
    update,
    remove,
    bulkClean,
    countMatching,
    removeMany,
    bulkRetagFields,
    getOne,
    refresh,
    hasPrev,
    hasNext,
    gotoNext,
    gotoPrev,
  }
}
