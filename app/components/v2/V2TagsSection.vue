<script setup lang="ts">
import type { Metadata } from '#core/client'
import { parseDate, type CalendarDate } from '@internationalized/date'
import type { MetadataFieldId, MetadataFieldPref } from '../../composables/useViewPreferences'

// v2 Tags section (#121, Paper "Generálás" › Metadata): the Tags every new Queue item
// carries, pre-filled from the Defaults by the page. Only the visible fields render, in
// the order the Visible fields dialog set; "Fields" opens that dialog. Controlled via
// v-model: every edit emits a fresh Metadata, and clearing a field drops its key.
const props = defineProps<{ fields: MetadataFieldPref[] }>()
const emit = defineEmits<{ configure: [] }>()
const model = defineModel<Metadata>({ required: true })
const { t } = useI18n()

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

// Languages (multi-value, ID3 TLAN): chips plus an inline input; Enter adds a code.
const newLanguage = ref('')
function addLanguage() {
  const value = newLanguage.value.trim()
  if (!value) return
  model.value = { ...model.value, languages: [...(model.value.languages ?? []), value] }
  newLanguage.value = ''
}
function removeLanguage(index: number) {
  const languages = (model.value.languages ?? []).filter((_, i) => i !== index)
  model.value = { ...model.value, languages: languages.length ? languages : undefined }
}

// Custom fields ("+ Custom text field" → TXXX, "+ Custom URL" → WXXX): each click adds
// an empty row. Rows are a local draft; only rows with both a name and a value become
// Tags, so a half-filled row never reaches a Queue item. When the Tags change from
// outside (the Defaults arrive), the rows are re-seeded from them.
type CustomKey = 'customText' | 'customUrl'
type CustomEntry<K extends CustomKey> = NonNullable<Metadata[K]>[number]
interface CustomRow { description: string; value: string }
function customRows<K extends CustomKey>(
  key: K,
  toRow: (entry: CustomEntry<K>) => CustomRow,
  fromRow: (row: CustomRow) => CustomEntry<K>,
) {
  const rows = ref<CustomRow[]>([])
  const complete = () =>
    rows.value
      .map((r) => ({ description: r.description.trim(), value: r.value.trim() }))
      .filter((r) => r.description !== '' && r.value !== '')
  const stored = (): CustomRow[] => ((model.value[key] ?? []) as CustomEntry<K>[]).map(toRow)
  function commit() {
    const entries = complete().map(fromRow)
    model.value = { ...model.value, [key]: entries.length ? entries : undefined }
  }
  watch(
    () => JSON.stringify(stored()),
    (json) => {
      if (json !== JSON.stringify(complete())) rows.value = stored()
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
const customText = customRows(
  'customText',
  (e) => ({ description: e.description, value: e.value }),
  (r) => ({ description: r.description, value: r.value }),
)
const customUrl = customRows(
  'customUrl',
  (e) => ({ description: e.description, value: e.url }),
  (r) => ({ description: r.description, url: r.value }),
)

const visible = computed(() => props.fields.filter((f) => f.visible).map((f) => f.id))
const gridFields = computed(() => visible.value.filter((id) => id !== 'customText' && id !== 'customUrl'))
// Languages and Comment take half the row (Paper: two per row); the rest a quarter.
const showCustomText = computed(() => visible.value.includes('customText'))
const showCustomUrl = computed(() => visible.value.includes('customUrl'))
const WIDE = new Set<MetadataFieldId>(['languages', 'comment'])

const inputUi = { base: 'h-10 rounded-[6px] px-3 text-sm md:text-sm' }
</script>

<template>
  <section data-test="v2-tags" class="@container flex flex-col gap-4.5" :aria-labelledby="'v2-tags-title'">
    <header class="flex items-center gap-2.5">
      <h2 id="v2-tags-title" class="text-[15px] leading-4.5 font-semibold text-highlighted">{{ t('shell.generate.tags.title') }}</h2>
      <p class="min-w-0 truncate text-[13px] text-muted">{{ t('shell.generate.tags.hint') }}</p>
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
        <UFormField v-if="isScalar(id)" :label="t(`generate.metadata.${id}`)" :ui="{ label: 'text-[13px] text-muted' }">
          <UInput
            :model-value="model[id] ?? ''"
            :data-test="`meta-${id}`"
            class="w-full"
            :ui="inputUi"
            @update:model-value="(v: string | number) => setScalar(id, String(v))"
          />
        </UFormField>

        <UFormField v-else-if="id === 'recordedAt'" :label="t('generate.metadata.recordedAt')" :ui="{ label: 'text-[13px] text-muted' }">
          <UPopover>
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

        <UFormField v-else-if="id === 'languages'" :label="t('generate.metadata.languages')" :ui="{ label: 'text-[13px] text-muted' }">
          <div class="flex h-10 items-center gap-1.5 rounded-[6px] bg-default px-1.5 ring ring-accented ring-inset focus-within:ring-2 focus-within:ring-primary">
            <UBadge
              v-for="(lang, i) in model.languages ?? []"
              :key="`${lang}-${i}`"
              data-test="meta-language-chip"
              color="neutral"
              variant="soft"
              class="h-6.5 shrink-0 gap-1.5 rounded-[4px] ps-2 pe-1.5 font-mono text-xs font-normal text-highlighted"
            >
              {{ lang }}
              <UButton
                data-test="meta-language-remove"
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                :aria-label="`${t('generate.metadata.removeLanguage')}: ${lang}`"
                class="p-0 text-muted"
                :ui="{ leadingIcon: 'size-2.5' }"
                @click="removeLanguage(i)"
              />
            </UBadge>
            <UInput
              v-model="newLanguage"
              data-test="meta-language-input"
              variant="none"
              :placeholder="t('shell.generate.tags.languagePlaceholder')"
              class="min-w-0 flex-1"
              :ui="{ base: 'px-1 text-sm md:text-sm' }"
              @keydown.enter.prevent="addLanguage"
            />
          </div>
        </UFormField>
      </div>
    </div>

    <ul v-if="(showCustomText && customText.rows.value.length) || (showCustomUrl && customUrl.rows.value.length)" class="flex flex-col gap-3">
      <template v-if="showCustomText">
        <li v-for="(row, i) in customText.rows.value" :key="`text-${i}`" data-test="meta-text-entry" class="flex items-center gap-3">
          <UInput
            :model-value="row.description"
            data-test="meta-text-desc"
            :placeholder="t('generate.metadata.description')"
            :aria-label="`${t('generate.metadata.customText')}: ${t('generate.metadata.description')}`"
            class="w-48 shrink-0"
            :ui="inputUi"
            @update:model-value="(v: string | number) => customText.update(i, 'description', String(v))"
          />
          <UInput
            :model-value="row.value"
            data-test="meta-text-value"
            :placeholder="t('generate.metadata.value')"
            :aria-label="`${t('generate.metadata.customText')}: ${t('generate.metadata.value')}`"
            class="min-w-0 flex-1"
            :ui="inputUi"
            @update:model-value="(v: string | number) => customText.update(i, 'value', String(v))"
          />
          <UButton
            data-test="meta-text-remove"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-x"
            :aria-label="t('generate.metadata.remove')"
            class="text-muted"
            @click="customText.remove(i)"
          />
        </li>
      </template>
      <template v-if="showCustomUrl">
        <li v-for="(row, i) in customUrl.rows.value" :key="`url-${i}`" data-test="meta-url-entry" class="flex items-center gap-3">
          <UInput
            :model-value="row.description"
            data-test="meta-url-desc"
            :placeholder="t('generate.metadata.description')"
            :aria-label="`${t('generate.metadata.customUrl')}: ${t('generate.metadata.description')}`"
            class="w-48 shrink-0"
            :ui="inputUi"
            @update:model-value="(v: string | number) => customUrl.update(i, 'description', String(v))"
          />
          <UInput
            :model-value="row.value"
            data-test="meta-url-value"
            type="url"
            :placeholder="t('generate.metadata.url')"
            :aria-label="`${t('generate.metadata.customUrl')}: ${t('generate.metadata.url')}`"
            class="min-w-0 flex-1"
            :ui="inputUi"
            @update:model-value="(v: string | number) => customUrl.update(i, 'value', String(v))"
          />
          <UButton
            data-test="meta-url-remove"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-x"
            :aria-label="t('generate.metadata.remove')"
            class="text-muted"
            @click="customUrl.remove(i)"
          />
        </li>
      </template>
    </ul>

    <div v-if="showCustomText || showCustomUrl" class="flex items-center gap-5">
      <UButton
        v-if="showCustomText"
        data-test="meta-text-add"
        color="neutral"
        variant="link"
        icon="i-lucide-plus"
        class="p-0 text-[13px] font-medium text-highlighted"
        @click="customText.add"
      >
        {{ t('shell.generate.tags.addCustomText') }}
      </UButton>
      <UButton
        v-if="showCustomUrl"
        data-test="meta-url-add"
        color="neutral"
        variant="link"
        icon="i-lucide-plus"
        class="p-0 text-[13px] font-medium text-highlighted"
        @click="customUrl.add"
      >
        {{ t('shell.generate.tags.addCustomUrl') }}
      </UButton>
    </div>
  </section>
</template>
