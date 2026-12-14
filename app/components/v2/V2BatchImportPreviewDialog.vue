<script setup lang="ts">
import type { BatchIssue, BatchPreview, ImportCandidate } from '#core/client'

// Batch import preview (#125, Paper "Dialógusok" › "Köteg importálás előnézet"): the file
// name, valid / rejected / blank counts, and the candidates a page at a time, each with
// its voice · model · format and, when rejected, why. Confirm appends only the valid
// candidates (the page does it); a dismiss is a cancel. The data-test names are the old
// BatchImportPreviewDialog's, so its tests port with small edits.
const props = defineProps<{ open: boolean; preview: BatchPreview }>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
const { t } = useI18n()

const PAGE_SIZE = 100
const page = ref(1)
const totalPages = computed(() => Math.max(1, Math.ceil(props.preview.candidates.length / PAGE_SIZE)))
const visibleCandidates = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE
  return props.preview.candidates.slice(start, start + PAGE_SIZE)
})
watch(() => props.preview, () => { page.value = 1 })

const chips = computed(() => [
  { key: 'valid', count: props.preview.counts.valid, class: 'bg-success/10 text-success' },
  { key: 'rejected', count: props.preview.counts.rejected, class: 'bg-error/10 text-error' },
  { key: 'blank', count: props.preview.counts.blank, class: 'bg-elevated text-muted' },
] as const)

const issueId = (candidate: ImportCandidate, index: number) =>
  `batch-issue-${candidate.location.kind}-${candidate.location.number}-${index}`

function issueIds(candidate: ImportCandidate): string | undefined {
  if (candidate.valid) return undefined
  return candidate.issues.map((_issue, index) => issueId(candidate, index)).join(' ')
}

function issueLabel(issue: BatchIssue): string {
  return t(`generateNext.batchImport.issue.${issue.code}`, { path: issue.path, ...issue.details })
}

// Paper underlines the rejected setting in the voice · model · format line.
const INVALID_FIELD: Partial<Record<BatchIssue['code'], 'voiceId' | 'model' | 'format'>> = {
  invalidVoice: 'voiceId',
  invalidModel: 'model',
  invalidFormat: 'format',
}
function settings(candidate: ImportCandidate) {
  const invalid = new Set(candidate.issues.map((i) => INVALID_FIELD[i.code]))
  return (['voiceId', 'model', 'format'] as const).map((field) => ({
    field,
    value: candidate.display[field] ?? '—',
    invalid: invalid.has(field),
  }))
}

const positionLabel = (n: number) => String(n).padStart(2, '0')

// The whole dialog carries the name (header with file name and counts included).
const contentAttrs: Record<string, string> = { 'data-test': 'batch-import-preview-dialog' }

function onOpenChange(value: boolean) {
  if (!value) emit('cancel')
}
</script>

<template>
  <UModal
    :open="open"
    :title="t('shell.generate.batchImport.title')"
    :description="preview.filename"
    :content="contentAttrs"
    :ui="{
      content: 'max-w-140 divide-y-0 rounded-2xl',
      header: 'flex-col items-stretch gap-3.5 border-b border-default px-7 pt-6 pb-4.5 sm:px-7',
      wrapper: 'flex flex-col gap-1.5',
      title: 'text-lg leading-5.5 font-bold tracking-[-0.015em]',
      description: 'mt-0',
      close: 'top-5.5 end-5',
      body: 'px-4 py-2 sm:px-4 sm:py-2',
      footer: 'flex-col items-stretch gap-3 border-t border-default px-7 pt-4 pb-6 sm:px-7',
    }"
    @update:open="onOpenChange"
  >
    <template #description>
      <span class="flex items-center gap-1.5 font-mono text-xs text-muted">
        <UIcon name="i-lucide-file" class="size-3.25 shrink-0" />
        {{ preview.filename }}
      </span>
    </template>
    <template #actions>
      <div data-test="batch-preview-counts" class="flex gap-1.5">
        <span
          v-for="chip in chips"
          :key="chip.key"
          :class="['flex h-6.5 items-center gap-1.5 rounded-full px-2.5 text-xs', chip.class]"
        >
          <span class="font-mono font-semibold">{{ chip.count }}</span>
          <span class="font-medium">{{ t(`shell.generate.batchImport.counts.${chip.key}`) }}</span>
        </span>
      </div>
      <p data-test="batch-preview-status" role="status" aria-live="polite" class="sr-only">
        {{ t('generateNext.batchImport.ready', { valid: preview.counts.valid, rejected: preview.counts.rejected }) }}
      </p>
    </template>

    <template #body>
      <div class="flex flex-col">
        <ol class="flex flex-col">
          <li
            v-for="candidate in visibleCandidates"
            :key="`${candidate.location.kind}-${candidate.location.number}`"
            data-test="batch-preview-row"
            :data-valid="String(candidate.valid)"
            :aria-describedby="issueIds(candidate)"
            :class="['flex gap-3.5 p-3', !candidate.valid && 'rounded-[10px] bg-error/10']"
          >
            <span class="w-5 shrink-0 pt-px">
              <span
                v-if="candidate.valid"
                data-test="batch-preview-valid"
                role="img"
                :aria-label="t('generateNext.batchImport.valid')"
                class="flex size-4.5 items-center justify-center rounded-full bg-success/10"
              >
                <UIcon name="i-lucide-check" class="size-2.5 text-success" />
              </span>
              <span
                v-else
                data-test="batch-preview-invalid"
                role="img"
                :aria-label="t('generateNext.batchImport.invalid')"
                class="flex size-4.5 items-center justify-center rounded-full bg-error text-[11px] leading-3.5 font-extrabold text-inverted"
              >!</span>
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <p class="truncate text-sm leading-5 text-highlighted">{{ candidate.display.excerpt }}</p>
              <p class="font-mono text-xs text-muted">
                <template v-for="(s, i) in settings(candidate)" :key="s.field">
                  <template v-if="i > 0"> · </template>
                  <span
                    :data-test="`batch-preview-${s.field === 'voiceId' ? 'voice' : s.field}`"
                    :class="s.invalid && 'text-error underline underline-offset-2'"
                  >{{ s.value }}</span>
                </template>
              </p>
              <ul
                v-if="!candidate.valid"
                data-test="batch-preview-issues"
                class="flex flex-col gap-0.5 pt-0.5 text-[13px] leading-4.75 text-error"
              >
                <li
                  v-for="(issue, index) in candidate.issues"
                  :id="issueId(candidate, index)"
                  :key="`${issue.code}-${issue.path}-${index}`"
                  data-test="batch-preview-issue"
                >
                  {{ issueLabel(issue) }}
                </li>
              </ul>
            </div>
            <span
              :class="['w-6 shrink-0 pt-0.5 text-right font-mono text-xs', candidate.valid ? 'text-muted' : 'text-error']"
              :aria-label="t(`generateNext.batchImport.${candidate.location.kind}`, { number: candidate.location.number })"
            >{{ positionLabel(candidate.location.number) }}</span>
          </li>
        </ol>

        <div v-if="totalPages > 1" class="flex items-center justify-between gap-2 px-3 py-2">
          <UButton
            data-test="batch-preview-previous"
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-chevron-left"
            :disabled="page === 1"
            @click="page--"
          >
            {{ t('generateNext.batchImport.previous') }}
          </UButton>
          <span data-test="batch-preview-page" class="font-mono text-xs text-muted">
            {{ t('generateNext.batchImport.page', { page, pages: totalPages }) }}
          </span>
          <UButton
            data-test="batch-preview-next"
            color="neutral"
            variant="ghost"
            size="sm"
            trailing-icon="i-lucide-chevron-right"
            :disabled="page === totalPages"
            @click="page++"
          >
            {{ t('generateNext.batchImport.next') }}
          </UButton>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex items-center gap-2">
        <p
          v-if="!preview.canConfirm"
          id="batch-preview-disabled-reason"
          data-test="batch-preview-disabled-reason"
          class="flex-1 text-sm text-error"
        >
          {{ t('generateNext.batchImport.noValid') }}
        </p>
        <p v-else class="flex-1 text-sm text-muted">
          <template v-if="preview.counts.rejected > 0">
            {{ t('shell.generate.batchImport.skipped', preview.counts.rejected) }}
          </template>
        </p>
        <UButton data-test="batch-preview-cancel" color="neutral" variant="outline" size="lg" @click="emit('cancel')">
          {{ t('generateNext.batchImport.cancel') }}
        </UButton>
        <UButton
          data-test="batch-preview-confirm"
          color="neutral"
          size="lg"
          :disabled="!preview.canConfirm"
          :aria-describedby="preview.canConfirm ? undefined : 'batch-preview-disabled-reason'"
          @click="emit('confirm')"
        >
          {{ t('shell.generate.batchImport.confirm', preview.counts.valid) }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
