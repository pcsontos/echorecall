<script setup lang="ts">
import { moveArrayElement, useSortable } from '@vueuse/integrations/useSortable'
import type { QueueCost, QueueItem } from '../../composables/useQueue'
import { formatUsdEstimate } from '../../utils/formatUsdEstimate'

// v2 Queue panel (#120, Paper "Generálás" › Queue panel): header with the item count,
// numbered Queue items with their voice · format · cost line, a Status dot and ✕
// remove, and an empty state. Items reorder by drag and drop on the number (the
// handle) or, from the keyboard, Alt+↑ / Alt+↓ on that same handle. The panel holds no
// queue state: it emits `remove` and the new `reorder` order for the page's useQueue.
const props = defineProps<{ items: QueueItem[]; cost: QueueCost }>()
const emit = defineEmits<{ remove: [clientId: string]; reorder: [orderedClientIds: string[]] }>()
const { t } = useI18n()

// Sortable reorders this mirror (same row objects as props.items); re-mirrored when
// the page changes the id order.
const rows = ref<QueueItem[]>([...props.items])
watch(
  () => props.items.map((i) => i.clientId).join(','),
  () => { rows.value = [...props.items] },
)

const list = ref<HTMLElement | null>(null)
useSortable(list, rows, {
  animation: 150,
  handle: '.queue-drag-handle',
  watchElement: true,
  onUpdate: (e) => {
    const { oldIndex, newIndex } = e
    if (oldIndex === undefined || newIndex === undefined) return
    moveArrayElement(rows, oldIndex, newIndex, e)
    nextTick(() => emit('reorder', rows.value.map((r) => r.clientId)))
  },
})

const positionLabel = (index: number) => String(index + 1).padStart(2, '0')

function costLabel(clientId: string): string {
  const estimate = props.cost.perItem.get(clientId)
  if (!estimate) return ''
  return estimate === 'unavailable' ? t('generateNext.cost.unavailable') : formatUsdEstimate(estimate.amountUsd)
}

// --- Keyboard reorder: Alt+↑ / Alt+↓ on the handle ------------------------------
const announcement = ref('')
async function move(index: number, delta: -1 | 1) {
  const target = index + delta
  if (target < 0 || target >= props.items.length) return
  const ids = props.items.map((i) => i.clientId)
  const [moved] = ids.splice(index, 1)
  ids.splice(target, 0, moved!)
  emit('reorder', ids)
  announcement.value = t('shell.generate.queue.moved', { position: target + 1, total: ids.length })
  await nextTick()
  list.value?.querySelectorAll<HTMLElement>('.queue-drag-handle')[target]?.focus()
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
    </header>

    <p v-if="items.length === 0" data-test="queue-empty" class="px-6 py-4 text-sm text-muted">
      {{ t('generateNext.queue.empty') }}
    </p>
    <ol v-else ref="list" class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3">
      <li
        v-for="(item, index) in rows"
        :key="item.clientId"
        data-test="queue-row"
        class="flex gap-3.5 rounded-[10px] px-3 py-3.5 hover:bg-muted/60"
      >
        <UButton
          data-test="queue-row-handle"
          color="neutral"
          variant="ghost"
          size="xs"
          class="queue-drag-handle h-5 w-6 shrink-0 cursor-grab p-0 font-mono text-xs font-medium text-muted"
          :aria-label="t('shell.generate.queue.handle', { position: index + 1, total: rows.length })"
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          :title="t('generateNext.queue.dragHandle')"
          @keydown.alt.up.prevent="move(index, -1)"
          @keydown.alt.down.prevent="move(index, 1)"
        >
          {{ positionLabel(index) }}
        </UButton>
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <p class="text-sm break-words text-highlighted">{{ item.text }}</p>
          <p class="font-mono text-xs text-muted">
            {{ item.voiceId }} · {{ item.format }} · <span data-test="queue-row-cost">{{ costLabel(item.clientId) }}</span>
          </p>
        </div>
        <!-- No Nuxt UI component fits a standalone status dot (UChip marks another element). -->
        <UTooltip :text="t(`shell.generate.queue.status.${item.status}`)">
          <span class="flex h-5 w-5 shrink-0 items-center justify-end">
            <span
              data-test="queue-row-status"
              role="img"
              :aria-label="t(`shell.generate.queue.status.${item.status}`)"
              class="size-2 rounded-full border-[1.5px] border-(--ui-color-neutral-400)"
            />
          </span>
        </UTooltip>
        <UButton
          data-test="remove-item"
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-x"
          :aria-label="t('generateNext.queue.remove')"
          class="size-5 shrink-0 justify-center p-0 text-muted"
          @click="emit('remove', item.clientId)"
        />
      </li>
    </ol>
    <p data-test="queue-announcement" role="status" aria-live="polite" class="sr-only">{{ announcement }}</p>
  </aside>
</template>
