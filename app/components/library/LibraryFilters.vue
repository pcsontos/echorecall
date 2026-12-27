<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { FORMATS, type LibraryQuery } from '#core/client'
import { CalendarDate } from '@internationalized/date'

// Library filter chips (#134, Paper "Könyvtár" › Filters): Format, Genre, Language and
// Date, then the column chooser on the right. An inactive chip opens its menu (Date: a
// range calendar); an active chip shows its value ("Formátum: MP3"), opens the menu again
// from its label and clears the filter with ✕. Every change goes back to page 1, through
// v-model:query (the server filters). Genre and Language offer the values the page passes in.
const props = defineProps<{ genres: string[]; languages: string[] }>()
const query = defineModel<LibraryQuery>('query', { required: true })
const emit = defineEmits<{ 'open-columns-dialog': [] }>()
const { t, locale } = useI18n()

function patch(part: Partial<LibraryQuery>) {
  query.value = { ...query.value, ...part, page: 1 }
}

type ValueKey = 'format' | 'genre' | 'language'
const menuOpen = reactive({
  format: useOpenState(),
  genre: useOpenState(),
  language: useOpenState(),
  date: useOpenState(),
})
interface ValueChip {
  key: ValueKey
  dataTest: string
  name: string
  /** The value's label while the filter is set, else null. */
  active: string | null
  items: DropdownMenuItem[]
}

function menuItems(key: ValueKey, options: { value: string; label: string }[]): DropdownMenuItem[] {
  if (options.length === 0) return [{ label: t('shell.library.filters.noOptions'), disabled: true }]
  return options.map((o) => ({
    label: o.label,
    type: 'checkbox' as const,
    checked: query.value[key] === o.value,
    onUpdateChecked: (checked: boolean) => patch({ [key]: checked ? o.value : undefined }),
  }))
}

const formatLabel = (id?: string) => FORMATS.find((f) => f.id === id)?.ext.toUpperCase() ?? id ?? null

const chips = computed<ValueChip[]>(() => [
  {
    key: 'format',
    dataTest: 'filter-format',
    name: t('library.filters.format'),
    active: query.value.format ? formatLabel(query.value.format) : null,
    items: menuItems('format', FORMATS.map((f) => ({ value: f.id, label: f.ext.toUpperCase() }))),
  },
  {
    key: 'genre',
    dataTest: 'filter-genre',
    name: t('library.filters.genre'),
    active: query.value.genre ?? null,
    items: menuItems('genre', props.genres.map((g) => ({ value: g, label: g }))),
  },
  {
    key: 'language',
    dataTest: 'filter-language',
    name: t('library.filters.language'),
    active: query.value.language ?? null,
    items: menuItems('language', props.languages.map((l) => ({ value: l, label: l }))),
  },
])

// --- Date: the recording date tag, as a range --------------------------------------
// Date-only `YYYY-MM-DD` bounds, both inclusive, either one alone an open-ended range; no
// trip through a UTC Date, so no day shift in any timezone. The tag
// filter only takes a finished range.
type DateRange = { start: CalendarDate | undefined; end: CalendarDate | undefined }
function toDateOnly(d: CalendarDate): string {
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`
}
function toCalendar(value?: string): CalendarDate | undefined {
  if (!value) return undefined
  const [y, m, d] = value.slice(0, 10).split('-').map(Number)
  return y && m && d ? new CalendarDate(y, m, d) : undefined
}
const dateRange = computed<DateRange | undefined>({
  get: () => {
    const start = toCalendar(query.value.recordedFrom)
    const end = toCalendar(query.value.recordedTo)
    return start || end ? { start, end } : undefined
  },
  set: (value) => {
    // The calendar reports the first day on its own before the second is picked: filter
    // only once the range is finished (or cleared).
    if (value?.start && !value.end) return
    patch({
      recordedFrom: value?.start ? toDateOnly(value.start) : undefined,
      recordedTo: value?.end ? toDateOnly(value.end) : undefined,
    })
  },
})
const dateName = computed(() => t('shell.library.filters.date'))
const dateActive = computed(() => {
  const { recordedFrom, recordedTo } = query.value
  if (!recordedFrom && !recordedTo) return null
  const fmt = (value?: string) => {
    const d = toCalendar(value)
    return d ? new Date(d.year, d.month - 1, d.day).toLocaleDateString(locale.value) : '…'
  }
  return `${fmt(recordedFrom)} – ${fmt(recordedTo)}`
})

const chipButton = 'h-8 rounded-full ps-3 pe-2.5 text-[13px] font-medium'
</script>

<template>
  <div data-test="library-filters" class="flex items-center gap-2">
    <div
      v-for="chip in chips"
      :key="chip.key"
      class="flex items-center rounded-full"
      :class="chip.active ? 'bg-inverted text-inverted' : ''"
    >
      <UDropdownMenu v-model:open="menuOpen[chip.key]" :items="chip.items" :content="{ align: 'start' }" :ui="{ content: 'max-h-72 min-w-40' }">
        <UButton
          :data-test="chip.dataTest"
          color="neutral"
          :variant="chip.active ? 'solid' : 'outline'"
          :trailing-icon="chip.active ? undefined : 'i-lucide-chevron-down'"
          :class="[chipButton, chip.active ? 'pe-1' : 'bg-default']"
          :ui="{ trailingIcon: 'size-3 text-muted' }"
        >
          {{ chip.active ? t('shell.library.filters.active', { filter: chip.name, value: chip.active }) : chip.name }}
        </UButton>
      </UDropdownMenu>
      <UButton
        v-if="chip.active"
        :data-test="`${chip.dataTest}-clear`"
        color="neutral"
        variant="solid"
        size="xs"
        icon="i-lucide-x"
        :aria-label="t('shell.library.filters.clear', { filter: chip.name })"
        class="me-1 rounded-full"
        :ui="{ leadingIcon: 'size-3' }"
        @click="patch({ [chip.key]: undefined })"
      />
    </div>

    <div class="flex items-center rounded-full" :class="dateActive ? 'bg-inverted text-inverted' : ''">
      <UPopover v-model:open="menuOpen.date" :content="{ align: 'start' }">
        <UButton
          data-test="filter-recorded-date"
          color="neutral"
          :variant="dateActive ? 'solid' : 'outline'"
          :trailing-icon="dateActive ? undefined : 'i-lucide-chevron-down'"
          :class="[chipButton, dateActive ? 'pe-1' : 'bg-default']"
          :ui="{ trailingIcon: 'size-3 text-muted' }"
        >
          {{ dateActive ? t('shell.library.filters.active', { filter: dateName, value: dateActive }) : dateName }}
        </UButton>
        <template #content>
          <UCalendar v-model="dateRange" range class="p-2" />
        </template>
      </UPopover>
      <UButton
        v-if="dateActive"
        data-test="filter-recorded-date-clear"
        color="neutral"
        variant="solid"
        size="xs"
        icon="i-lucide-x"
        :aria-label="t('shell.library.filters.clear', { filter: dateName })"
        class="me-1 rounded-full"
        :ui="{ leadingIcon: 'size-3' }"
        @click="dateRange = undefined"
      />
    </div>

    <UButton
      data-test="open-columns-dialog"
      color="neutral"
      variant="ghost"
      icon="i-lucide-columns-3"
      :aria-label="t('library.columnsDialog.open')"
      class="ms-auto size-8 justify-center text-muted"
      @click="emit('open-columns-dialog')"
    />
  </div>
</template>
