<script setup lang="ts">
import type { GenerationProgress } from '../../composables/useGeneration'
import type { QueueItem } from '../../composables/useQueue'

// v2 generation dialog (#123, Paper "Dialógusok" › "Generálás folyamatban" / "Generálás
// kész"): one dialog for the whole run. While running it lists every item of the run with
// its state, a progress bar and a Stop button whose confirm sits inline in the footer
// (never a native confirm). Stopping is graceful: the current item finishes, the rest are
// skipped. Once the run ends the same dialog sums it up and offers "Retry" for the run's
// failed items. Esc / backdrop while running asks the same Stop question; after the run it
// closes the dialog. `items` is the run's target, in order, as the page started it.
const props = defineProps<{ open: boolean; progress: GenerationProgress; items: QueueItem[] }>()
const emit = defineEmits<{
  'confirm-cancel': []
  'retry-failed': []
  done: []
}>()
const { t } = useI18n()

const showConfirm = ref(false)
const isRunning = computed(() => props.progress.state === 'running')
const confirmVisible = computed(() => showConfirm.value && isRunning.value)
watch(isRunning, (running) => {
  if (!running) showConfirm.value = false
})

const title = computed(() => {
  if (isRunning.value) return t('shell.generate.run.title.running')
  return props.progress.state === 'cancelled'
    ? t('shell.generate.run.title.cancelled')
    : t('shell.generate.run.title.completed')
})

type ItemState = 'waiting' | 'generating' | 'done' | 'failed' | 'skipped'
// State of one item in THIS run: a `failed` status left over from an earlier attempt
// counts as waiting until the run reaches the item.
function stateOf(item: QueueItem): ItemState {
  if (props.progress.failed.some((f) => f.clientId === item.clientId)) return 'failed'
  if (item.status === 'done') return 'done'
  if (props.progress.current?.clientId === item.clientId) return 'generating'
  return props.progress.state === 'cancelled' ? 'skipped' : 'waiting'
}
function errorOf(item: QueueItem): string {
  return props.progress.failed.find((f) => f.clientId === item.clientId)?.error ?? ''
}
const rows = computed(() => props.items.map((item) => ({ item, state: stateOf(item) })))

const skipped = computed(() => props.progress.notGenerated.length)
// Running: items behind the current one; finished: the whole bar.
const processed = computed(() => (isRunning.value ? props.progress.index : props.progress.total))

function onRequestClose() {
  if (isRunning.value) showConfirm.value = true
  else emit('done')
}
function onOpenChange(value: boolean) {
  if (!value) onRequestClose()
}
function onConfirmCancel() {
  showConfirm.value = false
  emit('confirm-cancel')
}

// Marks the dialog element for tests and tooling. The content prop is forwarded to the
// dialog element as attributes, but its type lists only reka-ui props, hence the wider type.
const contentAttrs: Record<string, string> = { 'data-test': 'progress-modal' }
</script>

<template>
  <UModal
    :open="open"
    :title="title"
    :close="false"
    :content="contentAttrs"
    :ui="{
      content: 'max-w-120 divide-y-0 rounded-2xl',
      header: 'flex-col items-stretch gap-4 px-7 pt-6 pb-5 sm:px-7',
      wrapper: 'flex items-baseline justify-between',
      title: 'text-lg leading-5.5 font-bold tracking-[-0.015em]',
      description: 'mt-0',
      body: 'max-h-80 px-4 pt-0 pb-3 sm:px-4 sm:pt-0 sm:pb-3',
      footer: 'flex-col items-stretch gap-3.5 border-t border-default px-7 pt-4.5 pb-6 sm:px-7',
    }"
    @update:open="onOpenChange"
  >
    <!-- Title left, count right (Paper); the count is the dialog's description. -->
    <template #description>
      <span data-test="progress-count" class="font-mono text-[13px] font-semibold text-highlighted">
        <template v-if="isRunning">{{ progress.index + 1 }} / {{ progress.total }}</template>
        <template v-else><span class="text-success">{{ progress.succeeded.length }}</span> / {{ progress.total }}</template>
      </span>
    </template>
    <template #actions>
      <UProgress
        :model-value="processed"
        :max="progress.total || 1"
        size="sm"
        :color="isRunning ? 'primary' : 'neutral'"
      />
    </template>

    <template #body>
      <p role="status" aria-live="polite" class="sr-only">
        <template v-if="isRunning && progress.current">
          {{ t('generateNext.progress.current', { index: progress.index + 1, total: progress.total, name: progress.current.sourceName ?? progress.current.text }) }}
        </template>
        <template v-else-if="!isRunning">{{ title }}</template>
      </p>
      <ol class="flex flex-col">
        <li
          v-for="{ item, state } in rows"
          :key="item.clientId"
          data-test="progress-item"
          :class="[
            'flex h-10 shrink-0 items-center gap-3 px-3',
            state === 'failed' && 'rounded-[6px] bg-error/10',
          ]"
        >
          <!-- State marks: decorative, the state is also written out at the end of the row. -->
          <span
            v-if="state === 'done'"
            aria-hidden="true"
            class="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-success/15"
          >
            <UIcon name="i-lucide-check" class="size-2.5 text-success" />
          </span>
          <span
            v-else-if="state === 'failed'"
            aria-hidden="true"
            class="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-error text-[11px] font-extrabold text-white"
          >!</span>
          <UIcon
            v-else-if="state === 'generating'"
            name="i-lucide-loader-circle"
            aria-hidden="true"
            class="size-4.5 shrink-0 animate-spin text-primary"
          />
          <span v-else aria-hidden="true" class="size-4.5 shrink-0 rounded-full border-[1.5px] border-(--ui-color-neutral-300)" />
          <span
            :class="[
              'min-w-0 flex-1 truncate text-sm',
              state === 'generating' ? 'font-semibold text-highlighted' : state === 'failed' ? 'text-highlighted' : 'text-muted',
            ]"
          >{{ item.sourceName ?? item.text }}</span>
          <span
            :class="[
              'max-w-45 shrink-0 truncate text-right font-mono text-xs',
              state === 'generating' ? 'text-primary' : state === 'failed' ? 'text-error' : 'text-muted',
            ]"
            :title="state === 'failed' ? errorOf(item) : undefined"
          >{{ state === 'failed' ? errorOf(item) : t(`shell.generate.run.item.${state}`) }}</span>
        </li>
      </ol>
    </template>

    <template #footer>
      <template v-if="isRunning">
        <div v-if="confirmVisible" data-test="progress-cancel-confirm" class="flex flex-col gap-3.5">
          <p class="text-sm leading-5.25 text-highlighted">
            <span class="font-semibold">{{ t('shell.generate.run.confirm.question') }}</span>
            {{ t('shell.generate.run.confirm.detail') }}
          </p>
          <div class="flex justify-end gap-2">
            <UButton
              data-test="progress-cancel-confirm-no"
              color="neutral"
              variant="outline"
              size="lg"
              @click="showConfirm = false"
            >
              {{ t('shell.generate.run.confirm.decline') }}
            </UButton>
            <UButton data-test="progress-cancel-confirm-yes" color="error" size="lg" @click="onConfirmCancel">
              {{ t('shell.generate.run.confirm.accept') }}
            </UButton>
          </div>
        </div>
        <div v-else class="flex justify-end">
          <UButton data-test="progress-close" color="neutral" variant="outline" size="lg" @click="onRequestClose">
            {{ t('shell.generate.run.stop') }}
          </UButton>
        </div>
      </template>
      <div v-else class="flex items-center gap-2">
        <p data-test="progress-summary" class="flex-1 text-[13px] text-muted">
          {{ t('shell.generate.run.summary', { succeeded: progress.succeeded.length, failed: progress.failed.length, skipped }) }}
        </p>
        <UButton
          v-if="progress.failed.length > 0"
          data-test="progress-retry-failed"
          color="neutral"
          variant="outline"
          size="lg"
          @click="emit('retry-failed')"
        >
          {{ t('shell.generate.run.retryFailed') }}
        </UButton>
        <UButton data-test="progress-close" color="neutral" size="lg" @click="emit('done')">
          {{ t('shell.generate.run.done') }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
