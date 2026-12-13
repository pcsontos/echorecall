<script setup lang="ts">
import type { Format, Model } from '#core/client'

// v2 Generate screen (#115; this is the #120 tracer bullet): the Composer on the left
// and the Queue panel on the right, wired to a page-owned useQueue. Tags, selection,
// running the Queue and Recently generated follow in #121–#125.
definePageMeta({ layout: 'v2' })
const { t } = useI18n()

const { catalog, loadCatalog } = useSpeechCatalog()
const { items, voiceId, model, format, queueCost, addItem, removeItem, reorder } = useQueue({
  gatewayRates: () => catalog.value.rates,
})
const settings = useComposerSettings({ voiceId, model, format, catalog })

onMounted(async () => {
  try {
    await loadCatalog()
  } catch {
    // useSpeechCatalog already falls back to the built-in catalog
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
    </div>

    <V2QueuePanel :items="items" :cost="queueCost" @remove="removeItem" @reorder="reorder" />
  </div>
</template>
