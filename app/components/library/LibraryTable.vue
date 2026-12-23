<script setup lang="ts">
import type { TableColumn, TableRow } from '@nuxt/ui'
import type { LibraryQuery } from '#core/client'
import type { LibraryItem } from '../../composables/useLibrary'
import type { LibraryColumnId, LibraryColumnPref } from '../../composables/useViewPreferences'
import { formatDuration } from '../../utils/formatDuration'
import { recordingTitle } from '../../utils/recordingTitle'

// Library table (#132, Paper "Könyvtár" › Table): title and filename in one cell,
// then the columns chosen in the Columns dialog (#134; by default Album and Duration), in
// the chosen order; sortable by Title, paged with ‹ 1 / 7 ›. Sort and page changes
// flow through v-model:query (the server sorts and pages). Clicking a row makes it the
// active Recording (v-model:active-id). The row's title button is stretched over the whole
// row (an ::after overlay), so the row is one click target and one tab stop; UTable's own
// @select is not used, as it would make every <tr> a second role="button" around it.
// Each row also has a checkbox (#135) for the selection (v-model:selected-ids, kept across
// pages); while any Recording is selected, the pager row shows "N kijelölve" and Törlés
// (the #selection-actions slot takes the further actions, e.g. Tömeges címkézés). "Re-read
// tags" is in that row too, but also without a selection, when it is disabled. During a run it
// shows the progress, then that there is an outcome, and opens the dialog either way.
const props = defineProps<{
  items: LibraryItem[]
  total: number
  /** The table shows a narrowed Library: its empty state says nothing matched. */
  filtered?: boolean
  /** The column set, in order; hidden ones are skipped. Title is always shown. */
  columns: LibraryColumnPref[]
}>()
const query = defineModel<LibraryQuery>('query', { required: true })
const activeId = defineModel<string | null>('activeId', { default: null })
const selectedIds = defineModel<Set<string>>('selectedIds', { default: () => new Set<string>() })
const emit = defineEmits<{ 'bulk-delete': []; reread: [] }>()

const { t } = useI18n()
const { run: rereadRun, processed: rereadProcessed } = useRereadRun()
const rereadButton = computed(() => {
  const { pending, running, files } = rereadRun.value
  if (running) {
    return {
      label: t('shell.library.reread.progress', { n: rereadProcessed.value, total: files.length }),
      icon: 'i-lucide-loader-circle',
    }
  }
  if (pending) return { label: t('shell.library.reread.result'), icon: 'i-lucide-circle-check' }
  return { label: t('shell.library.reread.open'), icon: 'i-lucide-rotate-cw' }
})

// Every column but Title: its width and what its cell shows. These are rendered from the
// column definitions rather than #<id>-cell slots, as the set and order are the user's
// choice (a slot per column would list all ten). Title, the stretched row button and the
// sort control, keeps its own slots below.
const COLUMN_CELLS: Record<Exclude<LibraryColumnId, 'title'>, { width: string; end?: boolean; mono?: boolean; value: (i: LibraryItem) => string }> = {
  artist: { width: 'w-[150px]', value: (i) => i.metadata?.artist ?? '' },
  album: { width: 'w-[164px]', value: (i) => i.metadata?.album ?? '' },
  year: { width: 'w-[72px]', mono: true, value: (i) => i.metadata?.recordedAt?.slice(0, 4) ?? '' },
  track: { width: 'w-[88px]', end: true, mono: true, value: (i) => (i.metadata?.track === undefined ? '' : String(i.metadata.track)) },
  genre: { width: 'w-[130px]', value: (i) => i.metadata?.genre ?? '' },
  comment: { width: 'w-[180px]', value: (i) => i.metadata?.comment ?? '' },
  date: { width: 'w-[112px]', mono: true, value: (i) => i.metadata?.recordedAt ?? '' },
  composer: { width: 'w-[150px]', value: (i) => i.metadata?.composer ?? '' },
  duration: { width: 'w-[72px]', end: true, mono: true, value: (i) => formatDuration(i.audioProperties?.duration) },
  bitrate: { width: 'w-[96px]', end: true, mono: true, value: (i) => (i.audioProperties?.bitrate ? `${i.audioProperties.bitrate} kbps` : '') },
}

// The checkbox column: 16px padding + the 16px box; Title's own padding is the gap.
const SELECT_COLUMN: TableColumn<LibraryItem> = { id: 'select', meta: { class: { th: 'w-8 pr-0', td: 'w-8 pr-0' } } }

const columns = computed<TableColumn<LibraryItem>[]>(() => [
  SELECT_COLUMN,
  ...props.columns
    .filter((c) => c.visible || c.id === 'title')
    .map((c): TableColumn<LibraryItem> => {
      if (c.id === 'title') return { id: 'title' }
      const cell = COLUMN_CELLS[c.id]
      const widthClass = `${cell.width}${cell.end ? ' text-right' : ''}`
      return {
        id: c.id,
        header: () => t(`library.columns.${c.id}`),
        cell: ({ row }) => h('span', { class: ['block truncate', cell.mono && 'font-mono text-xs'] }, cell.value(row.original)),
        meta: { class: { th: widthClass, td: widthClass } },
      }
    }),
])

// --- Selection (#135) -----------------------------------------------------------
// Select-all acts on the loaded page only; Recordings selected on other pages stay selected.
const pageSelection = computed<boolean | 'indeterminate'>(() => {
  const selected = props.items.filter((i) => selectedIds.value.has(i.id)).length
  if (selected === 0) return false
  return selected === props.items.length ? true : 'indeterminate'
})
function select(ids: string[], value: boolean) {
  const next = new Set(selectedIds.value)
  for (const id of ids) {
    if (value) next.add(id)
    else next.delete(id)
  }
  selectedIds.value = next
}

function rowClass(row: TableRow<LibraryItem>): string {
  return activeId.value === row.original.id
    ? 'relative bg-elevated shadow-[inset_3px_0_0_var(--ui-text-highlighted)]'
    : 'relative hover:bg-elevated/50'
}

// --- Sorting by Title (server-side) ------------------------------------------------
const titleSort = computed(() => (query.value.sort === 'title' ? query.value.order ?? 'asc' : null))
function toggleTitleSort() {
  const order = titleSort.value === 'asc' ? 'desc' : 'asc'
  query.value = { ...query.value, sort: 'title', order, page: 1 }
}

// --- Pagination -----------------------------------------------------------------
const pageSize = computed(() => Math.max(1, query.value.pageSize ?? 20))
const currentPage = computed(() => query.value.page ?? 1)
const totalPages = computed(() => Math.max(1, Math.ceil(props.total / pageSize.value)))
function goToPage(page: number) {
  if (page < 1 || page > totalPages.value) return
  query.value = { ...query.value, page }
}
</script>

<template>
  <div data-test="library-table" class="flex flex-col gap-5">
    <UEmpty
      v-if="items.length === 0"
      data-test="library-empty"
      variant="outline"
      icon="i-lucide-library"
      :description="filtered ? t('shell.library.noMatch') : t('library.empty')"
      class="bg-default"
    />

    <UTable
      v-else
      :data="items"
      :columns="columns"
      :get-row-id="(row: LibraryItem) => row.id"
      :meta="{ class: { tr: rowClass } }"
      :ui="{
        root: 'rounded-lg border border-default bg-default',
        base: 'w-full table-fixed',
        thead: 'border-b border-default',
        th: 'h-10 px-4 py-0 text-xs font-semibold text-muted',
        td: 'h-15 px-4 py-0 text-sm text-muted',
        separator: 'bg-(--ui-border)',
      }"
    >
      <template #select-header>
        <UCheckbox
          data-test="select-all"
          color="neutral"
          :model-value="pageSelection"
          :aria-label="t('library.selectAll')"
          @update:model-value="(v) => select(items.map((i) => i.id), v === true)"
        />
      </template>
      <!-- The checkbox sits above the title button's row-wide overlay, so it stays clickable. -->
      <template #select-cell="{ row }">
        <UCheckbox
          :data-test="`row-select-${row.original.id}`"
          color="neutral"
          class="relative z-[1]"
          :model-value="selectedIds.has(row.original.id)"
          :aria-label="t('shell.library.selection.row', { title: recordingTitle(row.original) })"
          @update:model-value="(v) => select([row.original.id], v === true)"
        />
      </template>

      <template #title-header>
        <UButton
          data-test="sort-title"
          color="neutral"
          variant="link"
          size="xs"
          :trailing-icon="titleSort ? (titleSort === 'asc' ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down') : undefined"
          class="gap-1 p-0 text-xs font-semibold text-muted hover:text-highlighted"
          :ui="{ trailingIcon: 'size-3' }"
          @click="toggleTitleSort"
        >
          {{ t('library.columns.title') }}
          <span v-if="titleSort" class="sr-only">{{ t(`shell.library.sorted.${titleSort}`) }}</span>
        </UButton>
      </template>

      <template #title-cell="{ row }">
        <UButton
          data-test="library-row"
          color="neutral"
          variant="link"
          :aria-pressed="activeId === row.original.id"
          class="flex w-full min-w-0 flex-col items-start gap-[3px] p-0 text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
          @click="activeId = row.original.id"
        >
          <span class="w-full truncate text-sm leading-[18px] font-medium text-highlighted">
            {{ recordingTitle(row.original) }}
          </span>
          <span class="w-full truncate font-mono text-xs font-normal text-muted">{{ row.original.filename }}</span>
        </UButton>
      </template>
    </UTable>

    <div v-if="items.length > 0 || selectedIds.size > 0 || rereadRun.pending" class="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 whitespace-nowrap">
      <div v-if="selectedIds.size > 0" data-test="selection-bar" class="flex items-center gap-1.5">
        <span data-test="selection-count" class="pr-2 text-sm font-semibold text-highlighted" aria-live="polite">
          {{ t('shell.library.selection.count', { n: selectedIds.size }) }}
        </span>
        <slot name="selection-actions" />
        <UButton
          data-test="bulk-delete"
          color="error"
          variant="outline"
          size="sm"
          icon="i-lucide-trash-2"
          class="h-8 rounded-sm px-2.5 font-medium ring-default"
          @click="emit('bulk-delete')"
        >
          {{ t('shell.library.selection.delete') }}
        </UButton>
      </div>
      <UButton
        data-test="reread-tags"
        color="neutral"
        variant="outline"
        size="sm"
        :icon="rereadButton.icon"
        class="h-8 rounded-sm px-2.5 font-medium text-highlighted tabular-nums ring-default"
        :ui="{ leadingIcon: rereadRun.running ? 'animate-spin' : '' }"
        :disabled="selectedIds.size === 0 && !rereadRun.pending"
        @click="emit('reread')"
      >
        {{ rereadButton.label }}
      </UButton>
      <div v-if="items.length > 0" class="ml-auto flex items-center gap-1">
        <UButton
          data-test="page-prev"
          color="neutral"
          variant="ghost"
          size="sm"
          icon="i-lucide-chevron-left"
          :aria-label="t('library.pagination.previous')"
          :disabled="currentPage <= 1"
          @click="goToPage(currentPage - 1)"
        />
        <span data-test="page-status" class="font-mono text-xs text-highlighted tabular-nums">
          {{ currentPage }} / {{ totalPages }}
        </span>
        <UButton
          data-test="page-next"
          color="neutral"
          variant="ghost"
          size="sm"
          icon="i-lucide-chevron-right"
          :aria-label="t('library.pagination.next')"
          :disabled="currentPage >= totalPages"
          @click="goToPage(currentPage + 1)"
        />
      </div>
    </div>
  </div>
</template>
