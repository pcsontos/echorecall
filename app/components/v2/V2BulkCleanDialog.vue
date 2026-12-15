<script setup lang="ts">
import { hasBulkCleanFilter, type BulkCleanFilter } from '#core/client'
import { CalendarDate } from '@internationalized/date'

// v2 library cleanup (#138, Paper "Dialógusok" › "Könyvtár tömeges takarítása"): pick a voice
// and/or a creation date range; the band below shows how many Recordings match, and the
// button deletes them with their audio. The dialog is the confirmation itself (the band says
// it cannot be undone), so the button stays disabled with no filter, while counting and with
// 0 matches. The page owns the filter (v-model:filter), counts the matches and deletes them;
// a dismiss (Escape, backdrop, ✕) is a cancel. Paper's "Listázás" link is out of scope. The
// data-test names are the old BulkCleanDialog's.
const props = defineProps<{
  open: boolean
  voices: { id: string; label: string }[]
  /** Matching Recordings; null while there is no filter, or the count is being read. */
  count: number | null
  countError: boolean
  cleaning: boolean
}>()
const filter = defineModel<BulkCleanFilter>('filter', { required: true })
const emit = defineEmits<{ confirm: []; close: [] }>()
const { t } = useI18n()

// reka-ui's Combobox reserves '' for its own cleared state: "any voice" is a sentinel.
const ANY = '__any__'
const voiceItems = computed(() => [{ id: ANY, label: t('shell.library.cleanup.anyVoice') }, ...props.voices])
const voiceId = computed({
  get: () => filter.value.voiceId ?? ANY,
  set: (id: string) => {
    filter.value = { ...filter.value, voiceId: id === ANY ? undefined : id }
  },
})

// The range filters the creation time: the first day from local midnight, the last to the
// end of its local day, as UTC instants (as the old dialog did), so the days match the
// calendar the user sees. The calendar reports the first day on its own before the second
// is picked: the filter takes the range only once it is finished (or cleared), so a half
// range never counts, or deletes, everything from one day on.
type DateRange = { start: CalendarDate | undefined; end: CalendarDate | undefined }
function toCalendar(iso?: string): CalendarDate | undefined {
  if (!iso) return undefined
  const d = new Date(iso)
  return new CalendarDate(d.getFullYear(), d.getMonth() + 1, d.getDate())
}
const range = computed<DateRange | undefined>({
  get: () => {
    const start = toCalendar(filter.value.from)
    const end = toCalendar(filter.value.to)
    return start || end ? { start, end } : undefined
  },
  set: (value) => {
    if (value?.start && !value.end) return
    const s = value?.start
    const e = value?.end
    filter.value = {
      ...filter.value,
      from: s ? new Date(s.year, s.month - 1, s.day).toISOString() : undefined,
      to: e ? new Date(e.year, e.month - 1, e.day, 23, 59, 59, 999).toISOString() : undefined,
    }
  },
})
const dateOnly = (d?: CalendarDate) =>
  d ? `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}` : '…'
const rangeLabel = computed(() =>
  range.value ? `${dateOnly(range.value.start)} – ${dateOnly(range.value.end)}` : t('shell.library.cleanup.anyDate'),
)

const hasFilter = computed(() => hasBulkCleanFilter(filter.value))
const canDelete = computed(() => hasFilter.value && !!props.count && !props.cleaning)
</script>

<template>
  <UModal
    :open="open"
    :title="t('shell.library.cleanup.title')"
    :description="t('shell.library.cleanup.description')"
    :ui="{ content: 'max-w-120 rounded-2xl' }"
    @update:open="(v) => { if (!v) emit('close') }"
  >
    <template #content>
      <div data-test="bulk-clean-dialog" class="flex flex-col">
        <div class="flex items-start justify-between gap-4 px-7 pt-6 pb-5">
          <div class="flex flex-col gap-1">
            <h2 class="text-lg leading-[22px] font-bold tracking-[-0.015em] text-highlighted">
              {{ t('shell.library.cleanup.title') }}
            </h2>
            <p class="text-sm leading-[19px] text-muted">{{ t('shell.library.cleanup.description') }}</p>
          </div>
          <UButton
            data-test="bulk-close"
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-x"
            :aria-label="t('shell.library.cleanup.close')"
            @click="emit('close')"
          />
        </div>

        <div class="flex gap-2.5 px-7 pb-5">
          <UFormField :label="t('shell.library.cleanup.voice')" class="min-w-0 flex-1" :ui="{ label: 'text-muted' }">
            <USelectMenu
              v-model="voiceId"
              data-test="bulk-voice"
              value-key="id"
              label-key="label"
              :items="voiceItems"
              :disabled="cleaning"
              :search-input="{ placeholder: t('shell.library.cleanup.searchVoice') }"
              class="w-full"
              :ui="{ base: 'h-10 rounded-sm' }"
            />
          </UFormField>
          <UFormField :label="t('shell.library.cleanup.dateRange')" class="min-w-0 flex-[1.5]" :ui="{ label: 'text-muted' }">
            <UPopover>
              <UButton
                data-test="bulk-range"
                color="neutral"
                variant="outline"
                trailing-icon="i-lucide-calendar"
                :disabled="cleaning"
                class="h-10 w-full justify-between rounded-sm font-normal"
                :class="range ? 'font-mono text-xs' : 'text-sm text-muted'"
                :ui="{ trailingIcon: 'size-3.5 text-muted' }"
              >
                {{ rangeLabel }}
              </UButton>
              <template #content>
                <div class="flex flex-col gap-2 p-2">
                  <UCalendar v-model="range" range :number-of-months="2" />
                  <div class="flex justify-end">
                    <UButton
                      data-test="bulk-range-clear"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      :disabled="!range"
                      @click="range = undefined"
                    >
                      {{ t('shell.library.cleanup.clearDates') }}
                    </UButton>
                  </div>
                </div>
              </template>
            </UPopover>
          </UFormField>
        </div>

        <div
          data-test="bulk-impact"
          role="status"
          class="flex min-h-[57px] items-center gap-3 border-y px-7 py-3.5"
          :class="hasFilter && count !== null ? 'border-error/20 bg-error/5' : 'border-default bg-elevated/50'"
        >
          <template v-if="!hasFilter">
            <p class="text-sm text-muted">{{ t('shell.library.cleanup.needFilter') }}</p>
          </template>
          <template v-else-if="countError">
            <p class="text-sm text-error">{{ t('shell.library.cleanup.countFailed') }}</p>
          </template>
          <template v-else-if="count === null">
            <p class="text-sm text-muted">{{ t('shell.library.cleanup.counting') }}</p>
          </template>
          <template v-else>
            <!-- One paragraph, so the status reads "7 felvétel felel meg…", not "7felvétel". -->
            <p class="flex flex-1 items-center gap-3 text-sm leading-[19px] text-highlighted">
              <span data-test="bulk-count" class="font-mono text-[22px] leading-7 font-semibold text-error tabular-nums">{{ count }}</span> <span>{{ t('shell.library.cleanup.matches', count) }}</span>
            </p>
          </template>
        </div>

        <div class="flex justify-end gap-2 px-7 pt-4 pb-6">
          <UButton data-test="bulk-cancel" color="neutral" variant="outline" size="lg" @click="emit('close')">
            {{ t('shell.library.cleanup.cancel') }}
          </UButton>
          <UButton
            data-test="bulk-confirm"
            color="error"
            size="lg"
            :disabled="!canDelete"
            :loading="cleaning"
            @click="emit('confirm')"
          >
            {{ t('shell.library.cleanup.confirm', hasFilter && count ? count : 0) }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
