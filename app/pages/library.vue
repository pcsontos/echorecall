<script setup lang="ts">
import { hasBulkCleanFilter, type BulkCleanFilter, type LibraryQuery } from '#core/client'
import type { BulkResult, LibraryItem } from '../composables/useLibrary'
import type { TagDraft } from '../composables/useTagDrafts'
import {
  defaultInspectorFields,
  defaultLibraryTableColumns,
  type InspectorFieldId,
  type LibraryColumnId,
} from '../composables/useViewPreferences'
import { recordingTitle } from '../utils/recordingTitle'
import type { BulkChange } from '../components/library/BulkTagDialog.vue'

// The Library screen (#116, at /library since the cutover #152; #132 was the tracer
// bullet): the Library as a table on the left and the read-only Tags inspector on the
// right, wired to a page-owned useLibrary.
// #133 made the inspector editable, #134 added search and filter chips, #135 selecting and
// deleting, #136 bulk tagging, #137 the player bar under both for the active Recording,
// #138 library cleanup from the header's ⋯ menu.
// Dropped from the old /library on purpose (not in Paper): the resizable split, the
// hide-inspector toggle, the status bar and the inspector's Play button.
const { t, locale } = useI18n()

const {
  items,
  total,
  error,
  changedOutside,
  query,
  filterValues,
  loadFilterValues,
  load,
  reloadQuietly,
  hasPrev,
  hasNext,
  gotoPrev,
  gotoNext,
  update,
  remove,
  removeMany,
  bulkRetagFields,
  getOne,
  refresh,
  bulkClean,
  countMatching,
} = useLibrary()
const { inspectorFields, setInspectorFields, libraryTableColumns, setLibraryTableColumns } = useViewPreferences()

// The active Recording shown in the inspector; null → the inspector's empty state.
const activeId = ref<string | null>(null)

// Another page is shown while this one is kept alive (pcsontos/issue-tracker#260).
const away = ref(false)

// Until the first read settles, neither the count, the table nor its empty state shows.
const loaded = ref(false)
// The field choice lives in localStorage, which the server cannot read: until the page is
// mounted, render the default field set, or hydration keeps the server's fields and order.
const hydrated = ref(false)
const fields = computed(() => (hydrated.value ? inspectorFields.value : defaultInspectorFields()))
const columns = computed(() => (hydrated.value ? libraryTableColumns.value : defaultLibraryTableColumns()))
onMounted(async () => {
  hydrated.value = true
  await load()
  loaded.value = true
})

// A sort or page change from the table replaces the query and reads that page. (No
// watcher on `query`: ↑/↓ across a page boundary bumps the page and reads it inside
// useLibrary, and a watcher would read the same page a second time.)
function onQuery(next: LibraryQuery) {
  query.value = next
  load()
}

// --- Search (#134) --------------------------------------------------------------------
// The field shows what is typed at once; the Library is read again after a short pause in
// typing, from page 1, so every keystroke does not start a read of its own.
const searchInput = ref<{ inputRef?: HTMLInputElement | null } | null>(null)
const SEARCH_DELAY_MS = 250
const search = ref(query.value.q ?? '')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (value) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    const q = value.trim() || undefined
    if (q === query.value.q) return
    onQuery({ ...query.value, q, page: 1 })
  }, SEARCH_DELAY_MS)
})
onBeforeUnmount(() => clearTimeout(searchTimer))

// --- Filter chips (#134) --------------------------------------------------------------
// Genre and Language offer the values of the whole Library, whatever the other filters are.
const sorted = (values: string[]) => [...values].sort((a, b) => a.localeCompare(b, locale.value))
const genreOptions = computed(() => sorted(filterValues.value.genres))
const languageOptions = computed(() => sorted(filterValues.value.languages))
// Whether the table shows a narrowed Library (its empty state then says nothing matched).
const filtered = computed(() => {
  const q = query.value
  return !!(q.q || q.format || q.genre || q.language || q.recordedFrom || q.recordedTo)
})

// A reload can drop the active Recording from the loaded page: the inspector then empties
// (not after the reload that follows a Re-read, see reloadKeepingOpen).
// Not while ↑/↓ is crossing a page boundary: the next Recording is on the page being read,
// and the inspector should go straight to it instead of flashing its empty state.
const navigating = ref(false)
// How many reloads after a Re-read are going on.
let keepOpenReloads = 0
watch(items, (list) => {
  if (navigating.value || keepOpenReloads > 0) return
  if (activeId.value && !list.some((i) => i.id === activeId.value)) activeId.value = null
})

// The Recording last shown: it stays in the inspector when the page no longer holds it, while
// ↑/↓ reads the adjacent page and after the reload that follows a Re-read.
const heldItem = ref<LibraryItem | null>(null)
const activeItem = computed<LibraryItem | null>(
  () => items.value.find((i) => i.id === activeId.value)
    ?? (heldItem.value?.id === activeId.value ? heldItem.value : null),
)
watch(activeItem, (item) => {
  heldItem.value = item
})
const canPrev = computed(() => hasPrev(activeId.value))
const canNext = computed(() => hasNext(activeId.value))

// --- Editing the Tags (#133) ----------------------------------------------------------
// Staged edits per Recording: switching Recordings keeps them, Save
// commits the active one through useLibrary.update, Discard drops it.
const drafts = useTagDrafts({ update })
// The staged view the inspector edits. Seeded in a watcher, not a computed, so seeding never
// writes reactive state mid-render; draftFor returns the same object for a Recording that
// already has edits.
const activeDraft = ref<TagDraft | null>(null)
// Why the last Save failed, kept with its Recording: another one may be opened meanwhile.
const saveFailure = ref<{ id: string; message: string; offerReread: boolean } | null>(null)
function seedDraft() {
  const item = activeItem.value
  const before = item && drafts.baseFor(item.id)
  activeDraft.value = item ? drafts.draftFor(item.id, item) : null
  // New saved values came in under the edit (e.g. the start-up Re-read has ended): a Save
  // refused because the old ones were outdated can be tried again.
  if (before && drafts.baseFor(item.id) !== before && saveFailure.value?.id === item.id && saveFailure.value.offerReread) {
    saveFailure.value = null
  }
}
watch(activeItem, seedDraft, { immediate: true })
const activeBase = computed(() => (activeDraft.value && activeItem.value ? drafts.baseFor(activeItem.value.id) : null))
const activeDirty = computed(() => (activeItem.value ? drafts.isDirty(activeItem.value.id) : false))

const saving = ref(false)
const activeFailure = computed(() => (saveFailure.value?.id === activeItem.value?.id ? saveFailure.value : null))
const activeSavedChanged = computed(() => (activeItem.value ? drafts.savedTagsChanged(activeItem.value.id) : false))
const activeConflicts = computed(() => (activeItem.value ? drafts.conflicts(activeItem.value.id) : []))
const inspector = ref<{ focusSave: () => void } | null>(null)
async function save() {
  const id = activeItem.value?.id
  if (!id || !activeDirty.value || saving.value) return
  saving.value = true
  saveFailure.value = null
  try {
    const { ok } = await drafts.commit(id)
    if (ok) {
      // A saved edit can change the sort order: read the page again.
      await load()
    } else {
      // useLibrary reports the failed PATCH through its shared `error`, which this page
      // shows as "the Library cannot be read" in place of the table. A failed Save is the
      // inspector's to show; the table stays.
      saveFailure.value = { id, message: error.value ?? t('library.errors.retag'), offerReread: changedOutside.value }
      error.value = null
    }
  } finally {
    saving.value = false
  }
}
// The Re-read offered after a Save was refused (pcsontos/issue-tracker#247). The Recording is
// refreshed in place, so it stays open even if it no longer matches the filter; the drafts
// keep the unsaved edits on top of the new values. Saving them stays the user's step.
async function rereadActive() {
  const id = activeFailure.value?.id
  if (!id || saving.value) return
  saving.value = true
  try {
    if ((await rereadRecording(id)) === 'unreadable') {
      saveFailure.value = { id, message: t('shell.library.inspector.rereadFailed'), offerReread: false }
    } else {
      // The page is not read again, only this Recording and what the filters offer.
      loadFilterValues()
      saveFailure.value = (await refreshShown(id)) ? null : { id, message: t('library.loadError'), offerReread: false }
    }
  } finally {
    saving.value = false
  }
  await nextTick()
  if (activeId.value === id) inspector.value?.focusSave()
}
function discard() {
  const id = activeItem.value?.id
  if (!id) return
  drafts.discard(id)
  saveFailure.value = null
  seedDraft()
}
const dialogOpen = computed(() => [fieldsOpen, columnsOpen, deleteOpen, bulkOpen, cleanOpen, rereadOpen].some((o) => o.value))
// ⌘S (macOS) / Ctrl+S saves the active Recording instead of the browser's "Save page";
// not while a dialog is open.
// (The filename field stages a name being typed before this runs, or stops the event when
// the name is empty.)
function onKeydown(event: KeyboardEvent) {
  if (away.value) return
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (!dialogOpen.value) save()
    return
  }
  // "/" jumps to the search field (#134), unless it is being typed into a field, or a
  // dialog, a chip menu or the Date calendar is open.
  if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isTyping(event.target)) {
    if (dialogOpen.value || inOverlay(event.target)) return
    event.preventDefault()
    searchInput.value?.inputRef?.focus()
  }
}
function inOverlay(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('[role="dialog"], [role="menu"]')
}
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

// The Visible fields dialog (the inspector's gear): which fields the inspector shows, in
// what order. The source text block and the Notes tag have their own labels.
const fieldsOpen = useOpenState()
const columnsOpen = useOpenState()
function fieldLabel(id: InspectorFieldId): string {
  if (id === 'sourceText') return t('shell.library.inspector.sourceText')
  return t(`library.inspector.fields.${id === 'text' ? 'notes' : id}`)
}

// The Columns dialog (#134, the column chooser above the table): which columns the table
// shows, in what order; Title is always shown.
const columnLabel = (id: LibraryColumnId) => t(`library.columns.${id}`)

// --- Selecting and deleting (#135) ----------------------------------------------------
// The selection is kept across pages and reads; Törlés in the selection bar deletes it, the
// inspector's trash icon deletes the active Recording, each after its confirmation. What is
// deleted is fixed when the dialog opens, so neither a selection change nor ↑/↓ finishing
// behind it changes it. A deleted Recording leaves the selection and loses its unsaved Tags
// edits; the ones that could not be deleted stay selected, and the message above the table
// says so.
const selectedIds = ref(new Set<string>())
const deleteError = ref<string | null>(null)
type PendingDelete = { kind: 'selection'; ids: string[] } | { kind: 'one'; id: string; title: string }
// Kept after the dialog closes, so its texts do not change while it fades out.
const pendingDelete = ref<PendingDelete | null>(null)
const deleteOpen = useOpenState()
function askBulkDelete() {
  pendingDelete.value = { kind: 'selection', ids: [...selectedIds.value] }
  deleteOpen.value = true
}
function askDeleteOne() {
  if (!activeItem.value) return
  pendingDelete.value = { kind: 'one', id: activeItem.value.id, title: recordingTitle(activeItem.value) }
  deleteOpen.value = true
}
const deleteDialog = computed(() => {
  const pending = pendingDelete.value
  if (pending?.kind === 'one') {
    return {
      title: t('shell.library.delete.oneTitle'),
      message: t('shell.library.delete.oneMessage', { title: pending.title }),
      confirm: t('shell.library.delete.oneConfirm'),
    }
  }
  const n = pending?.ids.length ?? 0
  return {
    title: t('shell.library.delete.manyTitle', n),
    message: t('shell.library.delete.manyMessage'),
    confirm: t('shell.library.delete.manyConfirm', n),
  }
})
async function confirmDelete() {
  const pending = pendingDelete.value
  deleteOpen.value = false
  if (!pending) return
  deleteError.value = null
  if (pending.kind === 'one') {
    if (await remove(pending.id)) {
      afterDelete([pending.id])
    } else {
      // useLibrary reports a failed delete through its shared `error`, which this page shows
      // as "the Library cannot be read" in place of the table; a failed delete keeps the table.
      error.value = null
      deleteError.value = t('shell.library.delete.oneFailed')
    }
    return
  }
  const { succeeded, failed } = await removeMany(pending.ids)
  afterDelete(succeeded)
  if (failed.length > 0) {
    // As above; but a failed reload after the deletes is the Library's error, and stays.
    if (error.value === t('library.errors.delete')) error.value = null
    deleteError.value = t('shell.library.delete.failed', failed.length)
  }
}

function afterDelete(deleted: string[]) {
  if (deleted.length === 0) return
  // The sidebar's Library count follows.
  refreshLibraryTotal()
  const gone = new Set(deleted)
  selectedIds.value = new Set([...selectedIds.value].filter((id) => !gone.has(id)))
  for (const id of deleted) drafts.discard(id)
  if (activeId.value && gone.has(activeId.value)) activeId.value = null
}

// --- Bulk tagging (#136) --------------------------------------------------------------
// "Tömeges címkézés" in the selection bar changes several Tags across the selection. The
// Recordings it writes are fixed when the dialog opens. The preview shows the first selected
// one, read by its id when it is not on the loaded page. Apply writes one update per
// Recording, then reads the page again, so the table shows what was saved; the dialog stays
// open with the succeeded / failed summary.
const bulkOpen = useOpenState()
const bulkIds = ref<string[]>([])
const bulkPreview = ref<LibraryItem | null>(null)
const bulkPreviewLoading = ref(false)
const bulkResult = ref<BulkResult | null>(null)
const bulkApplying = ref(false)
// Unsaved inspector edits of a selected Recording would, once saved, overwrite the change in
// a field both touch: the dialog says how many there are.
const bulkUnsaved = computed(() => bulkIds.value.filter((id) => drafts.isDirty(id)).length)
async function readBulkPreview() {
  const first = bulkIds.value[0]
  const loadedItem = items.value.find((i) => i.id === first)
  if (loadedItem || !first) {
    bulkPreview.value = loadedItem ?? null
    return
  }
  bulkPreviewLoading.value = true
  try {
    bulkPreview.value = await getOne(first)
  } catch {
    bulkPreview.value = null
  } finally {
    bulkPreviewLoading.value = false
  }
}
function openBulkTag() {
  bulkIds.value = [...selectedIds.value]
  bulkResult.value = null
  bulkPreview.value = null
  bulkOpen.value = true
  readBulkPreview()
}
async function applyBulkTag(changes: BulkChange[]) {
  if (bulkApplying.value) return
  bulkApplying.value = true
  try {
    const result = await bulkRetagFields(bulkIds.value, changes)
    // A failed update is the dialog's to report: useLibrary's shared `error` (shown in place of
    // the table) is cleared as the next update or the reload starts, and the reload keeps a
    // failed read of its own.
    await load()
    bulkResult.value = result
    // The preview's current values are now the saved ones.
    await readBulkPreview()
  } finally {
    bulkApplying.value = false
  }
}

// --- Re-read tags (pcsontos/issue-tracker#245) -------------------------------------------
// Brings the Tags of the selected Recordings in line with their files. The run belongs to the
// app (useRereadRun) and goes on when the dialog is closed or the page is left; the page only
// opens the dialog and follows the end of the run.
const rereadOpen = useOpenState()
const { run: rereadRun, outcome: rereadOutcome, start: startReread } = useRereadRun()
// What each Recording seen so far is called: a selected one may be on a page that is not loaded.
const seenTitles = new Map<string, string>()
watch(items, (list) => {
  for (const i of list) seenTitles.set(i.id, recordingTitle(i))
})
// Unsaved inspector edits are kept, over the values read from the file: the dialog says how
// many Recordings have some.
const rereadUnsaved = computed(() => rereadRun.value.files.filter((f) => drafts.isDirty(f.id)).length)
/** Start a run over the selection, or show the one there is. */
function openReread() {
  if (!rereadRun.value.pending) startReread([...selectedIds.value].map((id) => ({ id, name: seenTitles.get(id) ?? id })))
  rereadOpen.value = true
}
// At the end the page is read again once, and the Recordings of the run leave the selection:
// others may have been selected behind a run in the background.
watch(() => rereadRun.value.running, (running) => {
  if (running) return
  dueReload.value = load
  const done = new Set(rereadRun.value.files.map((f) => f.id))
  selectedIds.value = new Set([...selectedIds.value].filter((id) => !done.has(id)))
})
// Until then the page follows each file that has been read: saving over the old values would
// overwrite the outside edit, as the server no longer sees one. A Save refused because of that
// edit can be tried again.
watch(() => rereadRun.value.files.map((f) => f.state), (states, before) => {
  const { files, running } = rereadRun.value
  files.forEach(({ id, state }, i) => {
    if (state === before[i] || (state !== 'updated' && state !== 'unchanged')) return
    if (saveFailure.value?.id === id) saveFailure.value = null
    // The last file is covered by the reload.
    if (state === 'updated' && running) refreshShown(id)
  })
})
// With the dialog closed, a screen reader hears the end of the run from the page.
const rereadStatus = computed(() => {
  const { pending, running } = rereadRun.value
  return pending && !running && !rereadOpen.value ? `${t('shell.library.reread.result')}: ${rereadOutcome.value}` : ''
})

// --- Reading the page again after a Re-read ----------------------------------------------
// A Re-read runs behind the page: when it ends, the page is read again once, but not over the
// first read or ↑/↓ crossing a page boundary: those would lose their own answer.
const dueReload = shallowRef<(() => Promise<void>) | null>(null)
watch([dueReload, loaded, navigating], () => {
  const read = dueReload.value
  if (!read || !loaded.value || navigating.value) return
  dueReload.value = null
  reloadKeepingOpen(read)
})
// The open Recording stays open, with its new Tags, even if they take it off the page: it may
// be playing or being edited.
async function reloadKeepingOpen(read: () => Promise<void>) {
  keepOpenReloads++
  await read()
  await nextTick() // the watcher on `items` has run
  keepOpenReloads--
  const id = activeId.value
  if (id && !items.value.some((i) => i.id === id)) await refreshShown(id)
}
/**
 * Read one Recording again if the page shows it: in the table, or open while off the page.
 * Returns false when it could not be read.
 */
async function refreshShown(id: string): Promise<boolean> {
  if (items.value.some((i) => i.id === id)) return refresh(id)
  if (heldItem.value?.id !== id) return true
  const fresh = await getOne(id).catch(() => null)
  if (fresh && heldItem.value?.id === id) heldItem.value = fresh
  return fresh !== null
}

// --- The Re-read at startup (pcsontos/issue-tracker#250) ---------------------------------
// When it changed something, the page is read again without a word, also if that fails.
const { changed: changedAtStartup } = useStartupReread()
watch(changedAtStartup, (changed) => {
  if (changed) dueReload.value ??= reloadQuietly
})

// --- Reading the page again after a Generate run -----------------------------------------
// A run goes on while the Library is shown (#259); its new Recordings show when it ends.
const generateRun = useRunProgress()
watch(() => generateRun.value.state, (_, before) => {
  // Away, the reload on return covers it.
  if (before === 'running' && !away.value) dueReload.value ??= reloadQuietly
})

// --- Another page is shown while this one is kept alive (pcsontos/issue-tracker#260) -----
onDeactivated(() => { away.value = true })
onActivated(() => {
  if (!away.value) return // the first showing
  away.value = false
  for (const [el, { top, left }] of scrolled) {
    el.scrollTop = top
    el.scrollLeft = left
  }
  // The Gateway may have been changed in Settings.
  catalogRequested = false
  dueReload.value ??= reloadQuietly
})
// A detached page loses its scroll positions, before any hook could read them: note each scroll.
const scrolled = new Map<Element, { top: number; left: number }>()
function onScroll(event: Event) {
  const el = event.target as Element
  scrolled.set(el, { top: el.scrollTop, left: el.scrollLeft })
}

// --- Library cleanup (#138) ------------------------------------------------------------
// "Könyvtár takarítása" in the header's ⋯ menu deletes every Recording that matches a voice
// and/or creation date range. The count comes from the list API with the same filter (the
// server builds both from one WHERE); only the latest read's answer is kept. Bulk-clean
// reports the deleted ids, which then leave the selection, the unsaved edits and the
// inspector as after any delete.
const cleanOpen = useOpenState()
const cleanFilter = ref<BulkCleanFilter>({})
const cleanCount = ref<number | null>(null)
const cleanCountError = ref(false)
const cleaning = ref(false)
// The voices on offer: the Generate catalog (built-in and gateway voices), read on first open.
const { catalog, loadCatalog } = useSpeechCatalog()
let catalogRequested = false
const cleanVoices = computed(() => catalog.value.voices.map((v) => ({ id: v.id, label: v.label })))
// Bumped by every count read: an answer is kept only if no later read has started.
let countReadSeq = 0
async function readCleanCount() {
  const read = ++countReadSeq
  cleanCount.value = null
  cleanCountError.value = false
  const filter = cleanFilter.value
  if (!hasBulkCleanFilter(filter)) return
  try {
    const n = await countMatching(filter)
    if (read === countReadSeq) cleanCount.value = n
  } catch {
    if (read === countReadSeq) cleanCountError.value = true
  }
}
watch(cleanFilter, () => {
  if (cleanOpen.value) readCleanCount()
})
function openCleanup() {
  cleanFilter.value = {}
  cleanOpen.value = true
  readCleanCount()
  if (!catalogRequested) {
    catalogRequested = true
    loadCatalog()
  }
}
async function confirmCleanup() {
  const filter = cleanFilter.value
  if (cleaning.value || !cleanCount.value || !hasBulkCleanFilter(filter)) return
  cleaning.value = true
  deleteError.value = null
  try {
    const result = await bulkClean(filter)
    if (result) {
      afterDelete(result.ids)
    } else {
      // useLibrary reports the failure through its shared `error`, shown in place of the
      // table; a failed cleanup keeps the table and says so above it.
      error.value = null
      deleteError.value = t('shell.library.cleanup.failed')
    }
    cleanOpen.value = false
  } finally {
    cleaning.value = false
  }
}
const headerMenuOpen = useOpenState()
const headerMenu = computed(() => [
  { label: t('shell.library.cleanup.open'), icon: 'i-lucide-trash-2', onSelect: openCleanup },
])

async function step(go: typeof gotoNext) {
  if (navigating.value) return
  navigating.value = true
  try {
    activeId.value = await go(activeId.value)
  } finally {
    navigating.value = false
  }
}
</script>

<template>
  <div data-test="library" class="flex min-h-0 flex-1 flex-col" @scroll.capture.passive="onScroll">
    <div class="flex min-h-0 flex-1">
      <div class="flex min-w-0 flex-1 flex-col gap-5 overflow-y-auto pt-9 pr-8 pb-8 pl-10">
        <header class="flex items-end justify-between gap-6">
          <div class="flex flex-col gap-1.5">
            <p class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">{{ t('common.tabs.library') }}</p>
            <h1 class="flex items-baseline gap-2.5">
              <span class="text-[28px] leading-[34px] font-bold tracking-[-0.025em] text-highlighted">
                {{ t('shell.library.title') }}
              </span>
              <span v-if="loaded" data-test="library-count" class="font-mono text-sm text-muted tabular-nums">{{ total }}</span>
            </h1>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <UInput
              ref="searchInput"
              v-model="search"
              data-test="library-search"
              type="search"
              icon="i-lucide-search"
              :placeholder="t('shell.library.search.placeholder')"
              :aria-label="t('shell.library.search.label')"
              aria-keyshortcuts="/"
              class="w-[300px] shrink-0"
              :ui="{ base: 'h-10 rounded-[10px] text-sm', trailing: 'pe-3' }"
            >
              <template #trailing>
                <UKbd value="/" variant="outline" />
              </template>
            </UInput>
            <UDropdownMenu v-model:open="headerMenuOpen" :items="headerMenu" :content="{ align: 'end' }">
              <UButton
                data-test="library-menu"
                color="neutral"
                variant="outline"
                icon="i-lucide-ellipsis"
                :aria-label="t('shell.library.cleanup.menu')"
                class="size-10 justify-center rounded-[10px]"
              />
            </UDropdownMenu>
          </div>
        </header>

        <LibraryFilters
          :query="query"
          :genres="genreOptions"
          :languages="languageOptions"
          @update:query="onQuery"
          @open-columns-dialog="columnsOpen = true"
        />

        <UAlert
          v-if="deleteError"
          data-test="delete-error"
          role="alert"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          :title="deleteError"
          close
          @update:open="deleteError = null"
        />
        <UAlert
          v-if="error"
          data-test="library-error"
          role="alert"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          :title="error"
        >
          <template #actions>
            <UButton data-test="library-retry" color="error" variant="outline" size="xs" @click="load">
              {{ t('shell.library.retry') }}
            </UButton>
          </template>
        </UAlert>
        <p v-else-if="!loaded" class="text-sm text-muted">{{ t('common.loading') }}</p>
        <LibraryTable
          v-else
          v-model:active-id="activeId"
          v-model:selected-ids="selectedIds"
          :query="query"
          :items="items"
          :total="total"
          :filtered="filtered"
          :columns="columns"
          @update:query="onQuery"
          @bulk-delete="askBulkDelete"
          @reread="openReread"
        >
          <template #selection-actions>
            <UButton
              data-test="open-bulk-tag-edit"
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-tag"
              class="h-8 rounded-sm px-2.5 font-medium text-highlighted ring-default"
              @click="openBulkTag"
            >
              {{ t('shell.library.bulkTag.open') }}
            </UButton>
          </template>
        </LibraryTable>
      </div>

      <TagInspector
        ref="inspector"
        v-model:draft="activeDraft"
        :item="activeItem"
        :has-prev="canPrev"
        :has-next="canNext"
        :fields="fields"
        :base="activeBase"
        :dirty="activeDirty"
        :dirty-count="drafts.dirtyCount.value"
        :saving="saving"
        :save-error="activeFailure?.message ?? null"
        :offer-reread="activeFailure?.offerReread ?? false"
        :saved-tags-changed="activeSavedChanged"
        :conflicts="activeConflicts"
        @prev="step(gotoPrev)"
        @next="step(gotoNext)"
        @save="save"
        @discard="discard"
        @reread="rereadActive"
        @delete="askDeleteOne"
        @open-fields-dialog="fieldsOpen = true"
      />
    </div>
    <PlayerBar v-if="activeItem" :src="activeItem.audioUrl" :title="recordingTitle(activeItem)" />
    <ConfirmDialog
      :open="deleteOpen"
      :title="deleteDialog.title"
      :message="deleteDialog.message"
      :confirm-label="deleteDialog.confirm"
      :cancel-label="t('shell.library.delete.cancel')"
      icon="i-lucide-trash-2"
      tone="error"
      @confirm="confirmDelete"
      @cancel="deleteOpen = false"
    />
    <BulkTagDialog
      :open="bulkOpen"
      :count="bulkIds.length"
      :preview="bulkPreview"
      :preview-loading="bulkPreviewLoading"
      :result="bulkResult"
      :applying="bulkApplying"
      :unsaved="bulkUnsaved"
      @apply="applyBulkTag"
      @close="bulkOpen = false"
    />
    <p data-test="reread-status" role="status" class="sr-only">{{ rereadStatus }}</p>
    <RereadDialog
      :open="rereadOpen"
      :unsaved="rereadUnsaved"
      @close="rereadOpen = false"
    />
    <BulkCleanDialog
      v-model:filter="cleanFilter"
      :open="cleanOpen"
      :voices="cleanVoices"
      :count="cleanCount"
      :count-error="cleanCountError"
      :cleaning="cleaning"
      @confirm="confirmCleanup"
      @close="cleanOpen = false"
    />
    <VisibleFieldsDialog
      v-model:open="fieldsOpen"
      :fields="inspectorFields"
      :defaults="defaultInspectorFields"
      :label="fieldLabel"
      :title="t('shell.library.fields.title')"
      :description="t('shell.library.fields.description')"
      field-test-prefix="field"
      dialog-test-prefix="inspector-fields"
      @apply="setInspectorFields"
    />
    <VisibleFieldsDialog
      v-model:open="columnsOpen"
      :fields="libraryTableColumns"
      :defaults="defaultLibraryTableColumns"
      :label="columnLabel"
      :locked="['title']"
      :locked-label="t('shell.library.columns.alwaysVisible')"
      :title="t('shell.library.columns.title')"
      :description="t('shell.library.columns.description')"
      field-test-prefix="column"
      dialog-test-prefix="columns"
      @apply="setLibraryTableColumns"
    />
  </div>
</template>
