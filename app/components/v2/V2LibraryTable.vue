<script setup lang="ts">
import type { TableColumn, TableRow } from '@nuxt/ui'
import type { LibraryQuery } from '#core/client'
import type { LibraryItem } from '../../composables/useLibrary'
import { formatDuration } from '../../utils/formatDuration'
import { recordingTitle } from '../../utils/recordingTitle'

// v2 Library table (#132, Paper "Könyvtár" › Table): title and filename in one cell,
// Album and Duration; sortable by Title, paged with ‹ 1 / 7 ›. Sort and page changes
// flow through v-model:query (the server sorts and pages). Clicking a row makes it the
// active Recording (v-model:active-id). The row's title button is stretched over the whole
// row (an ::after overlay), so the row is one click target and one tab stop; UTable's own
// @select is not used, as it would make every <tr> a second role="button" around it.
const props = defineProps<{ items: LibraryItem[]; total: number }>()
const query = defineModel<LibraryQuery>('query', { required: true })
const activeId = defineModel<string | null>('activeId', { default: null })

const { t } = useI18n()

const columns: TableColumn<LibraryItem>[] = [
  { id: 'title' },
  { id: 'album', meta: { class: { th: 'w-[164px]', td: 'w-[164px]' } } },
  { id: 'duration', meta: { class: { th: 'w-[72px] text-right', td: 'w-[72px] text-right' } } },
]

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
  <div data-test="v2-library-table" class="flex flex-col gap-5">
    <UEmpty
      v-if="items.length === 0"
      data-test="library-empty"
      variant="outline"
      icon="i-lucide-library"
      :description="t('library.empty')"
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
      <template #album-header>{{ t('library.columns.album') }}</template>
      <template #duration-header>{{ t('library.columns.duration') }}</template>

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
      <template #album-cell="{ row }">
        <span class="block truncate">{{ row.original.metadata?.album }}</span>
      </template>
      <template #duration-cell="{ row }">
        <span class="font-mono text-xs">{{ formatDuration(row.original.audioProperties?.duration) }}</span>
      </template>
    </UTable>

    <div v-if="items.length > 0" class="flex items-center justify-end gap-1">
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
</template>
