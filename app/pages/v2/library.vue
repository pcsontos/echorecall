<script setup lang="ts">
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

// Until the first read settles, neither the table nor its empty state shows.
const loaded = ref(false)
onMounted(async () => {
  await load()
  loaded.value = true
})
// Sort and page changes replace the query → reload. ↑/↓ across a page boundary also
// bumps the page and loads via useLibrary; the reload this triggers is the same page.
watch(query, load)

// A reload can drop the active Recording from the loaded page: the inspector then empties.
watch(items, (list) => {
  if (activeId.value && !list.some((i) => i.id === activeId.value)) activeId.value = null
})

const activeItem = computed<LibraryItem | null>(
  () => items.value.find((i) => i.id === activeId.value) ?? null,
)
const canPrev = computed(() => hasPrev(activeId.value))
const canNext = computed(() => hasNext(activeId.value))

async function onPrev() {
  activeId.value = await gotoPrev(activeId.value)
}
async function onNext() {
  activeId.value = await gotoNext(activeId.value)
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
          <span data-test="library-count" class="font-mono text-sm text-muted tabular-nums">{{ total }}</span>
        </h1>
      </header>

      <p v-if="error" data-test="library-error" role="alert" class="text-sm text-error">{{ error }}</p>
      <p v-else-if="!loaded" class="text-sm text-muted">{{ t('common.loading') }}</p>
      <V2LibraryTable
        v-else
        v-model:query="query"
        v-model:active-id="activeId"
        :items="items"
        :total="total"
      />
    </div>

    <V2TagInspector
      :item="activeItem"
      :has-prev="canPrev"
      :has-next="canNext"
      @prev="onPrev"
      @next="onNext"
    />
  </div>
</template>
