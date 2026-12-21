<script setup lang="ts">
// Defaults section of Settings (#148, Paper "Section — Alapértékek" card): the Voice /
// Model / Format defaults and the default Tags for new Queue items, with "Reset all
// defaults". Nothing has a Save button: a select saves on choice, a text field on blur or
// Enter, a language chip on add / remove; each save drives the shared "Saved
// automatically" indicator through `trackSave`. The requests go through
// useGenerationDefaults and useDefaultTags, so Languages still save as a CSV string.
//
// Precedence stays the Generate page's: the last-used Voice / Model / Format wins over
// these defaults; the default Tags always prefill.
import { FORMATS, isValidIdentifier, voicesForModel, type Format, type Model } from '#core/client'
import type { DefaultTagsForm } from '../../composables/useDefaultTags'
import type { GenerationDefaultField } from '../../composables/useGenerationDefaults'

const { t } = useI18n()
const tags = useDefaultTags()
const gen = useGenerationDefaults()
const { catalog, loaded: catalogLoaded, loadCatalog, isWithdrawn } = useSpeechCatalog()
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
// #231: a default voice goes with a default model, so the menu offers that model's voices
// (its Gateway list, else the built-in ones) and stays shut while no model is chosen. A voice
// saved earlier without a model is still shown, through withSaved.
const voiceItems = computed(() =>
  withSaved(voicesForModel(catalog.value, gen.values.model).map((v) => ({ id: v.id, label: v.label })), gen.values.voiceId),
)
// Any valid voice id can be typed in, as on Generate (#229).
const voiceOpen = ref(false)
const voiceSearch = ref('')
const typedVoice = computed(() => voiceSearch.value.trim())
const canUseTypedVoice = computed(() => {
  const typed = typedVoice.value.toLowerCase()
  return isValidIdentifier(typedVoice.value)
    && !voiceItems.value.some((v) => v.id.toLowerCase() === typed || v.label.toLowerCase() === typed)
})
function useTypedVoice() {
  if (!canUseTypedVoice.value) return
  void chooseGen('voiceId', typedVoice.value)
  voiceOpen.value = false
}
// #241: a saved model the Gateway no longer offers stays, marked, in its own group, as on Generate.
const modelWithdrawn = computed(() => isWithdrawn(gen.values.model))
const modelItems = computed(() => {
  const offered = catalog.value.models.map((m) => ({ id: m.id, label: m.label }))
  return modelWithdrawn.value
    ? [[noneItem.value, ...offered], [{ id: gen.values.model, label: gen.values.model }]]
    : withSaved(offered, gen.values.model)
})
/** Why the menu offers no model (#242); nothing while the models load or there are some. */
const modelHint = computed(() => {
  if (!catalogLoaded.value || catalog.value.models.length > 0) return undefined
  const code = catalog.value.catalogError
  const reason = !code ? 'noModel'
    : code === 'NO_BASE_URL' ? 'noAddress'
      : code === 'NO_KEY' ? 'noKey'
        : code === 'UNAUTHORIZED' ? 'refused' : 'unreachable'
  return t(`shell.settings.defaults.modelHint.${reason}`)
})
/** Ask the Gateway again; the model menu is shut meanwhile, as on the first load. */
function reloadModels() {
  catalogLoaded.value = false
  void loadCatalog()
}
defineExpose({ reloadModels })
const formatItems = computed(() =>
  withSaved(FORMATS.map((f) => ({ id: f.id, label: f.ext.toUpperCase() })), gen.values.format),
)

// A choice that fails to save is put back to the saved value, so the select never shows
// an unsaved default and the same choice can be tried again.
// A new model takes its voice along in the same save (#231).
async function chooseGen(field: GenerationDefaultField, picked: string) {
  const value = picked === NONE ? '' : picked
  if (!genReady.value || gen.values[field] === value) return
  setGen(field, value)
  const voice = field === 'model' ? voiceToKeepWith(value) : undefined
  if (voice !== undefined) setGen('voiceId', voice)
  if (await saveGen(() => gen.save())) return
  if (gen.values[field] === value) setGen(field, gen.saved.value[field] ?? '')
  if (voice !== undefined && gen.values.voiceId === voice) setGen('voiceId', gen.saved.value.voiceId ?? '')
}
/**
 * The default voice to keep with a newly chosen default model: none without a model; else the
 * current one if the model offers it, otherwise the first voice it offers. With the Gateway
 * unreachable the voice is kept, as on Generate. While the lists load, the model menu is shut:
 * Settings has no later step that would set a pair saved then right.
 */
function voiceToKeepWith(model: string): string {
  const current = gen.values.voiceId
  if (!model) return ''
  if (!current || !catalogLoaded.value || catalog.value.catalogError) return current
  const offered = voicesForModel(catalog.value, model)
  return offered.some((v) => v.id === current) ? current : (offered[0]?.id ?? current)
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
const fieldUi = { root: 'gap-1.5', label: 'text-sm leading-4 font-medium text-muted', container: 'mt-0', help: 'mt-1.5 text-xs leading-4 text-muted' }
</script>

<template>
  <div class="flex flex-col gap-5 rounded-lg border border-default bg-default p-6">
    <!-- Voice -->
    <h3 id="defaults-voice" :class="groupHeading">{{ t('shell.settings.defaults.voiceGroup') }}</h3>
    <div class="flex gap-3" role="group" aria-labelledby="defaults-voice">
      <UFormField :label="t('settings.generationDefaults.fields.voice')" :ui="fieldUi" class="min-w-0 flex-1">
        <USelectMenu
          v-model:open="voiceOpen"
          v-model:search-term="voiceSearch"
          data-test="gen-default-voice"
          :model-value="gen.values.voiceId || NONE"
          value-key="id"
          label-key="label"
          :items="voiceItems"
          :filter-fields="['label', 'id']"
          :search-input="{ placeholder: t('shell.generate.composer.voiceSearch') }"
          :create-item="canUseTypedVoice ? 'always' : false"
          :disabled="!genReady || !gen.values.model"
          size="lg"
          :ui="{ base: 'h-10' }"
          class="w-full"
          @update:model-value="(v: string) => chooseGen('voiceId', v)"
          @create="useTypedVoice"
        >
          <template #create-item-label>
            {{ t('shell.generate.composer.voiceUse', { id: typedVoice }) }}
          </template>
        </USelectMenu>
      </UFormField>
      <UFormField :label="t('settings.generationDefaults.fields.model')" :help="modelHint" :ui="fieldUi" class="min-w-0 flex-[1.4]">
        <USelectMenu
          data-test="gen-default-model"
          :model-value="gen.values.model || NONE"
          value-key="id"
          label-key="label"
          :items="modelItems"
          :search-input="false"
          :disabled="!genReady || !catalogLoaded"
          size="lg"
          class="w-full"
          :ui="{ base: [gen.values.model ? 'h-10 font-mono' : 'h-10', modelWithdrawn && 'ring-primary'] }"
          @update:model-value="(v: string) => chooseGen('model', v)"
        >
          <template v-if="modelWithdrawn" #default>
            {{ gen.values.model }}
            <span data-test="gen-default-model-gone" class="ms-2 font-sans text-muted">{{ t('generateNext.settings.withdrawn') }}</span>
          </template>
          <template #item-label="{ item }">
            {{ item.label }}
            <span v-if="modelWithdrawn && item.id === gen.values.model" class="ms-2 text-muted">{{ t('generateNext.settings.withdrawn') }}</span>
          </template>
        </USelectMenu>
        <template v-if="modelHint" #help>
          <span data-test="gen-default-model-hint">{{ modelHint }}</span>
        </template>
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
    <h3 id="defaults-tags" :class="groupHeading">{{ t('shell.settings.defaults.tagsGroup') }}</h3>
    <div class="flex flex-col gap-5" role="group" aria-labelledby="defaults-tags">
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

    <ConfirmDialog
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
