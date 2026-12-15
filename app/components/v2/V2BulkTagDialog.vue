<script setup lang="ts">
import type { Metadata } from '#core/client'

// The "Tömeges címkézés" dialog of the v2 Library (#136; Paper "Dialógusok" › "Tömeges
// címkeszerkesztés"): rows of field + value change several Tags across the selected
// Recordings at once; every other Tag stays. An empty value clears its field (as in the old
// dialog). The preview shows the first selected Recording's old → new value per row, and how
// many more Recordings the change reaches. The page owns `open`, runs the update on `apply`
// and feeds the succeeded / failed `result` back. The data-test names are the old
// BulkTagEditDialog's; `bulk-field` and `bulk-value` repeat once per row.

/** The fields offered: the scalar text Tags of the old dialog (overwrite-safe). */
type BulkField =
  | 'title'
  | 'artist'
  | 'album'
  | 'comment'
  | 'recordedAt'
  | 'track'
  | 'genre'
  | 'albumArtist'
  | 'composer'
  | 'encodedBy'
  | 'notes'
export type BulkChange = { field: BulkField; value: string }

const FIELDS: BulkField[] = [
  'title',
  'artist',
  'album',
  'comment',
  'recordedAt',
  'track',
  'genre',
  'albumArtist',
  'composer',
  'encodedBy',
  'notes',
]

const props = defineProps<{
  open: boolean
  count: number
  /** The first selected Recording, for the preview (null when it could not be read). */
  preview: { filename: string; metadata?: Metadata } | null
  /** Whether the first selected Recording is still being read. */
  previewLoading?: boolean
  result?: { succeeded: number; failed: string[] } | null
  applying?: boolean
}>()
const emit = defineEmits<{ apply: [BulkChange[]]; close: [] }>()
const { t } = useI18n()

// recordedAt is labelled "Date"; the rest map 1:1 to an inspector field label.
const label = (f: BulkField) => t(`library.inspector.fields.${f === 'recordedAt' ? 'date' : f}`)

let nextKey = 0
type Row = BulkChange & { key: number }
const rows = ref<Row[]>([])
const firstFree = () => FIELDS.find((f) => !rows.value.some((r) => r.field === f))
function addRow() {
  const field = firstFree()
  if (field) rows.value = [...rows.value, { key: nextKey++, field, value: '' }]
}
function removeRow(key: number) {
  rows.value = rows.value.filter((r) => r.key !== key)
}
// Each field is offered in one row only: a row's menu holds its own field and the free ones.
function itemsFor(row: Row) {
  return FIELDS.filter((f) => f === row.field || !rows.value.some((r) => r.field === f)).map((f) => ({
    id: f,
    label: label(f),
  }))
}

// Every opening starts from one Album row (Paper's first row).
watch(
  () => props.open,
  (open) => {
    if (!open) return
    rows.value = [{ key: nextKey++, field: 'album', value: '' }]
  },
  { immediate: true },
)

const show = (v: unknown) => (v === undefined || v === null || v === '' ? '—' : String(v))
const previewLines = computed(() =>
  rows.value.map((r) => ({ key: r.key, label: label(r.field), from: show(props.preview?.metadata?.[r.field]), to: show(r.value) })),
)

function apply() {
  emit(
    'apply',
    rows.value.map(({ field, value }) => ({ field, value })),
  )
}
</script>

<template>
  <UModal
    :open="open"
    :title="t('shell.library.bulkTag.title')"
    :description="t('shell.library.bulkTag.description', { n: count })"
    :ui="{ content: 'max-w-120 rounded-2xl' }"
    @update:open="(v) => { if (!v) emit('close') }"
  >
    <template #content>
      <div data-test="bulk-tag-edit-dialog" class="flex flex-col">
        <div class="flex items-start justify-between px-7 pt-6 pb-5">
          <div class="flex flex-col gap-1">
            <h2 class="text-lg leading-[22px] font-bold tracking-[-0.015em] text-highlighted">
              {{ t('shell.library.bulkTag.title') }}
            </h2>
            <p class="text-sm text-muted">{{ t('shell.library.bulkTag.description', { n: count }) }}</p>
          </div>
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-x"
            :aria-label="t('shell.library.bulkTag.close')"
            @click="emit('close')"
          />
        </div>

        <div class="flex flex-col gap-2.5 px-7 pb-5">
          <div v-for="row in rows" :key="row.key" class="flex items-center gap-2">
            <USelectMenu
              v-model="row.field"
              data-test="bulk-field"
              value-key="id"
              label-key="label"
              :items="itemsFor(row)"
              :search-input="false"
              :aria-label="t('shell.library.bulkTag.field')"
              class="h-10 w-[130px] shrink-0"
              :ui="{ base: 'h-10 rounded-sm bg-elevated ring-0 font-medium' }"
            />
            <UInput
              v-model="row.value"
              data-test="bulk-value"
              :aria-label="t('shell.library.bulkTag.value', { field: label(row.field) })"
              class="flex-1"
              :ui="{ base: 'h-10 rounded-sm' }"
            />
            <UButton
              data-test="bulk-remove-field"
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-lucide-x"
              :disabled="rows.length === 1"
              :aria-label="t('shell.library.bulkTag.remove', { field: label(row.field) })"
              @click="removeRow(row.key)"
            />
          </div>
          <div>
            <UButton
              data-test="bulk-add-field"
              color="neutral"
              variant="link"
              size="sm"
              icon="i-lucide-plus"
              class="px-0 font-medium text-highlighted"
              :disabled="!firstFree()"
              @click="addRow"
            >
              {{ t('shell.library.bulkTag.add') }}
            </UButton>
          </div>
        </div>

        <div data-test="bulk-preview" class="flex flex-col gap-2 border-y border-default bg-elevated/50 px-7 py-4">
          <p class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">{{ t('shell.library.bulkTag.preview') }}</p>
          <div v-if="preview" class="flex flex-col gap-[3px]">
            <p class="truncate font-mono text-xs text-muted">{{ preview.filename }}</p>
            <p v-for="line in previewLines" :key="line.key" class="text-sm break-words text-muted">
              <span class="sr-only">{{ line.label }}: </span>{{ line.from }}&nbsp;&nbsp;→&nbsp;&nbsp;<span
                class="font-semibold text-highlighted"
              >{{ line.to }}</span>
            </p>
          </div>
          <p v-else-if="previewLoading" class="text-sm text-muted">{{ t('common.loading') }}</p>
          <p v-if="count > 1" class="text-sm text-muted">{{ t('shell.library.bulkTag.more', { n: count - 1 }) }}</p>
        </div>

        <p v-if="result" data-test="bulk-result" role="status" class="px-7 pt-4 text-sm text-highlighted">
          {{ t('shell.library.bulkTag.result', { succeeded: result.succeeded, failed: result.failed.length }) }}
        </p>

        <div class="flex justify-end gap-2 px-7 pt-4 pb-6">
          <UButton data-test="bulk-cancel" color="neutral" variant="outline" size="lg" @click="emit('close')">
            {{ result ? t('shell.library.bulkTag.close') : t('shell.library.bulkTag.cancel') }}
          </UButton>
          <UButton
            data-test="bulk-apply"
            color="neutral"
            size="lg"
            :loading="applying"
            :disabled="rows.length === 0"
            @click="apply"
          >
            {{ t('shell.library.bulkTag.apply', { n: count }) }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
