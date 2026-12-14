<script setup lang="ts">
import type { Format, Metadata, Model } from '#core/client'
import type { QueueItem } from '../../composables/useQueue'
import { defaultMetadataFields } from '../../composables/useViewPreferences'

// v2 Generate screen (#115; this is the #120 tracer bullet): the Composer on the left
// and the Queue panel on the right, wired to a page-owned useQueue. Tags, selection,
// running the Queue and Recently generated follow in #122–#125. The Tags section (#121)
// sits below the Composer: it starts from the Defaults, and only its visible fields
// (Visible fields dialog, persisted per device) reach new Queue items. #123 runs the
// generate target (selected items, else the Queue) behind the generation dialog, with the
// page inert meanwhile; a failed item stays queued with an inline Retry.
definePageMeta({ layout: 'v2' })
const { t } = useI18n()

const { catalog, loadCatalog } = useSpeechCatalog()
const { metadataFields, setMetadataFields } = useViewPreferences()
const {
  items, voiceId, model, format, speed, metadata, queueCost, targetCost, checkedIds, generateTarget,
  addItem, removeItem, reorder, setDefaults, toggleChecked, toggleAll, removeMany, clear,
  applyMetadataToPending, stampDerivedMetadata,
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
const {
  recordings: recentRecordings, loaded: recentLoaded, failed: recentFailed, load: loadRecent,
} = useRecentRecordings()

// --- Running a Generate (#123) -----------------------------------------------------
const { generating, progress, generateAll, requestCancel, reset } = useGeneration()
// "Number from": the first track number of the run (session-only, as on the old page).
const startTrack = ref(1)
// The generation dialog shows the run's items and stays open on the summary until the
// user dismisses it.
const dialogOpen = ref(false)
const runItems = ref<QueueItem[]>([])

/** Generate the given Queue items: each success leaves the Queue, failures stay. */
async function run(target: QueueItem[]) {
  if (target.length === 0 || generating.value) return
  // Stamp the Tags onto un-edited items, then derive Title + Track (as the old page does).
  // A failed item keeps the Track of its first attempt: earlier items may have left the
  // Queue since, and renumbering it by its new position would repeat a used number.
  const failedTracks = new Map(
    target.filter((i) => i.status === 'failed').map((i) => [i, i.metadata.track]),
  )
  applyMetadataToPending(target)
  stampDerivedMetadata(target, startTrack.value)
  for (const [item, track] of failedTracks) item.metadata = { ...item.metadata, track }
  reset()
  runItems.value = [...target]
  dialogOpen.value = true
  await generateAll(target, speed.value, removeItem)
  // #124: the run's new Recordings join "Recently generated" (a stopped run included).
  if (progress.value.succeeded.length > 0) await loadRecent()
}

/** Generate the Queue items with these ids, in Queue order (row Retry, done dialog Retry). */
function runByIds(ids: string[]) {
  const wanted = new Set(ids)
  return run(items.value.filter((i) => wanted.has(i.clientId)))
}
function onDialogDone() {
  dialogOpen.value = false
  reset()
}

onMounted(async () => {
  hydrated.value = true
  void loadRecent()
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
  <div data-test="v2-generate" class="flex min-h-0 flex-1" :inert="generating">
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

      <V2RecentSection :recordings="recentRecordings" :loaded="recentLoaded" :failed="recentFailed" />
    </div>

    <V2VisibleFieldsDialog v-model:open="fieldsOpen" :fields="metadataFields" @apply="setMetadataFields" />

    <!-- Teleports to <body>, so the page's inert never reaches it. -->
    <V2GenerationDialog
      :open="dialogOpen"
      :progress="progress"
      :items="runItems"
      @confirm-cancel="requestCancel"
      @retry-failed="runByIds(progress.failed.map((f) => f.clientId))"
      @done="onDialogDone"
    />

    <V2QueuePanel
      v-model:start-track="startTrack"
      :items="items"
      :cost="queueCost"
      :target-cost="targetCost"
      :selected-ids="checkedIds"
      @generate="run(generateTarget)"
      @retry="(id: string) => runByIds([id])"
      @remove="removeItem"
      @reorder="reorder"
      @toggle="toggleChecked"
      @toggle-all="toggleAll(items)"
      @delete-selected="removeMany([...checkedIds])"
      @clear="clear"
    />
  </div>
</template>
