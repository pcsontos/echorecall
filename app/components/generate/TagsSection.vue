<script setup lang="ts">
import type { Metadata } from '#core/client'
import { parseDate, type CalendarDate } from '@internationalized/date'
import type { MetadataFieldId, MetadataFieldPref } from '../../composables/useViewPreferences'

// Tags section (#121, Paper "Generálás" › Metadata): the Tags every new Queue item
// carries, pre-filled from the Defaults by the page. Only the visible fields render, in
// the order the Visible fields dialog set; "Fields" opens that dialog. Controlled via
// v-model: every edit emits a fresh Metadata, and clearing a field drops its key.
// `editing` (#234): they are the Tags of the Queue item loaded into the Composer.
const props = defineProps<{ fields: MetadataFieldPref[]; editing?: boolean }>()
const emit = defineEmits<{ configure: [] }>()
const model = defineModel<Metadata>({ required: true })
const { t } = useI18n()
const titleId = useId()

type ScalarId = 'artist' | 'album' | 'genre' | 'comment'
const SCALAR_IDS = new Set<MetadataFieldId>(['artist', 'album', 'genre', 'comment'])
const isScalar = (id: MetadataFieldId): id is ScalarId => SCALAR_IDS.has(id)

function setScalar(key: ScalarId, value: string) {
  model.value = { ...model.value, [key]: value === '' ? undefined : value }
}

// Recording date: stored as `YYYY-MM-DD` and shown that way (Paper); an unparseable
// legacy value reads as "no date" until a day is picked.
const recordedDate = computed<CalendarDate | undefined>({
  get: () => {
    const value = model.value.recordedAt
    if (!value) return undefined
    try {
      return parseDate(value)
    } catch {
      return undefined
    }
  },
  set: (value) => {
    model.value = { ...model.value, recordedAt: value ? value.toString() : undefined }
  },
})

const calendarOpen = useOpenState()

// Languages (multi-value, ID3 TLAN): UInputTags, Enter adds a code, ✕ removes one.
const languages = computed<string[]>({
  get: () => model.value.languages ?? [],
  set: (value) => {
    model.value = { ...model.value, languages: value.length ? value : undefined }
  },
})

// Custom fields ("+ Custom text field" → TXXX, "+ Custom URL" → WXXX): each click adds
// an empty row. Rows are a local draft; only rows with both a name and a value become
// Tags, so a half-filled row never reaches a Queue item. When the Tags change from
// outside (the Defaults arrive), the rows are re-seeded from them, and rows still being
// filled in are kept.
type CustomKey = 'customText' | 'customUrl'
type CustomEntry<K extends CustomKey> = NonNullable<Metadata[K]>[number]
interface CustomRow { description: string; value: string }
const isComplete = (r: CustomRow) => r.description.trim() !== '' && r.value.trim() !== ''
function customRows<K extends CustomKey>(
  key: K,
  toRow: (entry: CustomEntry<K>) => CustomRow,
  fromRow: (row: CustomRow) => CustomEntry<K>,
) {
  const rows = ref<CustomRow[]>([])
  const complete = () =>
    rows.value.filter(isComplete).map((r) => ({ description: r.description.trim(), value: r.value.trim() }))
  const stored = (): CustomRow[] => ((model.value[key] ?? []) as CustomEntry<K>[]).map(toRow)
  function commit() {
    const entries = complete().map(fromRow)
    model.value = { ...model.value, [key]: entries.length ? entries : undefined }
  }
  watch(
    () => JSON.stringify(stored()),
    (json) => {
      if (json !== JSON.stringify(complete())) rows.value = [...stored(), ...rows.value.filter((r) => !isComplete(r))]
    },
    { immediate: true },
  )
  return {
    rows,
    add: () => { rows.value = [...rows.value, { description: '', value: '' }] },
    update: (index: number, field: keyof CustomRow, value: string) => {
      rows.value = rows.value.map((r, i) => (i === index ? { ...r, [field]: value } : r))
      commit()
    },
    remove: (index: number) => {
      rows.value = rows.value.filter((_, i) => i !== index)
      commit()
    },
  }
}

// The two custom kinds share one template; each kind keeps its data-test prefix.
const CUSTOM = {
  customText: {
    test: 'text',
    valueLabel: 'generate.metadata.value',
    type: 'text',
    addLabel: 'shell.generate.tags.addCustomText',
    rows: customRows(
      'customText',
      (e) => ({ description: e.description, value: e.value }),
      (r) => ({ description: r.description, value: r.value }),
    ),
  },
  customUrl: {
    test: 'url',
    valueLabel: 'generate.metadata.url',
    type: 'url',
    addLabel: 'shell.generate.tags.addCustomUrl',
    rows: customRows(
      'customUrl',
      (e) => ({ description: e.description, value: e.url }),
      (r) => ({ description: r.description, url: r.value }),
    ),
  },
} as const
const isCustom = (id: MetadataFieldId): id is CustomKey => id in CUSTOM

const visible = computed(() => props.fields.filter((f) => f.visible).map((f) => f.id))
const gridFields = computed(() => visible.value.filter((id) => !isCustom(id)))
// Custom fields always sit below the grid (Paper), in the order the dialog set.
const customFields = computed(() => visible.value.filter(isCustom).map((id) => ({ id, ...CUSTOM[id] })))
const hasCustomRows = computed(() => customFields.value.some((c) => c.rows.rows.value.length > 0))

// Languages and Comment take half the row (Paper: two per row); the rest a quarter.
const WIDE = new Set<MetadataFieldId>(['languages', 'comment'])

const labelUi = { label: 'text-[13px] text-muted' }
const inputUi = { base: 'h-10 rounded-[6px] px-3 text-sm md:text-sm' }
</script>

<template>
  <section data-test="tags" class="@container flex flex-col gap-4.5" :aria-labelledby="titleId">
    <header class="flex items-center gap-2.5">
      <h2 :id="titleId" class="text-[15px] leading-4.5 font-semibold text-highlighted">{{ t('shell.generate.tags.title') }}</h2>
      <p class="min-w-0 truncate text-[13px] text-muted">{{ t(`shell.generate.tags.${editing ? 'hintEditing' : 'hint'}`) }}</p>
      <UButton
        data-test="metadata-configure-fields"
        color="neutral"
        variant="ghost"
        size="xs"
        icon="i-lucide-sliders-horizontal"
        class="ms-auto text-[13px] font-medium text-muted"
        @click="emit('configure')"
      >
        {{ t('shell.generate.tags.fields') }}
      </UButton>
    </header>

    <!-- Four per row once the section is wide enough (Paper: 708px), else two. -->
    <div class="grid grid-cols-2 gap-3 @xl:grid-cols-4">
      <div v-for="id in gridFields" :key="id" :class="WIDE.has(id) ? 'col-span-2' : ''">
        <UFormField v-if="isScalar(id)" :label="t(`generate.metadata.${id}`)" :ui="labelUi">
          <UInput
            :model-value="model[id] ?? ''"
            :data-test="`meta-${id}`"
            class="w-full"
            :ui="inputUi"
            @update:model-value="(v: string | number) => setScalar(id, String(v))"
          />
        </UFormField>

        <UFormField v-else-if="id === 'recordedAt'" :label="t('generate.metadata.recordedAt')" :ui="labelUi">
          <UPopover v-model:open="calendarOpen">
            <UButton
              data-test="meta-recordedAt-trigger"
              color="neutral"
              variant="outline"
              trailing-icon="i-lucide-calendar"
              class="h-10 w-full justify-between rounded-[6px] bg-default px-3 font-mono text-[13px] font-normal"
              :class="recordedDate ? 'text-highlighted' : 'text-dimmed'"
              :label="recordedDate ? recordedDate.toString() : t('generate.metadata.recordedAtPlaceholder')"
              :ui="{ label: 'truncate', trailingIcon: 'size-3.75 text-muted' }"
            />
            <template #content>
              <div class="flex flex-col gap-2 p-2">
                <UCalendar v-model="recordedDate" data-test="meta-recordedAt-calendar" />
                <div class="flex justify-end">
                  <UButton data-test="meta-recordedAt-clear" color="neutral" variant="ghost" size="xs" @click="recordedDate = undefined">
                    {{ t('generate.metadata.recordedAtClear') }}
                  </UButton>
                </div>
              </div>
            </template>
          </UPopover>
        </UFormField>

        <UFormField v-else-if="id === 'languages'" :label="t('generate.metadata.languages')" :ui="labelUi">
          <UInputTags
            v-model="languages"
            data-test="meta-language-input"
            :placeholder="t('shell.generate.tags.languagePlaceholder')"
            class="w-full"
            :ui="{
              root: 'min-h-10 rounded-[6px] px-1.5 py-1.5',
              item: 'h-6.5 rounded-[4px] bg-muted ps-2 pe-1.5 font-mono text-xs font-normal text-highlighted ring-0',
              input: 'px-1 text-sm',
            }"
          >
            <template #item-text="{ item }">
              <span data-test="meta-language-chip" class="font-mono text-xs font-normal">{{ item }}</span>
            </template>
            <template #item-delete="{ item }">
              <!-- The delete button is UInputTags' own; the visually hidden text names it. -->
              <span data-test="meta-language-remove" class="flex">
                <UIcon name="i-lucide-x" class="size-2.5 text-muted" />
                <span class="sr-only">{{ t('generate.metadata.removeLanguage') }}: {{ item }}</span>
              </span>
            </template>
          </UInputTags>
        </UFormField>
      </div>
    </div>

    <ul v-if="hasCustomRows" class="flex flex-col gap-3">
      <template v-for="custom in customFields" :key="custom.id">
        <li
          v-for="(row, i) in custom.rows.rows.value"
          :key="`${custom.id}-${i}`"
          :data-test="`meta-${custom.test}-entry`"
          class="flex items-center gap-3"
        >
          <UInput
            :model-value="row.description"
            :data-test="`meta-${custom.test}-desc`"
            :placeholder="t('generate.metadata.description')"
            :aria-label="`${t(`generate.metadata.${custom.id}`)}: ${t('generate.metadata.description')}`"
            class="w-48 shrink-0"
            :ui="inputUi"
            @update:model-value="(v: string | number) => custom.rows.update(i, 'description', String(v))"
          />
          <UInput
            :model-value="row.value"
            :data-test="`meta-${custom.test}-value`"
            :type="custom.type"
            :placeholder="t(custom.valueLabel)"
            :aria-label="`${t(`generate.metadata.${custom.id}`)}: ${t(custom.valueLabel)}`"
            class="min-w-0 flex-1"
            :ui="inputUi"
            @update:model-value="(v: string | number) => custom.rows.update(i, 'value', String(v))"
          />
          <UButton
            :data-test="`meta-${custom.test}-remove`"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-x"
            :aria-label="t('generate.metadata.remove')"
            class="text-muted"
            @click="custom.rows.remove(i)"
          />
        </li>
      </template>
    </ul>

    <div v-if="customFields.length" class="flex items-center gap-5">
      <UButton
        v-for="custom in customFields"
        :key="custom.id"
        :data-test="`meta-${custom.test}-add`"
        color="neutral"
        variant="link"
        icon="i-lucide-plus"
        class="p-0 text-[13px] font-medium text-highlighted"
        @click="custom.rows.add"
      >
        {{ t(custom.addLabel) }}
      </UButton>
    </div>
  </section>
</template>
