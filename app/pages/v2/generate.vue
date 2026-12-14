<script setup lang="ts">
import type { Format, Metadata, Model } from '#core/client'
import { defaultMetadataFields } from '../../composables/useViewPreferences'

// v2 Generate screen (#115; this is the #120 tracer bullet): the Composer on the left
// and the Queue panel on the right, wired to a page-owned useQueue. Tags, selection,
// running the Queue and Recently generated follow in #122–#125. The Tags section (#121)
// sits below the Composer: it starts from the Defaults, and only its visible fields
// (Visible fields dialog, persisted per device) reach new Queue items.
definePageMeta({ layout: 'v2' })
const { t } = useI18n()

const { catalog, loadCatalog } = useSpeechCatalog()
const { metadataFields, setMetadataFields } = useViewPreferences()
const {
  items, voiceId, model, format, metadata, queueCost, targetCost, checkedIds,
  addItem, removeItem, reorder, setDefaults, toggleChecked, toggleAll, removeMany, clear,
} = useQueue({
  visibleMetadataFields: () => metadataFields.value.filter((f) => f.visible).map((f) => f.id),
  gatewayRates: () => catalog.value.rates,
})
const fieldsOpen = ref(false)
// The field choice lives in localStorage, which the server cannot read: until the page is
// mounted, render the default field set the server rendered, or hydration keeps the
// server's fields and order.
const hydrated = ref(false)
const tagFields = computed(() =>
  hydrated.value ? metadataFields.value : defaultMetadataFields(),
)
const settings = useComposerSettings({ voiceId, model, format, catalog })

onMounted(async () => {
  hydrated.value = true
  try {
    await loadCatalog()
  } catch {
    // useSpeechCatalog already falls back to the built-in catalog
  }
  try {
    const { defaultTags } = await $fetch<{ defaultTags: Metadata }>('/api/settings/defaults')
    if (defaultTags && Object.keys(defaultTags).length > 0) setDefaults(defaultTags)
  } catch {
    // Defaults are optional: the Tags then start empty
  }
  await settings.resolve()
})
</script>

<template>
  <div data-test="v2-generate" class="flex min-h-0 flex-1">
    <div class="flex min-w-0 flex-1 flex-col gap-7 overflow-y-auto px-10 pt-9 pb-8">
      <header class="flex flex-col gap-1.5">
        <p class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">{{ t('common.tabs.generate') }}</p>
        <h1 class="text-[28px] leading-[34px] font-bold tracking-[-0.025em] text-highlighted">
          {{ t('shell.generate.title') }}
        </h1>
      </header>

      <V2Composer
        :voice-id="voiceId"
        :model="model"
        :format="format"
        :voices="catalog.voices"
        :models="catalog.models"
        :rates="catalog.rates"
        @update:voice-id="(v: string) => settings.set('voiceId', v)"
        @update:model="(v: Model) => settings.set('model', v)"
        @update:format="(v: Format) => settings.set('format', v)"
        @add="addItem"
      />

      <V2TagsSection v-model="metadata" :fields="tagFields" @configure="fieldsOpen = true" />
    </div>

    <V2VisibleFieldsDialog v-model:open="fieldsOpen" :fields="metadataFields" @apply="setMetadataFields" />

    <V2QueuePanel
      :items="items"
      :cost="queueCost"
      :target-cost="targetCost"
      :selected-ids="checkedIds"
      @remove="removeItem"
      @reorder="reorder"
      @toggle="toggleChecked"
      @toggle-all="toggleAll(items)"
      @delete-selected="removeMany([...checkedIds])"
      @clear="clear"
    />
  </div>
</template>
