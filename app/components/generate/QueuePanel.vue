<script setup lang="ts">
import { moveArrayElement, useSortable } from '@vueuse/integrations/useSortable'
import type { QueueItem } from '../../composables/queueItem'
import type { QueueCost, TargetCost } from '../../composables/useQueue'
import type { FileError } from '../../composables/useQueueFile'
import { effectiveSpeed } from '#core/client'
import { formatTempo } from '../../utils/formatTempo'
import { formatUsdEstimate } from '../../utils/formatUsdEstimate'

// Queue panel (#120, Paper "Generálás" › Queue panel): header with the item count,
// numbered Queue items with their voice · format · Tempo (unless 1×) · cost line, a Status dot and ✕
// remove, and an empty state. Headphones before the cost mark an item that carries the audio of its
// Preview (pcsontos/issue-tracker#262). Items reorder by dragging the number or the dotted handle,
// with the ↑ / ↓ arrows, or with Alt+↑ / Alt+↓ on the number or an arrow
// (pcsontos/issue-tracker#271). #122 adds a
// selection checkbox per item and the Selection bar (shown only while ≥1 item is
// selected). The panel holds no queue state: the selection is the page's useQueue
// `checkedIds`, and the panel only emits intents. The footer shows the estimated cost of
// the generate target (`targetCost`: the selected items if any, otherwise the Queue).
const props = defineProps<{
  items: QueueItem[]
  cost: QueueCost
  targetCost: TargetCost
  selectedIds: Set<string>
  /** The Queue item loaded into the Composer (#234), outlined and marked with a pencil. */
  editedId?: string
  /** A queue file or batch file that could not be read (#125); `source` keeps the data-test. */
  fileError?: FileError | null
  /** A picked batch file is being read: Import shows it and takes no other file. */
  importing?: boolean
  /** The name to show for a voice id (#232); the id when not given. */
  voiceLabel?: (id: string) => string
  /** Whether the Gateway answered without this model (#241): the item keeps it, marked. */
  modelWithdrawn?: (model: string) => boolean
  /** Why generating cannot start (#238: no Gateway address); disables Generate, where it is shown, Retry and Import (#242). */
  blockedReason?: string
}>()
const emit = defineEmits<{
  remove: [clientId: string]
  reorder: [orderedClientIds: string[]]
  toggle: [clientId: string]
  'toggle-all': []
  'apply-voice-bar': []
  'delete-selected': []
  clear: []
  'save-queue': []
  'load-queue': []
  'download-batch-example': []
  'import-batch': []
  'dismiss-file-error': []
  generate: []
  retry: [clientId: string]
  edit: [clientId: string]
}>()
// "Number from" (#123): the first track number of the run, owned by the page.
const startTrack = defineModel<number>('startTrack', { default: 1 })
const { t } = useI18n()

// What Generate processes: the selected items if any, otherwise the whole Queue.
const generateCount = computed(() =>
  props.targetCost.selectedCount > 0 ? props.targetCost.selectedCount : props.items.length,
)

// Count only selections still present in the Queue (useQueue drops removed ids, but the
// label must never go stale).
const selectedCount = computed(() =>
  props.items.reduce((n, i) => n + (props.selectedIds.has(i.clientId) ? 1 : 0), 0),
)
// Tri-state "select all": checked when every item is, indeterminate for a partial selection.
const allState = computed<boolean | 'indeterminate'>(() =>
  selectedCount.value === props.items.length ? true : 'indeterminate',
)

// Sortable reorders this mirror (same row objects as props.items); re-mirrored when
// the page changes the id order, or loads a queue file: its items can have the ids of those replaced.
const rows = ref<QueueItem[]>([...props.items])
watch(
  [() => props.items, () => props.items.map((i) => i.clientId).join(',')],
  () => { rows.value = [...props.items] },
)

const list = ref<HTMLElement | null>(null)
// The Composer's arrows can load an item that is out of view (pcsontos/issue-tracker#272).
watch(
  () => props.editedId,
  () => list.value?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' }),
  { flush: 'post' },
)
useSortable(list, rows, {
  animation: 150,
  handle: '.queue-drag-handle',
  watchElement: true,
  // Sortable draws the lifted item itself: the browser's own drag image is faded and cannot be
  // styled. On the body, since the list clips it and, as a size container, would shift it.
  forceFallback: true,
  fallbackOnBody: true,
  ghostClass: 'queue-slot',
  dragClass: 'queue-lifted',
  onUpdate: (e) => {
    const { oldIndex, newIndex } = e
    if (oldIndex === undefined || newIndex === undefined) return
    moveArrayElement(rows, oldIndex, newIndex, e)
    nextTick(() => emit('reorder', rows.value.map((r) => r.clientId)))
  },
})

// The Status dot has two visible states (Paper "Queue item — állapotpötty"): a successful
// item leaves the Queue and the page is inert during a run, so anything not failed reads
// as queued.
const dotState = (item: QueueItem): 'queued' | 'failed' => (item.status === 'failed' ? 'failed' : 'queued')

const positionLabel = (index: number) => String(index + 1).padStart(2, '0')

function costLabel(clientId: string): string {
  const estimate = props.cost.perItem.get(clientId)
  if (!estimate) return ''
  return estimate === 'unavailable' ? t('generateNext.cost.unavailable') : formatUsdEstimate(estimate.amountUsd)
}

const BATCH_GUIDE_URL = 'https://github.com/pcsontos/echorecall/blob/master/docs/batch-import.md'

// "⋯" menu (Paper "Generálás — Desktop · Sor menü nyitva"): queue files, the batch
// helpers (#125), then the destructive Clear queue (#122).
const moreItems = computed(() => [
  [{
    label: t('generateNext.actionBar.saveQueue'),
    icon: 'i-lucide-save',
    slot: 'save' as const,
    disabled: props.items.length === 0,
    onSelect: () => emit('save-queue'),
  }, {
    label: t('generateNext.actionBar.loadQueue'),
    icon: 'i-lucide-folder-open',
    slot: 'load' as const,
    onSelect: () => emit('load-queue'),
  }],
  [{
    label: t('generateNext.actionBar.downloadBatchExample'),
    icon: 'i-lucide-file-down',
    slot: 'example' as const,
    onSelect: () => emit('download-batch-example'),
  }, {
    label: t('generateNext.actionBar.batchDocumentation'),
    icon: 'i-lucide-book-open',
    slot: 'guide' as const,
    to: BATCH_GUIDE_URL,
    target: '_blank',
  }],
  [{
    label: t('generateNext.queue.clear'),
    icon: 'i-lucide-eraser',
    color: 'error' as const,
    slot: 'clear' as const,
    disabled: props.items.length === 0,
    onSelect: () => emit('clear'),
  }],
])

const moreOpen = useOpenState()

// --- Reorder by one place: the arrows, and Alt+↑ / Alt+↓ ------------------------
const ARROWS = [{ name: 'up', delta: -1 }, { name: 'down', delta: 1 }] as const
const { getKbdKey } = useKbd()
const announcement = ref('')
async function move(index: number, delta: -1 | 1, event: Event) {
  const target = index + delta
  if (target < 0 || target >= props.items.length) return
  const pressed = (event.target as HTMLElement).closest('button')!
  const ids = props.items.map((i) => i.clientId)
  const [moved] = ids.splice(index, 1)
  ids.splice(target, 0, moved!)
  emit('reorder', ids)
  // Emptied first: the same position twice in a row would not be announced again.
  announcement.value = ''
  await nextTick()
  announcement.value = t('shell.generate.queue.moved', { position: target + 1, total: ids.length })
  // Moving the row in the page drops the focus. An arrow that is now disabled cannot take it back, so
  // the number does; on the other arrow, Enter held down would move the item back.
  const focusable = pressed.disabled ? pressed.closest('li')!.querySelector<HTMLElement>('button.queue-drag-handle') : pressed
  focusable?.focus()
}
</script>

<template>
  <aside
    data-test="queue-panel"
    :aria-label="t('shell.generate.queue.title')"
    class="flex w-80 shrink-0 flex-col border-l border-default bg-default xl:w-105"
  >
    <header class="flex items-center gap-2.5 px-6 pt-7 pb-4.5">
      <h2 class="text-xl font-bold tracking-[-0.02em] text-highlighted">{{ t('shell.generate.queue.title') }}</h2>
      <UBadge
        data-test="queue-count-badge"
        color="neutral"
        variant="soft"
        :label="String(items.length)"
        class="rounded-full px-2 font-mono font-semibold text-highlighted"
      />
      <UButton
        data-test="action-import-batch"
        color="neutral"
        variant="outline"
        size="sm"
        icon="i-lucide-download"
        :loading="importing"
        :disabled="!!blockedReason"
        class="ms-auto h-8"
        @click="emit('import-batch')"
      >
        {{ t('shell.generate.queue.import') }}
      </UButton>
      <UDropdownMenu v-model:open="moreOpen" :items="moreItems" :content="{ align: 'end' }" :ui="{ content: 'w-62' }">
        <UButton
          data-test="queue-more"
          color="neutral"
          variant="outline"
          icon="i-lucide-ellipsis"
          :aria-label="t('shell.generate.queue.more')"
          class="size-8 justify-center"
        />
        <template #save-label="{ item }">
          <span data-test="action-save-queue">{{ item.label }}</span>
        </template>
        <template #load-label="{ item }">
          <span data-test="action-load-queue">{{ item.label }}</span>
        </template>
        <template #example-label="{ item }">
          <span data-test="action-download-batch-example">{{ item.label }}</span>
        </template>
        <template #guide-label="{ item }">
          <span data-test="action-batch-documentation">{{ item.label }}</span>
        </template>
        <template #clear-label="{ item }">
          <span data-test="queue-clear">{{ item.label }}</span>
        </template>
        <template #clear-trailing>
          <span class="font-mono text-xs text-muted">{{ t('shell.generate.queue.itemCount', items.length) }}</span>
        </template>
      </UDropdownMenu>
    </header>

    <div v-if="fileError" class="shrink-0 px-3 pb-2">
      <UAlert
        :data-test="fileError.source === 'queue' ? 'queue-import-error' : 'batch-import-error'"
        role="alert"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        :description="fileError.message"
        close
        :ui="{ description: '[overflow-wrap:anywhere]' }"
        @update:open="emit('dismiss-file-error')"
      />
    </div>

    <div v-if="selectedCount > 0" data-test="queue-selection-bar" class="flex shrink-0 px-3 pb-1">
      <!-- On the narrow panel the two actions wrap below the count, staying on one line. -->
      <div class="flex min-h-10 grow flex-wrap items-center gap-x-2 gap-y-1 rounded-[10px] bg-elevated py-1.5 pr-1.5 pl-3">
        <UCheckbox
          data-test="queue-select-all"
          :model-value="allState"
          :aria-label="t('generateNext.queue.selectAll')"
          class="shrink-0"
          @update:model-value="emit('toggle-all')"
        />
        <p class="text-[13px] font-semibold whitespace-nowrap text-highlighted">
          {{ t('generateNext.queue.selectedCount', { count: selectedCount }) }}
          <span class="font-normal text-muted">/ {{ items.length }}</span>
        </p>
        <div class="ms-auto flex shrink-0 items-center gap-1">
          <UButton
            data-test="queue-apply-voice-bar"
            color="neutral"
            variant="outline"
            size="sm"
            class="h-7 px-2 text-[13px] whitespace-nowrap"
            @click="emit('apply-voice-bar')"
          >
            {{ t('generateNext.queue.applyVoiceBar') }}
          </UButton>
          <UButton
            data-test="queue-delete-selected"
            color="error"
            variant="ghost"
            size="sm"
            icon="i-lucide-trash-2"
            class="h-7 px-2 text-[13px] whitespace-nowrap"
            @click="emit('delete-selected')"
          >
            {{ t('generateNext.queue.deleteSelected') }}
          </UButton>
        </div>
      </div>
    </div>

    <p v-if="items.length === 0" data-test="queue-empty" class="px-6 py-4 text-sm text-muted">
      {{ t('generateNext.queue.empty') }}
    </p>
    <!-- A size container: the text box of a long item is limited to a share of the visible list. -->
    <ol v-else ref="list" class="@container-size flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3">
      <li
        v-for="(item, index) in rows"
        :key="item.clientId"
        data-test="queue-row"
        :aria-current="item.clientId === editedId || undefined"
        :class="[
          'relative flex gap-3.5 rounded-[10px] px-3 py-3.5',
          item.status === 'failed' ? 'queue-failed bg-error/10' : item.clientId !== editedId && 'hover:bg-muted',
          item.clientId === editedId && 'ring-2 ring-inset ring-inverted',
        ]"
      >
        <!-- Repeats what the number offers, so it is for the pointer only: a span, since a UButton would
             be one more stop for the keyboard. -->
        <span
          v-if="rows.length > 1"
          data-test="queue-row-grip"
          aria-hidden="true"
          :title="t('generateNext.queue.dragHandle')"
          class="queue-drag-handle absolute top-3.5 left-0 flex h-5 w-3 cursor-grab items-center justify-center text-dimmed"
        >
          <UIcon name="i-lucide-grip-vertical" class="size-4 shrink-0" />
        </span>
        <UCheckbox
          data-test="queue-row-checkbox"
          :model-value="selectedIds.has(item.clientId)"
          :aria-label="t('shell.generate.queue.selectItem', { position: index + 1, total: rows.length })"
          class="shrink-0 pt-0.5"
          @update:model-value="emit('toggle', item.clientId)"
        />
        <div class="flex shrink-0 flex-col gap-1.5">
          <UButton
            data-test="queue-row-handle"
            color="neutral"
            variant="ghost"
            size="xs"
            :class="[
              'queue-drag-handle h-5 w-6 shrink-0 cursor-grab p-0 font-mono text-xs font-medium',
              item.status === 'failed' ? 'text-error' : 'text-muted',
            ]"
            :aria-label="t('shell.generate.queue.handle', { position: index + 1, total: rows.length, alt: getKbdKey('alt') })"
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            :title="t('generateNext.queue.dragHandle')"
            @keydown.alt.up.prevent="move(index, -1, $event)"
            @keydown.alt.down.prevent="move(index, 1, $event)"
          >
            {{ positionLabel(index) }}
          </UButton>
          <UIcon v-if="item.clientId === editedId" data-test="queue-row-editing" name="i-lucide-pencil" class="size-3.5 text-highlighted" />
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <QueueItemText
            :text="item.text"
            :label="`${t('shell.generate.composer.edit.title', { position: index + 1 })}: ${item.text}`"
            @edit="emit('edit', item.clientId)"
          />
          <!-- On a failed item too, so "Apply voice bar" visibly changes it. A click loads the item as
               the text does; the text is the one for the keyboard. -->
          <p data-test="queue-row-meta" class="cursor-pointer font-mono text-xs text-muted" @click="emit('edit', item.clientId)">
            {{ voiceLabel?.(item.voiceId) ?? item.voiceId }} · {{ item.format }} · <template v-if="effectiveSpeed(item.model, item.speed) !== 1"><span class="font-semibold text-primary">{{ formatTempo(item.speed) }}</span> · </template><span class="whitespace-nowrap"><UTooltip v-if="item.audio" :text="t('shell.generate.queue.hasAudio')"><span data-test="queue-row-audio" role="img" :aria-label="t('shell.generate.queue.hasAudio')" class="me-1.5 inline-flex align-[-2px] text-highlighted"><UIcon name="i-lucide-headphones" class="size-[13px]" /></span></UTooltip><span data-test="queue-row-cost" :class="item.audio && 'font-semibold text-highlighted'">{{ costLabel(item.clientId) }}</span></span>
            <template v-if="modelWithdrawn?.(item.model)">
              <br><span data-test="queue-row-model-gone" class="font-semibold text-primary">{{ item.model }} {{ t('generateNext.settings.withdrawn') }}</span>
            </template>
          </p>
          <div v-if="item.status === 'failed'" class="flex min-w-0 flex-col items-start gap-1">
            <!-- Provider errors can be long and carry URLs: break anywhere, show 3 lines, the
                 whole message in the tooltip. -->
            <UTooltip
              :text="item.error"
              :ui="{ content: 'h-auto max-w-80 py-1.5', text: 'whitespace-normal [overflow-wrap:anywhere]' }"
            >
              <span data-test="queue-row-error" class="line-clamp-3 min-w-0 font-mono text-xs [overflow-wrap:anywhere] text-error">{{ item.error }}</span>
            </UTooltip>
            <UButton
              data-test="queue-row-retry"
              :disabled="!!blockedReason"
              color="neutral"
              variant="link"
              size="xs"
              icon="i-lucide-rotate-ccw"
              class="p-0 font-semibold text-highlighted"
              @click="emit('retry', item.clientId)"
            >
              {{ t('shell.generate.queue.retry') }}
            </UButton>
          </div>
        </div>
        <!-- Remove keeps a column of its own: items move under the pointer while an arrow is clicked
             repeatedly, and Remove deletes at once. -->
        <div class="flex w-13.5 shrink-0 items-start justify-between">
          <div
            class="flex w-6 flex-col"
            @keydown.alt.up.prevent="move(index, -1, $event)"
            @keydown.alt.down.prevent="move(index, 1, $event)"
          >
            <!-- No Nuxt UI component fits a standalone status dot (UChip marks another element). -->
            <UTooltip :text="t(`shell.generate.queue.status.${dotState(item)}`)">
              <span class="flex h-5 items-center justify-center">
                <span
                  data-test="queue-row-status"
                  role="img"
                  :aria-label="t(`shell.generate.queue.status.${dotState(item)}`)"
                  :class="[
                    'size-2 rounded-full border-[1.5px]',
                    dotState(item) === 'failed' ? 'border-error bg-error' : 'border-(--ui-color-neutral-400)',
                  ]"
                />
              </span>
            </UTooltip>
            <template v-if="rows.length > 1">
              <!-- The focus follows the moved item; after a click that alone must not open the tooltip. -->
              <UTooltip
                v-for="arrow in ARROWS"
                :key="arrow.name"
                :text="t(`shell.generate.queue.${arrow.name}`)"
                :kbds="['alt', `arrow${arrow.name}`]"
                :content="{ side: 'left' }"
                ignore-non-keyboard-focus
              >
                <UButton
                  :data-test="`queue-row-${arrow.name}`"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :icon="`i-lucide-arrow-${arrow.name}`"
                  :aria-label="t(`shell.generate.queue.${arrow.name}`)"
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                  :disabled="arrow.delta < 0 ? index === 0 : index === rows.length - 1"
                  class="size-6 justify-center p-0 text-muted enabled:hover:bg-default enabled:hover:text-highlighted enabled:hover:ring enabled:hover:ring-default disabled:opacity-40"
                  :ui="{ leadingIcon: 'size-3.5' }"
                  @click="move(index, arrow.delta, $event)"
                />
              </UTooltip>
            </template>
          </div>
          <UButton
            data-test="remove-item"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-x"
            :aria-label="t('generateNext.queue.remove')"
            class="h-5 w-6 justify-center p-0 text-muted"
            @click="emit('remove', item.clientId)"
          />
        </div>
      </li>
    </ol>
    <footer class="mt-auto flex shrink-0 flex-col gap-4 border-t border-default px-6 pt-5 pb-6">
      <div class="flex items-end justify-between gap-3">
        <div class="flex min-w-0 flex-col gap-1">
          <p data-test="queue-cost-label" class="text-sm text-muted">
            {{ t('shell.generate.queue.cost.label') }} <span v-if="targetCost.selectedCount > 0" class="font-medium text-highlighted">{{ t('shell.generate.queue.cost.selected', { count: targetCost.selectedCount }) }}</span>
          </p>
          <p class="flex items-baseline gap-2">
            <span data-test="queue-total-cost" class="font-mono text-[22px] leading-7 font-semibold tracking-[-0.02em] text-highlighted">
              {{ formatUsdEstimate(targetCost.totalUsd) }}
            </span>
            <span v-if="targetCost.unavailableCount > 0" data-test="queue-unavailable-note" class="text-xs text-muted">
              {{ t('generateNext.cost.unavailableNote', { count: targetCost.unavailableCount }) }}
            </span>
          </p>
        </div>
        <UFormField
          :label="t('shell.generate.queue.numberFrom')"
          class="shrink-0"
          :ui="{ root: 'flex flex-col items-end gap-1', label: 'text-sm font-normal text-muted' }"
        >
          <UInputNumber
            v-model="startTrack"
            data-test="start-track-input"
            :min="1"
            size="sm"
            class="w-24"
            :ui="{ base: 'font-mono' }"
          />
        </UFormField>
      </div>
      <UButton
        data-test="action-generate"
        size="xl"
        icon="i-lucide-audio-lines"
        block
        :disabled="items.length === 0 || !!blockedReason"
        class="h-13 rounded-[10px] text-[15px] font-bold shadow-[0_6px_16px_rgb(242_85_44/0.28)]"
        @click="emit('generate')"
      >
        {{ t('shell.generate.queue.generate', generateCount) }}
      </UButton>
      <p v-if="blockedReason" data-test="generate-blocked" class="text-center text-[13px] text-muted">{{ blockedReason }}</p>
    </footer>
    <p data-test="queue-announcement" role="status" aria-live="polite" class="sr-only">{{ announcement }}</p>
  </aside>
</template>

<style scoped>
/* While an item is dragged: its future place in the list, and the item under the pointer. */
.queue-slot {
  background: var(--ui-bg-muted);
  box-shadow: none;
  outline: 1.5px dashed var(--ui-primary);
  outline-offset: -1.5px;
}
.queue-slot > * {
  opacity: 0;
}
.queue-lifted {
  --lifted-shadow: rgb(14 27 44 / 0.2);
  background: var(--ui-bg);
  box-shadow: 0 0 0 2px var(--ui-bg-inverted), 0 14px 28px var(--lifted-shadow);
  opacity: 1 !important; /* Sortable writes 0.8 into `style`. */
}
.dark .queue-lifted {
  --lifted-shadow: rgb(0 0 0 / 0.5);
}
/* The tint of a failed item, opaque: the items below must not show through. */
.queue-lifted.queue-failed {
  background: color-mix(in srgb, var(--ui-error) 10%, var(--ui-bg));
}
</style>
