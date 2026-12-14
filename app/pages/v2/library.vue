<script setup lang="ts">
import type { LibraryQuery } from '#core/client'
import type { LibraryItem } from '../../composables/useLibrary'

// v2 Library screen (#116; this is the #132 tracer bullet): the Library as a table on the
// left and the read-only Tags inspector on the right, wired to a page-owned useLibrary.
// Search and filter chips, selection, editing, bulk edit and the player bar follow in
// #133–#138. Dropped from the old /library on purpose (not in Paper): the resizable
// split, the hide-inspector toggle, the status bar and the inspector's Play button.
definePageMeta({ layout: 'v2' })
const { t } = useI18n()

const { items, total, error, query, load, hasPrev, hasNext, gotoPrev, gotoNext } = useLibrary()

// The active Recording shown in the inspector; null → the inspector's empty state.
const activeId = ref<string | null>(null)

// Until the first read settles, neither the count, the table nor its empty state shows.
const loaded = ref(false)
onMounted(async () => {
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

// A reload can drop the active Recording from the loaded page: the inspector then empties.
// Not while ↑/↓ is crossing a page boundary: the next Recording is on the page being read,
// and the inspector should go straight to it instead of flashing its empty state.
const navigating = ref(false)
watch(items, (list) => {
  if (navigating.value) return
  if (activeId.value && !list.some((i) => i.id === activeId.value)) activeId.value = null
})

// While ↑/↓ reads the adjacent page, the Recording being left stays in the inspector.
const heldItem = ref<LibraryItem | null>(null)
const activeItem = computed<LibraryItem | null>(
  () => items.value.find((i) => i.id === activeId.value) ?? (navigating.value ? heldItem.value : null),
)
const canPrev = computed(() => hasPrev(activeId.value))
const canNext = computed(() => hasNext(activeId.value))

async function step(go: typeof gotoNext) {
  if (navigating.value) return
  heldItem.value = activeItem.value
  navigating.value = true
  try {
    activeId.value = await go(activeId.value)
  } finally {
    navigating.value = false
    heldItem.value = null
  }
}
</script>

<template>
  <div data-test="v2-library" class="flex min-h-0 flex-1">
    <div class="flex min-w-0 flex-1 flex-col gap-5 overflow-y-auto pt-9 pr-8 pb-8 pl-10">
      <header class="flex flex-col gap-1.5">
        <p class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">{{ t('common.tabs.library') }}</p>
        <h1 class="flex items-baseline gap-2.5">
          <span class="text-[28px] leading-[34px] font-bold tracking-[-0.025em] text-highlighted">
            {{ t('shell.library.title') }}
          </span>
          <span v-if="loaded" data-test="library-count" class="font-mono text-sm text-muted tabular-nums">{{ total }}</span>
        </h1>
      </header>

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
      <V2LibraryTable
        v-else
        v-model:active-id="activeId"
        :query="query"
        :items="items"
        :total="total"
        @update:query="onQuery"
      />
    </div>

    <V2TagInspector
      :item="activeItem"
      :has-prev="canPrev"
      :has-next="canNext"
      @prev="step(gotoPrev)"
      @next="step(gotoNext)"
    />
  </div>
</template>
