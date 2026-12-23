<script setup lang="ts">
import type { RereadOutcome } from '#core/client'

// Re-read dialog (pcsontos/issue-tracker#245): "n / N" while the page Re-reads the selected
// Recordings, then the outcome and Done. It cannot be closed while the run goes on. The
// per-file list, Stop and Retry are pcsontos/issue-tracker#248.
export type RereadRun = Record<RereadOutcome, number> & { running: boolean; total: number }

const props = defineProps<{ open: boolean; run: RereadRun }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const processed = computed(() => props.run.updated + props.run.unchanged + props.run.unreadable)

function onOpenChange(value: boolean) {
  if (!value && !props.run.running) emit('close')
}
</script>

<template>
  <UModal
    :open="open"
    :title="t('shell.library.reread.title')"
    :ui="{ content: 'max-w-120 rounded-2xl' }"
    @update:open="onOpenChange"
  >
    <template #content>
      <div data-test="reread-dialog" class="flex flex-col gap-5 p-7">
        <h2 class="text-lg leading-[22px] font-bold tracking-[-0.015em] text-highlighted">
          {{ t('shell.library.reread.title') }}
        </h2>
        <UProgress :model-value="processed" :max="run.total || 1" size="sm" :color="run.running ? 'primary' : 'neutral'" />
        <div class="flex items-center gap-4">
          <p role="status" class="flex-1 text-sm text-muted tabular-nums">
            <template v-if="run.running">{{ processed }} / {{ run.total }}</template>
            <template v-else>{{ t('shell.library.reread.outcome', { updated: run.updated, unchanged: run.unchanged, unreadable: run.unreadable }) }}</template>
          </p>
          <UButton data-test="reread-done" color="neutral" size="lg" :disabled="run.running" @click="emit('close')">
            {{ t('shell.library.reread.done') }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
