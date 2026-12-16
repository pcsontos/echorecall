<script setup lang="ts">
// Defaults section of v2 Settings (#148, Paper "Section — Alapértékek" card): the Voice /
// Model / Format defaults and the default Tags for new Queue items, with "Reset all
// defaults". Nothing has a Save button: a select saves on choice, a text field on blur or
// Enter, a language chip on add / remove; each save drives the shared "Saved
// automatically" indicator through `trackSave`. The requests are the old modal's
// (useGenerationDefaults, useDefaultTags), so Languages still save as a CSV string.
//
// Precedence stays the Generate page's: the last-used Voice / Model / Format wins over
// these defaults; the default Tags always prefill.
import { FORMATS, type Format, type Model } from '#core/client'
import type { DefaultTagsForm } from '../../composables/useDefaultTags'
import type { GenerationDefaultField } from '../../composables/useGenerationDefaults'

const { t } = useI18n()
const tags = useDefaultTags()
const gen = useGenerationDefaults()
const { catalog, loadCatalog } = useSpeechCatalog()
const { trackSave } = useSettingsSaveStatus()

// A group is editable only once its saved values have loaded: every save is a full
// replace, so one sent from the blank initial form would drop the untouched values.
const tagsReady = ref(false)
const genReady = ref(false)
onMounted(() => {
  void tags.load().then(() => (tagsReady.value = tags.error.value === null))
  void gen.load().then(() => (genReady.value = gen.error.value === null))
  void loadCatalog()
})

// One save at a time per group: each PUT carries the whole group, so a choice made while
// one runs goes out with the next (the composables keep such edits when a response
// lands). The composables' clear() also skips while a save runs, which this rules out.
function oneAtATime() {
  let last: Promise<boolean> = Promise.resolve(true)
  return (run: () => Promise<boolean>): Promise<boolean> => {
    const next = last.then(() => trackSave(run))
    last = next
    return next
  }
}
const saveTags = oneAtATime()
const saveGen = oneAtATime()

// ── Voice / Model / Format ─────────────────────────────────────────────────────────
// Each list starts with "No default": choosing it clears just that default. Its id is a
// sentinel, not '': reka-ui's Combobox does not open when an item's value is ''.
// A saved id the catalog no longer offers stays listed, so the select can still show it.
type Item = { id: string; label: string }
const NONE = '__none__'
const noneItem = computed<Item>(() => ({ id: NONE, label: t('shell.settings.defaults.none') }))
function withSaved(items: Item[], current: string): Item[] {
  const list = [noneItem.value, ...items]
  if (current && !items.some((i) => i.id === current)) list.push({ id: current, label: current })
  return list
}
const voiceItems = computed(() =>
  withSaved(catalog.value.voices.map((v) => ({ id: v.id, label: v.label })), gen.values.voiceId),
)
const modelItems = computed(() =>
  withSaved(catalog.value.models.map((m) => ({ id: m.id, label: m.label })), gen.values.model),
)
const formatItems = computed(() =>
  withSaved(FORMATS.map((f) => ({ id: f.id, label: f.ext.toUpperCase() })), gen.values.format),
)

// A choice that fails to save is put back to the saved value, so the select never shows
// an unsaved default and the same choice can be tried again.
async function chooseGen(field: GenerationDefaultField, picked: string) {
  const value = picked === NONE ? '' : picked
  if (!genReady.value || gen.values[field] === value) return
  setGen(field, value)
  if (!(await saveGen(() => gen.save())) && gen.values[field] === value) {
    setGen(field, gen.saved.value[field] ?? '')
  }
}
function setGen(field: GenerationDefaultField, value: string) {
  if (field === 'voiceId') gen.values.voiceId = value
  else if (field === 'model') gen.values.model = value as Model | ''
  else gen.values.format = value as Format | ''
}

// ── Tags ───────────────────────────────────────────────────────────────────────────

const splitCodes = (csv: string) => csv.split(',').map((c) => c.trim()).filter(Boolean)
// The Tags as they would be stored, to tell whether a commit changes anything.
function tagsKey(form: DefaultTagsForm): string {
  return JSON.stringify([form.artist, form.album, form.genre, form.comment].map((v) => v.trim())
    .concat(splitCodes(form.languages).join(',')))
}
const savedTagsKey = () => tagsKey({
  artist: tags.saved.value.artist ?? '',
  album: tags.saved.value.album ?? '',
  genre: tags.saved.value.genre ?? '',
  comment: tags.saved.value.comment ?? '',
  languages: (tags.saved.value.languages ?? []).join(','),
})
// The Tags last sent: still on the way, or refused by the server.
let sentTagsKey: string | null = null
let tagSavesRunning = 0

// Blur and Enter of a text field both land here, and so does a chip change (as Enter).
// Tags equal to the saved ones send nothing. Tags already sent are not sent again by a
// blur (Enter then blur sends once; a refused value is not resent just by leaving the
// field); Enter retries a refused value.
async function commitTags(via: 'enter' | 'blur') {
  if (!tagsReady.value) return
  const key = tagsKey(tags.values)
  if (key === savedTagsKey()) {
    sentTagsKey = null
    return
  }
  if (key === sentTagsKey && (via === 'blur' || tagSavesRunning > 0)) return
  sentTagsKey = key
  tagSavesRunning++
  const ok = await saveTags(() => tags.save())
  tagSavesRunning--
  if (ok && sentTagsKey === key) sentTagsKey = null
}

// Languages are chips here, but the form keeps the CSV string the endpoint reads.
const languages = computed<string[]>({
  get: () => splitCodes(tags.values.languages),
  set: (codes) => {
    if (!tagsReady.value) return
    tags.values.languages = codes.join(', ')
    void commitTags('enter')
  },
})

// ── Reset all defaults ─────────────────────────────────────────────────────────────
const hasAny = computed(() => tags.hasSaved.value || gen.hasSaved.value)
const resetOpen = ref(false)
async function confirmReset() {
  resetOpen.value = false
  await Promise.all([
    saveTags(async () => {
      await tags.clear()
      return tags.error.value === null
    }),
    saveGen(async () => {
      await gen.clear()
      return gen.error.value === null
    }),
  ])
}

const groupHeading = 'text-xs leading-4 font-semibold tracking-[0.08em] text-muted uppercase'
// Paper's fields are 40 px high; size lg alone is 36 px.
const fieldUi = { root: 'gap-1.5', label: 'text-sm leading-4 font-medium text-muted', container: 'mt-0' }
</script>

<template>
  <div class="flex flex-col gap-5 rounded-lg border border-default bg-default p-6">
    <!-- Voice -->
    <h3 id="v2-defaults-voice" :class="groupHeading">{{ t('shell.settings.defaults.voiceGroup') }}</h3>
    <div class="flex gap-3" role="group" aria-labelledby="v2-defaults-voice">
      <UFormField :label="t('settings.generationDefaults.fields.voice')" :ui="fieldUi" class="min-w-0 flex-1">
        <USelectMenu
          data-test="gen-default-voice"
          :model-value="gen.values.voiceId || NONE"
          value-key="id"
          label-key="label"
          :items="voiceItems"
          :search-input="false"
          :disabled="!genReady"
          size="lg"
          :ui="{ base: 'h-10' }"
          class="w-full"
          @update:model-value="(v: string) => chooseGen('voiceId', v)"
        />
      </UFormField>
      <UFormField :label="t('settings.generationDefaults.fields.model')" :ui="fieldUi" class="min-w-0 flex-[1.4]">
        <USelectMenu
          data-test="gen-default-model"
          :model-value="gen.values.model || NONE"
          value-key="id"
          label-key="label"
          :items="modelItems"
          :search-input="false"
          :disabled="!genReady"
          size="lg"
          class="w-full"
          :ui="{ base: gen.values.model ? 'h-10 font-mono' : 'h-10' }"
          @update:model-value="(v: string) => chooseGen('model', v)"
        />
      </UFormField>
      <UFormField :label="t('settings.generationDefaults.fields.format')" :ui="fieldUi" class="min-w-0 flex-[0.8]">
        <USelectMenu
          data-test="gen-default-format"
          :model-value="gen.values.format || NONE"
          value-key="id"
          label-key="label"
          :items="formatItems"
          :search-input="false"
          :disabled="!genReady"
          size="lg"
          :ui="{ base: 'h-10' }"
          class="w-full"
          @update:model-value="(v: string) => chooseGen('format', v)"
        />
      </UFormField>
    </div>
    <p v-if="gen.error.value" data-test="gen-default-error" role="alert" class="text-xs leading-4 text-error">
      {{ gen.error.value }}
    </p>

    <USeparator />

    <!-- Tags -->
    <h3 id="v2-defaults-tags" :class="groupHeading">{{ t('shell.settings.defaults.tagsGroup') }}</h3>
    <div class="flex flex-col gap-5" role="group" aria-labelledby="v2-defaults-tags">
      <div class="flex gap-3">
        <UFormField :label="t('settings.defaultTags.fields.artist')" :ui="fieldUi" class="min-w-0 flex-1">
          <UInput
            v-model="tags.values.artist"
            data-test="default-artist"
            :disabled="!tagsReady"
            size="lg"
            :ui="{ base: 'h-10' }"
            class="w-full"
            @keydown.enter.prevent="commitTags('enter')"
            @blur="commitTags('blur')"
          />
        </UFormField>
        <UFormField :label="t('settings.defaultTags.fields.album')" :ui="fieldUi" class="min-w-0 flex-[1.4]">
          <UInput
            v-model="tags.values.album"
            data-test="default-album"
            :disabled="!tagsReady"
            size="lg"
            :ui="{ base: 'h-10' }"
            class="w-full"
            @keydown.enter.prevent="commitTags('enter')"
            @blur="commitTags('blur')"
          />
        </UFormField>
        <UFormField :label="t('settings.defaultTags.fields.genre')" :ui="fieldUi" class="min-w-0 flex-[0.8]">
          <UInput
            v-model="tags.values.genre"
            data-test="default-genre"
            :disabled="!tagsReady"
            size="lg"
            :ui="{ base: 'h-10' }"
            class="w-full"
            @keydown.enter.prevent="commitTags('enter')"
            @blur="commitTags('blur')"
          />
        </UFormField>
      </div>
      <div class="flex gap-3">
        <UFormField :label="t('settings.defaultTags.fields.languages')" :ui="fieldUi" class="w-[202px] shrink-0">
          <!-- The input's narrow base width (w-10) keeps the typing spot on the chips' line, as
               in Paper; flex-1 still fills the rest. -->
          <UInputTags
            v-model="languages"
            data-test="default-languages"
            :disabled="!tagsReady"
            add-on-blur
            class="w-full"
            :ui="{
              root: 'min-h-10 rounded-[6px] px-1.5 py-1.5',
              item: 'h-6.5 rounded-[4px] bg-muted ps-2 pe-1.5 font-mono text-xs font-normal text-highlighted ring-0',
              input: 'w-10 min-w-0 px-1 text-sm',
            }"
          >
            <template #item-text="{ item }">
              <span data-test="default-language-chip" class="font-mono text-xs font-normal">{{ item }}</span>
            </template>
            <template #item-delete="{ item }">
              <!-- The delete button is UInputTags' own; the visually hidden text names it. -->
              <span data-test="default-language-remove" class="flex">
                <UIcon name="i-lucide-x" class="size-2.5 text-muted" />
                <span class="sr-only">{{ t('generate.metadata.removeLanguage') }}: {{ item }}</span>
              </span>
            </template>
          </UInputTags>
        </UFormField>
        <UFormField :label="t('settings.defaultTags.fields.comment')" :ui="fieldUi" class="min-w-0 flex-1">
          <UInput
            v-model="tags.values.comment"
            data-test="default-comment"
            :placeholder="t('shell.settings.defaults.none')"
            :disabled="!tagsReady"
            size="lg"
            :ui="{ base: 'h-10' }"
            class="w-full"
            @keydown.enter.prevent="commitTags('enter')"
            @blur="commitTags('blur')"
          />
        </UFormField>
      </div>
    </div>
    <p v-if="tags.error.value" data-test="default-error" role="alert" class="text-xs leading-4 text-error">
      {{ tags.error.value }}
    </p>

    <div class="flex justify-end">
      <UButton
        data-test="defaults-reset"
        color="neutral"
        variant="link"
        class="-mr-1.5 px-1.5 font-semibold text-muted"
        :disabled="!hasAny || !tagsReady || !genReady"
        @click="resetOpen = true"
      >
        {{ t('shell.settings.defaults.resetAll') }}
      </UButton>
    </div>

    <V2ConfirmDialog
      :open="resetOpen"
      :title="t('shell.settings.defaults.resetConfirm.title')"
      :message="t('shell.settings.defaults.resetConfirm.message')"
      :confirm-label="t('shell.settings.defaults.resetConfirm.confirm')"
      :cancel-label="t('shell.settings.defaults.resetConfirm.cancel')"
      icon="i-lucide-rotate-ccw"
      tone="error"
      @confirm="confirmReset"
      @cancel="resetOpen = false"
    />
  </div>
</template>
