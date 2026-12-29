<script setup lang="ts">
import type { BatchIssue, BatchPreview, ImportCandidate, ResolvedQueueInput } from '#core/client'

// Batch import preview (#125, Paper "Dialógusok" › "Köteg importálás előnézet"): the file
// name, valid / rejected / blank counts, and the candidates a page at a time, each with
// its voice · model · format and, when rejected, why. Checkboxes choose which valid ones go
// to the Queue, all of them at first (pcsontos/issue-tracker#273). Confirm hands those over
// in the file's order (the page appends them); a dismiss is a cancel.
const props = defineProps<{
  open: boolean
  preview: BatchPreview
  /** The name to show for a voice id (#232); the id when not given. */
  voiceLabel?: (id: string) => string
}>()
const emit = defineEmits<{ confirm: [inputs: ResolvedQueueInput[]]; cancel: [] }>()
const { t } = useI18n()

const PAGE_SIZE = 100
const page = ref(1)
const totalPages = computed(() => Math.max(1, Math.ceil(props.preview.candidates.length / PAGE_SIZE)))
const visibleCandidates = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE
  return props.preview.candidates.slice(start, start + PAGE_SIZE)
})

/** The selected items by their number in the file, on every page. */
const selected = ref(new Set<number>())
const validCandidates = computed(() => props.preview.candidates.filter((c) => c.valid))
const isSelected = (candidate: ImportCandidate) => selected.value.has(candidate.location.number)
function toggle(candidate: ImportCandidate) {
  if (!candidate.valid) return
  if (!selected.value.delete(candidate.location.number)) selected.value.add(candidate.location.number)
}
function selectAll() {
  selected.value = new Set(validCandidates.value.map((c) => c.location.number))
}
/** Tri-state "select all" over the whole file; a click on the mixed state selects all. */
const allState = computed<boolean | 'indeterminate'>(() => {
  if (selected.value.size === validCandidates.value.length) return true
  return selected.value.size > 0 && 'indeterminate'
})
function toggleAll() {
  if (allState.value === true) selected.value.clear()
  else selectAll()
}
const confirmSelected = () => emit('confirm', validCandidates.value.filter(isSelected).map((c) => c.input))

watch(() => props.preview, () => {
  page.value = 1
  selectAll()
}, { immediate: true })

/** Why the confirm is disabled, or undefined when it is not. */
const disabledReason = computed(() => {
  if (!props.preview.canConfirm) return t('generateNext.batchImport.noValid')
  return selected.value.size === 0 ? t('shell.generate.batchImport.noneSelected') : undefined
})

const chips = computed(() => [
  { key: 'valid', count: props.preview.counts.valid, color: 'success' },
  { key: 'rejected', count: props.preview.counts.rejected, color: 'error' },
  { key: 'blank', count: props.preview.counts.blank, color: 'neutral' },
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
function settingCells(candidate: ImportCandidate) {
  const invalid = new Set(candidate.issues.map((i) => INVALID_FIELD[i.code]))
  return (['voiceId', 'model', 'format'] as const).map((field) => ({
    field,
    value: (field === 'voiceId' && candidate.display.voiceId ? props.voiceLabel?.(candidate.display.voiceId) : undefined)
      ?? candidate.display[field] ?? '—',
    invalid: invalid.has(field),
  }))
}

const locationLabel = ({ location }: ImportCandidate) =>
  t(`generateNext.batchImport.${location.kind}`, { number: location.number })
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
      header: 'shrink-0 flex-col items-stretch gap-3.5 border-b border-default px-7 pt-6 pb-4.5 sm:px-7',
      wrapper: 'flex flex-col gap-1.5',
      title: 'text-lg leading-5.5 font-bold tracking-[-0.015em]',
      description: 'mt-0',
      close: 'top-5.5 end-5',
      // The selection bar sticks to the top edge, so the space above the list is not padding
      // here; the scroll padding keeps a focused checkbox out from under the bar.
      body: 'px-4 pt-0 pb-2 scroll-pt-14 sm:px-4 sm:pt-0 sm:pb-2',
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
        <UBadge
          v-for="chip in chips"
          :key="chip.key"
          :color="chip.color"
          variant="soft"
          class="h-6.5 gap-1.5 rounded-full px-2.5"
        >
          <span class="font-mono font-semibold">{{ chip.count }}</span>
          <span class="font-medium">{{ t(`shell.generate.batchImport.counts.${chip.key}`) }}</span>
        </UBadge>
      </div>
    </template>

    <template #body>
      <div class="flex flex-col">
        <div v-if="preview.canConfirm" class="sticky top-0 z-10 bg-default pt-3">
          <div data-test="batch-preview-selection-bar" class="flex h-10 items-center gap-3.5 rounded-[10px] bg-elevated px-3">
            <UCheckbox
              data-test="batch-preview-select-all"
              :model-value="allState"
              :aria-label="t('shell.generate.batchImport.selectAll')"
              class="w-5 shrink-0"
              :ui="{ base: 'size-4.5' }"
              @update:model-value="toggleAll"
            />
            <p class="text-[13px] font-semibold text-highlighted">
              {{ t('generateNext.queue.selectedCount', { count: selected.size }) }}
              <span class="font-normal text-muted">/ {{ preview.counts.valid }} {{ t('shell.generate.batchImport.counts.valid') }}</span>
            </p>
          </div>
        </div>
        <ol :class="['flex flex-col', !preview.canConfirm && 'pt-2']">
          <li
            v-for="candidate in visibleCandidates"
            :key="`${candidate.location.kind}-${candidate.location.number}`"
            data-test="batch-preview-row"
            :data-valid="String(candidate.valid)"
            :aria-describedby="issueIds(candidate)"
            :class="['flex gap-3.5 p-3', candidate.valid ? 'cursor-pointer' : 'rounded-[10px] bg-error/10']"
            @click="toggle(candidate)"
          >
            <span class="flex w-5 shrink-0 items-start pt-px">
              <UCheckbox
                v-if="candidate.valid"
                data-test="batch-preview-select"
                :model-value="isSelected(candidate)"
                :aria-label="`${locationLabel(candidate)}: ${candidate.display.excerpt}`"
                :ui="{ base: 'size-4.5' }"
                @click.stop
                @update:model-value="toggle(candidate)"
              />
              <UBadge
                v-else
                data-test="batch-preview-invalid"
                role="img"
                :aria-label="t('generateNext.batchImport.invalid')"
                color="error"
                label="!"
                square
                :ui="{ base: 'size-4.5 justify-center rounded-full p-0 text-[11px] leading-3.5 font-extrabold' }"
              />
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <p :class="['truncate text-sm leading-5', candidate.valid && !isSelected(candidate) ? 'text-muted' : 'text-highlighted']">{{ candidate.display.excerpt }}</p>
              <p class="font-mono text-xs text-muted">
                <template v-for="(s, i) in settingCells(candidate)" :key="s.field">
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
              :aria-label="locationLabel(candidate)"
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
          v-if="disabledReason"
          id="batch-preview-disabled-reason"
          data-test="batch-preview-disabled-reason"
          :class="['flex-1 text-sm', preview.canConfirm ? 'text-muted' : 'text-error']"
        >
          {{ disabledReason }}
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
          :disabled="!!disabledReason"
          :aria-describedby="disabledReason && 'batch-preview-disabled-reason'"
          @click="confirmSelected"
        >
          {{ t('shell.generate.batchImport.confirm', selected.size) }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
