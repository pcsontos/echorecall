<script setup lang="ts">
import type { RereadOutcome } from '#core/client'

// Re-read dialog (pcsontos/issue-tracker#248, Paper "Tagek újraolvasása"): every selected
// Recording with its state while the page Re-reads them, then the outcome, Retry
// (for the files that could not be read or were not reached) and Done. Stop
// lets the file in progress finish and asks nothing: the rest can still be read later. The
// dialog cannot be closed while the run goes on. Sending the run to the background is
// pcsontos/issue-tracker#249.
export type RereadState = 'waiting' | 'current' | RereadOutcome | 'notRead'
export interface RereadFile { id: string; name: string; state: RereadState }
/** `stopping`: Stop was asked for, and the file in progress is still being read. */
export interface RereadRun { running: boolean; stopping: boolean; files: RereadFile[] }

const props = defineProps<{
  open: boolean
  run: RereadRun
  /** How many Recordings of the run have unsaved Tags edits in the inspector. */
  unsaved: number
}>()
const emit = defineEmits<{ stop: []; retry: [files: RereadFile[]]; close: [] }>()
const { t } = useI18n()

// How each state looks: its mark (decorative, the state is also written out) and the colours
// of the file's name and of the state text.
const LOOK: Record<RereadState, { icon: string; mark: string; name: string; label: string }> = {
  waiting: { icon: 'i-lucide-circle', mark: 'text-dimmed', name: 'text-muted', label: 'text-muted' },
  current: { icon: 'i-lucide-loader-circle', mark: 'animate-spin text-primary', name: 'font-semibold text-highlighted', label: 'text-primary' },
  updated: { icon: 'i-lucide-circle-check', mark: 'text-success', name: 'text-muted', label: 'text-muted' },
  unchanged: { icon: 'i-lucide-circle-minus', mark: 'text-dimmed', name: 'text-muted', label: 'text-muted' },
  unreadable: { icon: 'i-lucide-circle-alert', mark: 'text-error', name: 'text-highlighted', label: 'text-error' },
  notRead: { icon: 'i-lucide-circle', mark: 'text-dimmed', name: 'text-muted', label: 'text-muted' },
}

const countOf = (state: RereadState) => props.run.files.filter((f) => f.state === state).length
const total = computed(() => props.run.files.length)
const processed = computed(() => countOf('updated') + countOf('unchanged') + countOf('unreadable'))
const current = computed(() => props.run.files.find((f) => f.state === 'current'))
const retryable = computed(() => props.run.files.filter((f) => f.state === 'unreadable' || f.state === 'notRead'))
const outcome = computed(() => {
  const read = t('shell.library.reread.outcome', {
    updated: countOf('updated'),
    unchanged: countOf('unchanged'),
    unreadable: countOf('unreadable'),
  })
  const notRead = countOf('notRead')
  return notRead > 0 ? `${read} · ${t('shell.library.reread.notRead', { count: notRead })}` : read
})

// A long list scrolls along with the run.
const list = ref<HTMLElement | null>(null)
watch(current, (file) => {
  if (file) list.value?.children[props.run.files.indexOf(file)]?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })

function onOpenChange(value: boolean) {
  if (!value && !props.run.running) emit('close')
}

// Marks the dialog element for tests and tooling. The content prop is forwarded to the
// dialog element as attributes, but its type lists only reka-ui props, hence the wider type.
const contentAttrs: Record<string, string> = { 'data-test': 'reread-dialog' }
</script>

<template>
  <UModal
    :open="open"
    :title="t('shell.library.reread.title')"
    :close="false"
    :content="contentAttrs"
    :ui="{
      content: 'max-w-120 divide-y-0 rounded-2xl',
      header: 'flex-col items-stretch gap-4 px-7 pt-6 pb-5 sm:px-7',
      wrapper: 'flex items-baseline justify-between',
      title: 'text-lg leading-5.5 font-bold tracking-[-0.015em]',
      description: 'mt-0',
      body: 'max-h-80 px-4 pt-0 pb-3 sm:px-4 sm:pt-0 sm:pb-3',
      footer: ['items-center gap-2 border-t border-default px-7 pt-4 pb-6 sm:px-7', run.running && 'bg-muted'],
    }"
    @update:open="onOpenChange"
  >
    <!-- Title left, count right (Paper); the count is the dialog's description. -->
    <template #description>
      <span data-test="reread-count" class="font-mono text-[13px] font-semibold text-highlighted">{{ processed }} / {{ total }}</span>
    </template>
    <template #actions>
      <UProgress :model-value="processed" :max="total || 1" size="sm" :color="run.running ? 'primary' : 'success'" />
    </template>

    <template #body>
      <p role="status" class="sr-only">
        <template v-if="!run.running">{{ outcome }}</template>
        <template v-else-if="current">{{ t('shell.library.reread.current', { n: processed + 1, total, name: current.name }) }}</template>
      </p>
      <UAlert
        v-if="unsaved"
        data-test="reread-unsaved"
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        :title="t('shell.library.reread.unsaved', unsaved)"
        class="mx-3 mb-3 w-auto"
      />
      <ol ref="list" class="flex flex-col">
        <li
          v-for="file in run.files"
          :key="file.id"
          data-test="reread-item"
          :class="[
            'flex h-10 shrink-0 items-center gap-3 px-3',
            file.state === 'unreadable' && 'rounded-[6px] bg-error/10',
          ]"
        >
          <UIcon :name="LOOK[file.state].icon" aria-hidden="true" :class="['size-4.5 shrink-0', LOOK[file.state].mark]" />
          <span :class="['min-w-0 flex-1 truncate text-sm', LOOK[file.state].name]">{{ file.name }}</span>
          <!-- Read as "name: state", not as one run-together word. -->
          <span class="sr-only">: </span>
          <span :class="['shrink-0 text-right font-mono text-xs', LOOK[file.state].label]">{{ t(`shell.library.reread.state.${file.state}`) }}</span>
        </li>
      </ol>
    </template>

    <template #footer>
      <UButton
        v-if="run.running"
        data-test="reread-stop"
        color="neutral"
        variant="outline"
        size="lg"
        class="ml-auto"
        :disabled="run.stopping || countOf('waiting') === 0"
        @click="emit('stop')"
      >
        {{ t('shell.library.reread.stop') }}
      </UButton>
      <template v-else>
        <p data-test="reread-outcome" class="flex-1 text-[13px] text-muted">{{ outcome }}</p>
        <UButton
          v-if="retryable.length > 0"
          data-test="reread-retry"
          color="neutral"
          variant="outline"
          size="lg"
          @click="emit('retry', retryable)"
        >
          {{ t('shell.library.reread.retry') }}
        </UButton>
        <UButton data-test="reread-done" color="neutral" size="lg" @click="emit('close')">
          {{ t('shell.library.reread.done') }}
        </UButton>
      </template>
    </template>
  </UModal>
</template>
