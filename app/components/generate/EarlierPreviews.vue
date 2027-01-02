<script setup lang="ts">
import { effectiveSpeed } from '#core/client'
import { fetchAllPreviews, fetchItemPreviews, type EarlierPreview } from '../../composables/storedPreviews'
import type { usePreview } from '../../composables/usePreview'
import { formatTempo } from '../../utils/formatTempo'
import { localTime } from '../../utils/localTime'

// The earlier Previews (pcsontos/issue-tracker#268, Paper "Korábbi előhallgatások"): a button beside
// the Preview button with the number of the item's own ones, and a popover that lists those or all
// stored ones, plays them, restores them (pcsontos/issue-tracker#281), and asks for a new take of what
// the Composer shows.
const props = defineProps<{
  /** The Queue item shown, or the id the text not yet in the Queue will have there. */
  itemId: string
  /** The Preview it carries, if any. */
  carriedId?: string
  editing: boolean
  /** The Preview the Composer would play now. */
  currentId?: string
  /** Grows with each Preview made: there is a new one to list. */
  made: number
  making: boolean
  /** No new take can be made: no usable Gateway, or no text that can be generated. */
  blocked: boolean
  cost: string
  voiceLabel: (id: string) => string
  player: ReturnType<typeof usePreview>['listed']
  /** Put a Preview back into the Composer. Tells how it ended; nothing if it was not done. */
  restore: (preview: EarlierPreview) => Promise<'restored' | 'gone' | undefined>
  /** The question before a restore is open, above the list. */
  asking: boolean
}>()
const { t } = useI18n()
const { error: playerError, sameTake, soundingId } = props.player

const open = useOpenState()
/** By default the own ones: made for the item, or carried by it. */
const view = ref<'own' | 'all'>('own')
const own = ref<EarlierPreview[]>([])
const all = ref<EarlierPreview[]>([])
/** Whether "all" goes on after what is loaded. */
const more = ref(false)
const total = ref(0)
/** The views that have had their answer: before it, an empty one says nothing. */
const loaded = reactive({ own: false, all: false })
const failed = reactive({ own: false, all: false })
const shown = computed(() => view.value === 'own' ? own.value : all.value)
const error = computed(() => playerError.value || (failed[view.value] ? t('shell.generate.composer.earlier.loadFailed') : ''))

// Only the last question of each kind counts: an answer to an earlier one can come after it.
const asked = { own: 0, all: 0, newest: 0, next: 0 }
async function ask(kind: keyof typeof asked, fetchList: typeof fetchAllPreviews, take: (previews: EarlierPreview[], hasMore: boolean) => void) {
  const which = kind === 'own' ? 'own' : 'all'
  const question = ++asked[kind]
  try {
    const answer = await fetchList()
    if (question !== asked[kind]) return
    take(answer.previews, answer.more)
    total.value = answer.total
    loaded[which] = true
    failed[which] = false
  } catch {
    if (question === asked[kind]) failed[which] = true
  }
}
/** The Previews an item carried until a new take replaced them: made for another item, only this knows them. */
const replaced = new Map<string, string[]>()
const loadOwn = () => ask(
  'own',
  () => fetchItemPreviews(props.itemId, [...replaced.get(props.itemId) ?? [], props.carriedId ?? []].flat()),
  (previews) => { own.value = previews },
)
function loadAll() {
  // What was asked to extend the list before does not belong to this one.
  asked.newest++
  asked.next++
  return ask('all', fetchAllPreviews, (previews, hasMore) => {
    all.value = previews
    more.value = hasMore
  })
}
/** Put what was made since on top, and keep the pages loaded below it. */
const addNewest = () => ask('newest', fetchAllPreviews, (previews) => {
  // Not every unknown one is new: after a deletion the first page reaches further down.
  const top = all.value[0]
  const isNewer = (p: EarlierPreview) => !top || p.createdAt > top.createdAt || (p.createdAt === top.createdAt && p.id > top.id)
  all.value = [...previews.filter(isNewer), ...all.value]
})
async function loadMore() {
  const last = all.value.at(-1)
  let first = -1
  await ask('next', () => fetchAllPreviews(last), (previews, hasMore) => {
    first = all.value.length
    all.value = [...all.value, ...previews]
    more.value = hasMore
  })
  // The button can be gone: go on with the first one that came.
  await nextTick()
  list.value?.querySelectorAll<HTMLElement>('[data-test="earlier-play"]')[first]?.focus()
}

onMounted(loadOwn)
// Settings can have deleted some while another page was shown; the first showing is loaded above.
onActivated(() => { if (loaded.own) void loadOwn() })
watch(() => props.itemId, () => {
  own.value = []
  loaded.own = failed.own = false
}, { flush: 'sync' })
watch([() => props.itemId, () => props.carriedId, () => props.made], ([itemId, carriedId], [itemBefore, before]) => {
  // One made for the item itself is listed anyway.
  if (itemId === itemBefore && carriedId && before && carriedId !== before
    && own.value.find(({ id }) => id === before)?.itemId !== itemId) {
    replaced.set(itemId, [...replaced.get(itemId) ?? [], before])
  }
  void loadOwn()
})
watch(() => props.made, () => { if (view.value === 'all') void (loaded.all ? addNewest() : loadAll()) })
watch(open, (isOpen) => {
  if (!isOpen) return props.player.close()
  view.value = 'own'
  void loadOwn()
})
watch(view, (now) => {
  if (now === 'own') {
    if (failed.own) void loadOwn()
    return
  }
  all.value = []
  more.value = loaded.all = failed.all = false
  void loadAll()
})

const list = useTemplateRef<HTMLElement>('list')
/** For when the button in focus goes away: the keyboard stays in the list. */
const focusList = () => nextTick(() => list.value?.focus())
function showAll() {
  view.value = 'all'
  void focusList()
}
async function toggle(id: string) {
  if (await props.player.toggle(id)) await dropRow(id)
}
async function onRestore(preview: EarlierPreview) {
  const outcome = await props.restore(preview)
  if (outcome === 'restored') open.value = false
  else if (outcome === 'gone') await dropRow(preview.id)
}
/** Take out a Preview that turned out to be gone. */
async function dropRow(id: string) {
  own.value = own.value.filter((p) => p.id !== id)
  all.value = all.value.filter((p) => p.id !== id)
  total.value--
  await nextTick()
  // Found out late, the focus can be elsewhere by now.
  if (document.activeElement === document.body) void focusList()
}

/**
 * The Composer's Preview button stops the list's sound: if its press closed the list first, it would
 * start it again. The question before a restore leaves the list open, for when it is refused.
 */
function onInteractOutside(event: CustomEvent<{ originalEvent: Event }>) {
  if (props.asking || (event.detail.originalEvent.target as Element).closest?.('[data-keeps-list-open]')) event.preventDefault()
}

const nameOf = (preview: EarlierPreview) => `${preview.text}, ${details(preview)}`

const canTake = computed(() => !props.blocked && !props.making)
const ownLabel = computed(() => t(`shell.generate.composer.earlier.${props.editing ? 'item' : 'text'}`))
const label = computed(() => own.value.length > 0
  ? t('shell.generate.composer.earlier.openCount', { count: own.value.length })
  : t('shell.generate.composer.earlier.title'))
const emptyTitle = computed(() => t(`shell.generate.composer.earlier.${view.value === 'all' ? 'emptyAll' : props.editing ? 'emptyItem' : 'emptyText'}`))

function details({ createdAt, voiceId, model, speed }: EarlierPreview): string {
  const { date, time, day } = localTime(createdAt)
  return [
    day ? t(`shell.generate.composer.earlier.${day}`, { time }) : `${date} ${time}`,
    props.voiceLabel(voiceId), model, formatTempo(effectiveSpeed(model, speed)),
  ].filter(Boolean).join(' · ')
}
</script>

<template>
  <UPopover
    v-model:open="open"
    :content="{ align: 'end', onInteractOutside }"
    :ui="{ content: 'flex max-h-(--reka-popover-content-available-height) w-120 max-w-[calc(100vw-1rem)] flex-col rounded-[10px]' }"
  >
    <UTooltip :text="t('shell.generate.composer.earlier.title')">
      <UButton
        data-test="earlier-previews"
        color="neutral"
        variant="outline"
        icon="i-lucide-history"
        :aria-label="label"
        :class="['h-9 min-w-9 justify-center gap-1.5 rounded-full font-mono text-xs font-semibold', open && 'bg-muted ring-inverted', own.length > 0 && 'px-3']"
        :ui="{ leadingIcon: 'size-3.5 text-highlighted' }"
      >
        <template v-if="own.length > 0">{{ own.length }}</template>
      </UButton>
    </UTooltip>
    <template #content>
      <div data-test="earlier-popover" class="flex min-h-0 flex-col">
        <div class="flex shrink-0 items-center justify-between gap-3 border-b border-default py-3 ps-4 pe-3">
          <h2 class="text-sm leading-4.5 font-semibold text-highlighted">{{ t('shell.generate.composer.earlier.title') }}</h2>
          <SegmentedControl
            :model-value="view"
            compact
            :label="t('shell.generate.composer.earlier.view')"
            :options="[
              { value: 'own', label: ownLabel, dataTest: 'earlier-view-own' },
              { value: 'all', label: t('shell.generate.composer.earlier.all'), dataTest: 'earlier-view-all' },
            ]"
            @update:model-value="(v) => (view = v as 'own' | 'all')"
          />
        </div>
        <div ref="list" tabindex="-1" class="max-h-76 min-h-0 overflow-y-auto py-1 outline-none">
          <ul v-if="shown.length > 0">
            <li
              v-for="preview in shown"
              :key="preview.id"
              data-test="earlier-row"
              :aria-current="preview.id === currentId || undefined"
              class="flex items-center gap-3 px-4 py-2.25 aria-[current]:bg-muted"
            >
              <UButton
                data-test="earlier-play"
                color="neutral"
                :aria-label="t(`shell.generate.composer.earlier.${soundingId === preview.id ? 'stop' : 'play'}`, { name: nameOf(preview) })"
                class="size-8 shrink-0 justify-center rounded-full"
                @click="toggle(preview.id)"
              >
                <!-- As an SVG, to be filled: see the Composer's Preview button. -->
                <UIcon :name="soundingId === preview.id ? 'i-lucide-square' : 'i-lucide-play'" mode="svg" class="size-3 [&_*]:fill-current" />
              </UButton>
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <p data-test="earlier-text" class="truncate text-[13px] leading-4.5 text-highlighted">{{ preview.text }}</p>
                <p data-test="earlier-details" class="truncate font-mono text-xs text-muted">{{ details(preview) }}</p>
              </div>
              <div class="flex min-w-23 shrink-0 justify-end">
                <span v-if="preview.id === currentId" class="text-[13px] leading-4 text-muted">{{ t('shell.generate.composer.earlier.current') }}</span>
                <UButton
                  v-else
                  data-test="earlier-restore"
                  color="neutral"
                  variant="ghost"
                  :label="t('shell.generate.composer.earlier.restore')"
                  :aria-label="t('shell.generate.composer.earlier.restoreNamed', { name: nameOf(preview) })"
                  class="-mx-2 h-8 px-2 text-[13px] font-semibold"
                  @click="onRestore(preview)"
                />
              </div>
            </li>
          </ul>
          <div v-else-if="loaded[view] && !failed[view]" data-test="earlier-empty" class="flex flex-col items-start gap-1 px-4 py-6">
            <p class="text-sm leading-4.5 font-semibold text-highlighted">{{ emptyTitle }}</p>
            <p class="text-[13px] leading-4.5 text-muted">{{ t('shell.generate.composer.earlier.emptyHint') }}</p>
            <UButton
              v-if="view === 'own' && total > 0"
              data-test="earlier-show-all"
              color="neutral"
              variant="outline"
              :label="t('shell.generate.composer.earlier.showAll', total)"
              class="mt-3 h-8 px-3 text-[13px] font-semibold"
              @click="showAll"
            />
          </div>
          <UButton
            v-if="view === 'all' && more"
            data-test="earlier-more"
            color="neutral"
            variant="ghost"
            block
            :label="t('shell.generate.composer.earlier.more')"
            class="h-11 rounded-none text-[13px] font-semibold"
            @click="loadMore"
          />
        </div>
        <!-- The live regions are always there, so that what they get is announced. -->
        <div :class="['flex shrink-0 flex-col', (error || sameTake || shown.length > 0) && 'gap-3 border-t border-default px-4 py-3']">
          <div>
            <div role="alert">
              <p v-if="error" data-test="earlier-error" class="flex items-start gap-2 text-[13px] leading-4.5 text-highlighted">
                <UIcon name="i-lucide-circle-alert" class="mt-0.5 size-3.5 shrink-0 text-error" />
                <span class="min-w-0 wrap-anywhere">{{ error }}</span>
              </p>
            </div>
            <div role="status">
              <p v-if="sameTake" data-test="earlier-same-take" :class="['flex items-start gap-2 text-[13px] leading-4.5 text-highlighted', error && 'mt-2']">
                <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0 text-muted" />
                <span class="min-w-0 wrap-anywhere">{{ t('shell.generate.composer.earlier.sameTake') }}</span>
              </p>
            </div>
          </div>
          <div v-if="shown.length > 0" :class="['flex items-center justify-between gap-3', !error && !sameTake && '-mt-3']">
            <!-- aria-disabled, not disabled: that would drop the keyboard focus while a take is made. -->
            <UButton
              data-test="earlier-new-take"
              color="neutral"
              variant="outline"
              :aria-disabled="!canTake || undefined"
              class="h-8 gap-2 px-3 text-[13px] font-semibold aria-disabled:cursor-default aria-disabled:opacity-50"
              @click="canTake && player.newTake()"
            >
              <UIcon :name="making ? 'i-lucide-loader-circle' : 'i-lucide-audio-lines'" :class="['size-4 text-primary', making && 'animate-spin']" />
              {{ t('shell.generate.composer.earlier.newTake') }}
            </UButton>
            <span class="text-right text-[13px] leading-4 text-muted">{{ t('shell.generate.composer.earlier.sameText') }} · {{ cost }}</span>
          </div>
        </div>
      </div>
    </template>
  </UPopover>
</template>
