<script setup lang="ts">
import { isPreviewLimit, PREVIEW_MB, type PreviewLimits, type PreviewLimitsChange, type PreviewStorage } from '#core/client'

// Previews section of Settings (pcsontos/issue-tracker#277, Paper "Beállítások — Előhallgatás
// szakasz"): how long and how much the server keeps, 0 for no limit, and what is stored now. A limit
// saves on Enter / blur; the server answers with a number instead when it would delete Previews.
// The switch "delete after generating" (#278) saves at once.
const { t, locale } = useI18n()
const { track } = useSettingsSaveStatus()

type Field = keyof PreviewLimits
const FIELDS = [
  { key: 'maxDays', name: 'days' },
  { key: 'maxMb', name: 'mb' },
] as const

/** As the server has it; the fields are usable once it is known. */
const storage = ref<PreviewStorage | null>(null)
const loadFailed = ref(false)
const drafts = reactive<Record<Field, string>>({ maxDays: '0', maxMb: '0' })
const invalid = reactive<Record<Field, boolean>>({ maxDays: false, maxMb: false })

const deleteGenerated = ref(false)

const load = () => $fetch<PreviewStorage>('/api/settings/previews')
onMounted(async () => {
  try {
    const loaded = await load()
    drafts.maxDays = String(loaded.maxDays)
    drafts.maxMb = String(loaded.maxMb)
    deleteGenerated.value = loaded.deleteGenerated
    storage.value = loaded
  } catch {
    loadFailed.value = true
  }
})

const storedNow = computed(() => {
  if (!storage.value) return ''
  const { count, bytes } = storage.value
  const mb = bytes / PREVIEW_MB
  const size = new Intl.NumberFormat(locale.value, { maximumFractionDigits: mb < 10 ? 2 : 0 }).format(mb)
  return t('shell.settings.previews.stored', { count, size }, count)
})

// One change at a time, its question included: a second one waits for the answer.
let last = Promise.resolve()
function commit(field: Field) {
  const draft = drafts[field].trim()
  const value = draft === '' ? NaN : Number(draft)
  invalid[field] = !isPreviewLimit(value)
  if (invalid[field]) return
  drafts[field] = String(value)
  last = last.then(() => save(field, value))
}

async function save(field: Field, value: number) {
  // Enter and the blur after it both land here; so does a value that was changed again while waiting.
  if (value === storage.value?.[field] || drafts[field] !== String(value)) return
  const put = (confirmed: boolean) => track(() => $fetch<PreviewLimitsChange>(
    '/api/settings/previews',
    { method: 'PUT', body: { [field]: value, confirmed } },
  ))
  try {
    let answer = await put(false)
    if (answer.toDelete && await agrees(answer.toDelete)) answer = await put(true)
    storage.value = answer
  } catch {
    // The indicator shows it. Some Previews may be deleted already: show what is left, if it can be read.
    storage.value = await load().catch(() => storage.value)
  }
  // Refused or not saved: the old value comes back, unless a newer one has been typed.
  if (drafts[field] === String(value)) drafts[field] = String(storage.value?.[field])
}

let switched = 0
function saveSwitch(next: boolean) {
  const change = ++switched
  deleteGenerated.value = next
  last = last.then(async () => {
    try {
      storage.value = await track(() => $fetch<PreviewLimitsChange>(
        '/api/settings/previews',
        { method: 'PUT', body: { deleteGenerated: next } },
      ))
    } catch {
      // The indicator shows it.
    }
    // Show what is saved, unless a newer change is waiting.
    if (change === switched) deleteGenerated.value = storage.value?.deleteGenerated ?? false
  })
}

// The question before deleting; `toDelete` keeps its number while the dialog closes.
const toDelete = ref(0)
const asking = ref(false)
let decide = (_agreed: boolean) => {}
function agrees(count: number) {
  toDelete.value = count
  asking.value = true
  return new Promise<boolean>((resolve) => { decide = resolve })
}
function answerWith(agreed: boolean) {
  asking.value = false
  decide(agreed)
}
</script>

<template>
  <div class="flex flex-col rounded-2xl border border-default bg-default">
    <div class="flex flex-col gap-4 border-b border-default px-4 py-5 sm:px-6">
      <!-- The error stands under the description, not under the narrow field (Paper): the field's
           container is `contents`, so its parts are cells of the row's own grid. -->
      <UFormField
        v-for="{ key, name } in FIELDS"
        :key="key"
        :description="t(`shell.settings.previews.${name}.hint`)"
        :error="invalid[key] && t('shell.settings.previews.invalid')"
        :ui="{
          root: 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4',
          label: 'leading-[18px] font-semibold text-highlighted',
          description: 'mt-1 text-[13px] leading-[18px]',
          container: 'contents',
          error: 'col-start-1 row-start-2 mt-1 text-[13px] leading-[18px]',
        }"
      >
        <template #label>
          {{ t(`shell.settings.previews.${name}.label`) }}
          <span class="sr-only">({{ t(`shell.settings.previews.${name}.unit`) }})</span>
        </template>
        <UInput
          v-model="drafts[key]"
          :data-test="`preview-limit-${name}`"
          inputmode="numeric"
          autocomplete="off"
          size="lg"
          :disabled="!storage"
          :ui="{ base: 'h-10 pe-12 font-mono', trailing: 'pointer-events-none text-[13px] text-muted' }"
          class="col-start-2 row-span-2 row-start-1 w-24 sm:w-36"
          @keydown.enter.prevent="commit(key)"
          @blur="commit(key)"
        >
          <template #trailing><span aria-hidden="true">{{ t(`shell.settings.previews.${name}.unit`) }}</span></template>
        </UInput>
        <template v-if="invalid[key]" #error="{ error }"><span role="alert">{{ error }}</span></template>
      </UFormField>
      <p class="flex items-center gap-2 text-[13px] leading-[18px] text-muted">
        <UIcon name="i-lucide-info" class="size-3.5 shrink-0" />
        {{ t('shell.settings.previews.zeroHint') }}
      </p>
    </div>
    <div class="flex items-center justify-between gap-6 border-b border-default px-4 py-5 sm:px-6">
      <div class="flex flex-col gap-1">
        <span id="delete-generated-label" class="text-sm leading-[18px] font-semibold text-highlighted">
          {{ t('shell.settings.previews.deleteGenerated.label') }}
        </span>
        <span id="delete-generated-hint" class="text-[13px] leading-[18px] text-muted">
          {{ t('shell.settings.previews.deleteGenerated.hint') }}
        </span>
      </div>
      <USwitch
        :model-value="deleteGenerated"
        :disabled="!storage"
        aria-labelledby="delete-generated-label"
        aria-describedby="delete-generated-hint"
        @update:model-value="saveSwitch"
      />
    </div>
    <div class="flex items-center justify-between gap-6 px-4 py-4 sm:px-6 text-[13px] leading-4">
      <span class="text-muted">{{ t('shell.settings.previews.storedLabel') }}</span>
      <span v-if="storage" data-test="previews-stored" class="font-semibold text-highlighted">{{ storedNow }}</span>
      <p v-else-if="loadFailed" role="alert" class="text-error">{{ t('shell.settings.previews.loadError') }}</p>
    </div>

    <ConfirmDialog
      :open="asking"
      :title="t('shell.settings.previews.confirm.title', toDelete)"
      :message="t('shell.settings.previews.confirm.message')"
      :confirm-label="t('shell.settings.previews.confirm.confirm')"
      :cancel-label="t('shell.settings.previews.confirm.cancel')"
      icon="i-lucide-trash-2"
      tone="error"
      @confirm="answerWith(true)"
      @cancel="answerWith(false)"
    />
  </div>
</template>
