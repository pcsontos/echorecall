<script setup lang="ts">
import {
  FORMATS,
  MAX_INPUT_LENGTH,
  OTHER_MODEL_PROVIDER,
  estimateItemCost,
  findWarnings,
  isValidIdentifier,
  modelProviderOf,
  takesReactions,
  takesTempo,
  validateItemText,
  type CatalogEntry,
  type Format,
  type GatewayRate,
  type Model,
  type TextRejection,
} from '#core/client'
import type { PreviewState } from '../../composables/usePreview'
import { formatUsdEstimate } from '../../utils/formatUsdEstimate'

// Composer (#120, Paper "Generálás" › Composer): the toolbar (Markup, Reactions), a large text area with the
// warnings about what may not be spoken as it looks, the character count and cost estimate,
// and the voice bar — Voice / Model / Format / Tempo pills,
// the Preview button (pcsontos/issue-tracker#261) and, on its own row, "Add to queue ⌘↵". Text is
// validated with validateItemText and emitted trimmed; the parent
// turns it into a Queue item. The voice bar's values are owned by the page.
const props = defineProps<{
  voiceId: string
  model: Model
  format: Format
  speed: number
  voices: ReadonlyArray<CatalogEntry>
  models: ReadonlyArray<CatalogEntry>
  rates?: Readonly<Record<string, GatewayRate>>
  /** A line for the warning list, e.g. why the voice was replaced on page load (#230). */
  voiceWarning?: string
  /**
   * Nothing to generate with (#238, #240): no Gateway address, no key, or no speech model. Voice,
   * Model and adding are disabled, Voice and Model show "–".
   */
  noGateway?: boolean
  /** The Gateway answered without the selected model (#241): kept, marked, with a warning. */
  modelWithdrawn?: boolean
  /** The Queue item being edited (#234); none while a new one is written. */
  editedId?: string
  /** Its number in the Queue. */
  editedPosition?: number
  /** The number of Queue items; with more than one, the header steps between them (pcsontos/issue-tracker#272). */
  itemCount?: number
  /** Whether the edited item has something for Save to store, or was just saved; neither when freshly loaded. */
  editStatus?: 'unsaved' | 'saved'
  /** The name of the Voice if the Model does not offer it (#234): kept, marked, with a warning. */
  unofferedVoice?: string
  /** Says that the text was restored with `instructions`, which are not shown (pcsontos/issue-tracker#281). */
  instructionsNote?: string
  previewState: PreviewState
  /** The Preview of exactly this text is being made: adding waits, so that the item gets it. */
  previewAwaited?: boolean
  /** No new Preview can be made now; a finished one still plays. */
  previewBlocked?: boolean
  /** Why the last Preview could not be made; empty when there is nothing to say. */
  previewError?: string
}>()
const emit = defineEmits<{
  add: [text: string]
  save: [text: string]
  cancel: []
  /** Load the previous (-1) or the next (1) Queue item. */
  step: [delta: -1 | 1]
  /** The Preview button was pressed; to generate, only with a text that can be. */
  preview: []
  'update:voiceId': [value: string]
  'update:model': [value: Model]
  'update:format': [value: Format]
  'update:speed': [value: number]
}>()
const { t } = useI18n()

const text = defineModel<string>('text', { required: true })
const editing = computed(() => props.editedId !== undefined)
const editLabel = computed(() => t('shell.generate.composer.edit.title', { position: props.editedPosition }))
const error = ref<TextRejection | null>(null)
// A restored text never was the refused one.
watch(text, () => { error.value = null })
const errorMessage = computed(() => {
  return error.value === null ? '' : t(`generateNext.script.${error.value}`)
})

const estimate = computed(() => estimateItemCost(props.model, text.value, props.rates))
const costLabel = computed(() =>
  props.noGateway ? '≈ –' : estimate.value === 'unavailable' ? t('generateNext.cost.unavailable') : `≈ ${formatUsdEstimate(estimate.value.amountUsd)}`,
)

const warnings = computed(() => findWarnings(text.value, props))

function retained(items: ReadonlyArray<CatalogEntry>, current: string, label = t('generateNext.settings.retained', { id: current })): CatalogEntry[] {
  if (!current || items.some((i) => i.id === current)) return [...items]
  return [...items, { id: current, label, source: 'retained' }]
}
const voiceItems = computed(() => retained(props.voices, props.voiceId, props.unofferedVoice))
// #241: a withdrawn model stays selectable in its own group, below the offered ones.
const modelItems = computed(() => props.modelWithdrawn
  ? [[...props.models], [{ id: props.model, label: props.model, source: 'retained' as const }]]
  : retained(props.models, props.model))
// #229: any valid voice id can be typed in, so a voice that no list knows can be tried. Not offered
// for a listed voice's id or name in other case: "Coral" would not be the voice coral.
const voiceOpen = useOpenState()
const voiceSearch = ref('')
const typedVoice = computed(() => voiceSearch.value.trim())
const canUseTypedVoice = computed(() => {
  const typed = typedVoice.value.toLowerCase()
  return isValidIdentifier(typedVoice.value)
    && !voiceItems.value.some((v) => v.id.toLowerCase() === typed || v.label.toLowerCase() === typed)
})
function useTypedVoice() {
  if (!canUseTypedVoice.value) return
  emit('update:voiceId', typedVoice.value)
  voiceOpen.value = false
}
const modelOpen = useOpenState()
const formatOpen = useOpenState()
const formatItems = FORMATS.map((f) => ({ id: f.id, label: f.ext.toUpperCase() }))

const voiceLabel = computed(() => props.noGateway ? '–' : voiceItems.value.find((v) => v.id === props.voiceId)?.label ?? props.voiceId)
const modelLabel = computed(() => props.noGateway ? '–' : props.model)
// A model the Gateway does not list has no provider to name: the pill says "Model" (#241).
const providerLabel = computed(() => {
  const entry = props.models.find((m) => m.id === props.model)
  if (!entry) return t('generateNext.settings.model')
  const provider = modelProviderOf(entry)
  if (provider === OTHER_MODEL_PROVIDER) return t('generateNext.settings.providerOther')
  return provider === 'openai' ? 'OpenAI' : provider
})
const formatLabel = computed(() => formatItems.find((f) => f.id === props.format)?.label ?? props.format)

/** Check the text: gives it as it can be generated, or shows why it cannot be. */
function checkText(): string | undefined {
  const result = validateItemText(text.value)
  error.value = result.ok ? null : result.reason
  return result.ok ? result.text : undefined
}

const PREVIEW_ICONS: Record<PreviewState, string> = {
  generate: 'i-lucide-audio-lines',
  loading: 'i-lucide-loader-circle',
  play: 'i-lucide-play',
  stop: 'i-lucide-square',
}
const previewLabel = computed(() => t(`shell.generate.composer.preview.${props.previewState}`))
/** Dark, as in "Recently generated": the audio is there. */
const previewReady = computed(() => props.previewState === 'play' || props.previewState === 'stop')
function onPreview() {
  if (props.previewState === 'loading') return
  if (props.previewState === 'generate' && checkText() === undefined) return
  emit('preview')
}

function submit(event: 'add' | 'save') {
  if (event === 'add' && (props.noGateway || props.previewAwaited)) return
  if (event === 'save' && props.editStatus !== 'unsaved') return
  const valid = checkText()
  if (valid === undefined) return
  if (event === 'save') emit('save', valid)
  else emit('add', valid)
  // While editing, the text is the item's: the page keeps it, or puts it away.
  if (!editing.value) text.value = ''
}
/** What ⌘↵ and the main button do. */
const onSubmit = () => submit(editing.value ? 'save' : 'add')

// ⌘↵ (macOS) / Ctrl+↵ adds or saves; a plain Enter still inserts a newline.
function onKeydown(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey) {
    event.preventDefault()
    onSubmit()
  }
}

const textarea = useTemplateRef('textarea')
function focusTextEnd() {
  const el = textarea.value?.textareaRef
  if (!editing.value || !el) return
  el.focus()
  el.setSelectionRange(el.value.length, el.value.length)
}
onMounted(focusTextEnd)

const STEPS = [
  { name: 'previous', delta: -1, icon: 'i-lucide-arrow-left' },
  { name: 'next', delta: 1, icon: 'i-lucide-arrow-right' },
] as const
const canStep = (delta: -1 | 1) => {
  const target = (props.editedPosition ?? 0) + delta
  return target >= 1 && target <= (props.itemCount ?? 0)
}
const editStrip = useTemplateRef('editStrip')
// Another item was loaded: a menu or an error never carries over. The focus stays on a pressed
// arrow, where the next Enter steps on; in the text it would write a line break.
watch(() => props.editedId, () => {
  error.value = null
  voiceOpen.value = modelOpen.value = formatOpen.value = false
  if (!editStrip.value?.contains(document.activeElement)) focusTextEnd()
}, { flush: 'post' })
/** Insert text at the cursor (after a selection, which is kept) and go back to the text. */
function insertAtCursor(inserted: string) {
  const el = textarea.value?.textareaRef
  if (!el) return
  // ponytail: setRangeText is not on the browser's undo stack; execCommand('insertText') would be.
  el.setRangeText(inserted, el.selectionEnd, el.selectionEnd, 'end')
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.focus()
}

const wrappers = computed(() => [
  { tag: 'slow', icon: 'i-lucide-chevrons-left', disabled: !takesTempo(props.model) },
  { tag: 'fast', icon: 'i-lucide-chevrons-right', disabled: !takesTempo(props.model) },
  { tag: 'spell', icon: 'i-lucide-spell-check', disabled: false },
])

/** Put a pair of tags around the selection, which is kept; without one the cursor lands between them. */
function wrapSelection(tag: string) {
  const el = textarea.value?.textareaRef
  if (!el) return
  const { selectionStart: start, selectionEnd: end } = el
  const opening = `[${tag}]`
  el.setRangeText(`${opening}${el.value.slice(start, end)}[/${tag}]`, start, end)
  el.setSelectionRange(start + opening.length, end + opening.length)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.focus()
}

const tool = 'h-8 gap-1.5 px-2.5 text-sm font-medium text-highlighted'

const warnedPill = 'bg-(--er-accent-soft) ring ring-inset ring-primary hover:bg-(--er-accent-soft)'
const pill = 'h-9 rounded-full bg-muted px-3 text-[13px] ring-0 hover:bg-accented/60'
</script>

<template>
  <section
    data-test="composer"
    :class="[
      'flex flex-col rounded-2xl border bg-default shadow-[0_1px_2px_rgb(14_27_44/0.04)]',
      editing ? 'border-inverted' : 'border-default',
    ]"
  >
    <!-- The arrows and the close button keep their places whatever the texts beside them say. On a narrow
         page the status goes below the title; on a narrower one the buttons go below both. -->
    <div
      v-if="editing"
      ref="editStrip"
      data-test="edit-strip"
      class="@container shrink-0 rounded-t-[15px] border-b border-default bg-muted"
    >
      <div class="flex flex-col gap-2 py-2 ps-6 pe-3 @lg:h-12 @lg:flex-row @lg:items-center @lg:gap-2.5 @lg:py-0">
        <div class="flex min-w-0 grow items-center gap-2.5">
          <UIcon name="i-lucide-pencil" class="size-4 shrink-0 text-highlighted" />
          <div class="flex min-w-0 grow items-center justify-between gap-x-2.5 @lg:flex-col @lg:items-start @min-[40rem]:flex-row @min-[40rem]:items-center">
            <p data-test="edit-title" aria-live="polite" class="max-w-full truncate text-sm leading-4.5 font-semibold text-highlighted">{{ editLabel }}</p>
            <div data-test="edit-status" class="shrink-0 text-[13px] leading-4 whitespace-nowrap @min-[40rem]:pe-1.5">
              <span v-if="editStatus === 'unsaved'" class="text-muted">{{ t('shell.generate.composer.edit.unsaved') }}</span>
              <!-- Always on the page, so that a save is announced. -->
              <span role="status">
                <span v-if="editStatus === 'saved'" class="flex items-center gap-1.5 font-medium text-success">
                  <UIcon name="i-lucide-check" class="size-3.5 shrink-0" />{{ t('shell.generate.composer.edit.saved') }}
                </span>
              </span>
            </div>
          </div>
        </div>
        <div class="flex shrink-0 items-center justify-end gap-2.5">
          <template v-if="itemCount !== undefined && itemCount > 1">
            <div class="flex items-center gap-1">
              <template v-for="{ name, delta, icon } in STEPS" :key="name">
                <span v-if="name === 'next'" data-test="edit-position" class="min-w-16 text-center font-mono text-xs text-muted">
                  <span class="font-semibold text-highlighted">{{ editedPosition }}</span> / {{ itemCount }}
                </span>
                <!-- aria-disabled, not disabled: that would drop the keyboard focus at the end of the Queue. -->
                <UTooltip :text="t(`shell.generate.composer.edit.${name}`)">
                  <UButton
                    :data-test="`edit-${name}`"
                    color="neutral"
                    variant="outline"
                    :icon="icon"
                    :aria-label="t(`shell.generate.composer.edit.${name}`)"
                    :aria-disabled="!canStep(delta) || undefined"
                    class="size-8 justify-center ring-default not-aria-disabled:hover:bg-default not-aria-disabled:hover:ring-inverted aria-disabled:bg-transparent aria-disabled:text-dimmed"
                    :ui="{ leadingIcon: 'size-4' }"
                    @click="canStep(delta) && emit('step', delta)"
                  />
                </UTooltip>
              </template>
            </div>
            <USeparator orientation="vertical" class="h-5" />
          </template>
          <UButton
            data-test="edit-cancel"
            color="neutral"
            variant="ghost"
            :label="t(`shell.generate.composer.edit.${editStatus === 'unsaved' ? 'cancel' : 'close'}`)"
            class="h-8 min-w-20 justify-center px-3 text-[13px] font-medium text-highlighted"
            @click="emit('cancel')"
          />
        </div>
      </div>
    </div>
    <!-- One of its own for each loaded item, so that Undo never brings back the text of another one. -->
    <div :key="editedId" class="contents">
      <div data-test="composer-toolbar" class="flex items-center justify-between border-b border-default px-3 py-2">
        <div class="flex flex-wrap items-center">
          <UButton
            data-test="insert-pause"
            color="neutral"
            variant="ghost"
            icon="i-lucide-pause"
            :label="t('shell.generate.composer.pause')"
            :class="tool"
            :ui="{ leadingIcon: 'size-3.5' }"
            @click="insertAtCursor('[pause 1s]')"
          />
          <!-- aria-disabled, not disabled: the button must take hover and focus to show the reason. -->
          <UTooltip
            v-for="{ tag, icon, disabled } in wrappers"
            :key="tag"
            :disabled="!disabled"
            :text="t('shell.generate.composer.tempo.disabled')"
            :ui="{ content: 'h-auto max-w-70 py-2', text: 'whitespace-normal' }"
          >
            <UButton
              :data-test="`wrap-${tag}`"
              color="neutral"
              variant="ghost"
              :icon="icon"
              :label="t(`shell.generate.composer.${tag}`)"
              :aria-disabled="disabled || undefined"
              :class="[tool, disabled && 'cursor-not-allowed opacity-50 hover:bg-transparent']"
              :ui="{ leadingIcon: 'size-3.5' }"
              @click="disabled || wrapSelection(tag)"
            />
          </UTooltip>
          <USeparator orientation="vertical" class="mx-1.5 h-5" />
          <ReactionsMenu :model="model" @insert="insertAtCursor" />
        </div>
        <span aria-hidden="true" class="font-mono text-xs text-muted">
          {{ t(`shell.generate.composer.reactions.${takesReactions(model) ? 'hint' : 'hintDisabled'}`) }}
        </span>
      </div>
      <div class="flex min-h-49 flex-col justify-between gap-3 px-6 pt-6 pb-5">
        <div>
          <UFormField :error="errorMessage || undefined" :ui="{ error: 'mt-3 text-sm' }">
            <UTextarea
              ref="textarea"
              v-model="text"
              data-test="add-text-input"
              variant="none"
              :rows="3"
              autoresize
              :maxrows="16"
              :placeholder="t('generateNext.script.placeholder')"
              :aria-label="editing ? `${editLabel}: ${t('shell.generate.composer.label')}` : t('shell.generate.composer.label')"
              class="w-full"
              :ui="{ base: 'min-h-24 resize-none -mx-2 -my-1 w-[calc(100%+1rem)] rounded-lg px-2 py-1 text-[19px] md:text-[19px] leading-[30px] tracking-[-0.005em] text-highlighted placeholder:text-dimmed' }"
              @keydown.enter="onKeydown"
            />
            <template v-if="error" #error>
              <span data-test="add-text-error" role="alert">{{ errorMessage }}</span>
            </template>
          </UFormField>
          <!-- Always on the page, so a new warning is announced, and only that one. Native list: @nuxt/ui
               has none, and an UAlert for each warning would be a stack of boxes. -->
          <div data-test="markup-warnings" aria-live="polite">
            <ul v-if="warnings.length > 0 || previewError || voiceWarning || unofferedVoice || modelWithdrawn || instructionsNote" class="mt-3 flex flex-col gap-1.5 text-[13px] leading-[18px] text-highlighted">
              <li v-if="previewError" data-test="preview-error" class="flex items-start gap-2">
                <UIcon name="i-lucide-circle-alert" class="mt-0.5 size-3.5 shrink-0 text-error" />
                <span class="min-w-0 wrap-anywhere">
                  {{ t('shell.generate.composer.warnings.previewFailed') }} <span class="font-mono text-xs">{{ previewError }}</span>
                </span>
              </li>
              <li v-if="modelWithdrawn" data-test="model-warning" class="flex items-start gap-2">
                <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0 text-primary" />
                <span class="min-w-0 wrap-anywhere">
                  <span class="font-mono text-xs">{{ model }}</span> – {{ t('shell.generate.composer.warnings.modelWithdrawn') }}
                </span>
              </li>
              <li v-if="voiceWarning" data-test="voice-warning" class="flex items-start gap-2">
                <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0 text-primary" />
                <span>{{ voiceWarning }}</span>
              </li>
              <li v-if="unofferedVoice" data-test="voice-not-offered" class="flex items-start gap-2">
                <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0 text-primary" />
                <span class="min-w-0 wrap-anywhere">{{ t(`shell.generate.composer.warnings.${editing ? 'voiceNotOffered' : 'voiceNotOfferedText'}`, { voice: voiceLabel }) }}</span>
              </li>
              <li v-if="instructionsNote" data-test="instructions-note" class="flex items-start gap-2">
                <UIcon name="i-lucide-info" class="mt-0.5 size-3.5 shrink-0 text-muted" />
                <span>{{ instructionsNote }}</span>
              </li>
              <li
                v-for="warning in warnings"
                :key="warning.kind === 'narrator' ? warning.kind : warning.marker"
                data-test="markup-warning"
                class="flex items-start gap-2"
              >
                <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0 text-primary" />
                <span v-if="warning.kind === 'narrator'">{{ t('shell.generate.composer.warnings.narrator', { voice: voiceLabel }) }}</span>
                <span v-else class="min-w-0 wrap-anywhere">
                  <span class="font-mono text-xs">{{ warning.marker }}</span> – {{ t(`shell.generate.composer.warnings.${warning.kind}`) }}
                </span>
              </li>
            </ul>
          </div>
        </div>
        <div class="flex items-end justify-end gap-3 font-mono text-xs">
          <span data-test="script-charcount" class="text-highlighted">{{ text.length }} / {{ MAX_INPUT_LENGTH }}</span>
          <span data-test="composer-cost" class="text-muted">{{ costLabel }}</span>
        </div>
      </div>

      <div data-test="voice-bar" class="flex flex-wrap items-center gap-x-2 gap-y-3 border-t border-default px-4 py-3">
        <USelectMenu
          v-model:open="voiceOpen"
          v-model:search-term="voiceSearch"
          data-test="voice"
          :aria-label="`${t('generateNext.settings.voice')}: ${voiceLabel}`"
          :model-value="voiceId"
          value-key="id"
          label-key="label"
          :items="voiceItems"
          :filter-fields="['label', 'id']"
          :search-input="{ placeholder: t('shell.generate.composer.voiceSearch') }"
          :create-item="canUseTypedVoice ? 'always' : false"
          :disabled="noGateway"
          :class="[pill, unofferedVoice && warnedPill]"
          :ui="{ trailingIcon: 'size-3' }"
          @update:model-value="(v: string) => emit('update:voiceId', v)"
          @create="useTypedVoice"
        >
          <span class="text-muted">{{ t('generateNext.settings.voice') }}</span>
          <span class="font-semibold text-highlighted">{{ voiceLabel }}</span>
          <template #create-item-label>
            {{ t('shell.generate.composer.voiceUse', { id: typedVoice }) }}
          </template>
        </USelectMenu>
        <USelectMenu
          v-model:open="modelOpen"
          data-test="model"
          :aria-label="`${t('generateNext.settings.model')}: ${modelLabel}`"
          :model-value="model"
          value-key="id"
          label-key="label"
          :items="modelItems"
          :search-input="false"
          :disabled="noGateway"
          :class="[pill, modelWithdrawn && warnedPill]"
          :ui="{ trailingIcon: 'size-3', content: 'min-w-75' }"
          :content="{ align: 'start' }"
          @update:model-value="(v: Model) => emit('update:model', v)"
        >
          <span class="text-muted">{{ noGateway ? t('generateNext.settings.model') : providerLabel }}</span>
          <span class="font-mono text-xs font-medium text-highlighted">{{ modelLabel }}</span>
          <template #item-label="{ item }">
            <span class="font-mono text-[13px]">{{ item.label }}</span>{{ ' ' }}
            <span v-if="item.source === 'retained' && modelWithdrawn" class="ms-1 text-[13px] text-muted">
              {{ t('generateNext.settings.withdrawn') }}
            </span>
          </template>
        </USelectMenu>
        <USelectMenu
          v-model:open="formatOpen"
          data-test="format"
          :aria-label="`${t('generateNext.settings.format')}: ${formatLabel}`"
          :model-value="format"
          value-key="id"
          label-key="label"
          :items="formatItems"
          :search-input="false"
          :class="pill"
          :ui="{ trailingIcon: 'size-3' }"
          @update:model-value="(v: Format) => emit('update:format', v)"
        >
          <span class="font-semibold text-highlighted">{{ formatLabel }}</span>
        </USelectMenu>
        <TempoPill :speed="speed" :model="model" :editing="editing" @update:speed="(v: number) => emit('update:speed', v)" />
        <UTooltip :text="previewLabel">
          <!-- aria-disabled while loading, not disabled: that would drop the keyboard focus. -->
          <UButton
            data-test="voice-preview"
            data-keeps-list-open
            :disabled="previewBlocked && previewState === 'generate'"
            :aria-disabled="previewState === 'loading' || undefined"
            color="neutral"
            :variant="previewReady ? 'solid' : 'outline'"
            :aria-label="previewLabel"
            :class="['size-9 justify-center rounded-full', previewState === 'loading' && 'cursor-default']"
            @click="onPreview"
          >
            <!-- As an SVG: Lucide has outlines only, and an icon drawn as a mask cannot be filled. -->
            <UIcon
              :name="PREVIEW_ICONS[previewState]"
              :mode="previewReady ? 'svg' : undefined"
              :class="[
                previewReady ? 'size-3.5 [&_*]:fill-current' : 'size-4 text-primary',
                previewState === 'loading' && 'animate-spin',
              ]"
            />
          </UButton>
        </UTooltip>
        <slot name="beside-preview" :cost="costLabel" :valid="validateItemText(text).ok" />
        <!-- Save takes the free space; on a narrow page the two wrap and each fills its row. -->
        <div v-if="editing" class="flex w-full flex-wrap gap-2">
          <!-- aria-disabled, not disabled: that would drop the keyboard focus after a save. -->
          <UButton
            data-test="edit-save"
            color="neutral"
            :aria-disabled="editStatus !== 'unsaved' || undefined"
            class="h-10 grow-999 justify-center gap-2.5 rounded-[10px] px-4 text-sm font-semibold aria-disabled:opacity-50"
            @click="onSubmit"
          >
            {{ t('shell.generate.composer.edit.save') }}
            <span aria-hidden="true" class="flex">
              <UKbd value="meta" variant="solid" :ui="{ base: 'bg-transparent px-0 font-mono text-xs font-normal text-inverted/75' }" />
              <UKbd value="enter" variant="solid" :ui="{ base: 'bg-transparent px-0 font-mono text-xs font-normal text-inverted/75' }" />
            </span>
          </UButton>
          <!-- Here and below, aria-disabled while waiting: the button must take hover and focus to show the reason. -->
          <UTooltip :disabled="!previewAwaited" :text="t('shell.generate.composer.preview.loading')">
            <UButton
              data-test="edit-add-new"
              color="neutral"
              variant="outline"
              :disabled="noGateway"
              :aria-disabled="previewAwaited || undefined"
              :label="t('shell.generate.composer.edit.addNew')"
              class="h-10 grow justify-center rounded-[10px] px-4 text-sm font-semibold ring-inverted aria-disabled:opacity-50"
              @click="submit('add')"
            />
          </UTooltip>
        </div>
        <UTooltip v-else :disabled="!previewAwaited" :text="t('shell.generate.composer.preview.loading')">
          <UButton
            data-test="add-text-submit"
            color="neutral"
            variant="outline"
            block
            :disabled="noGateway"
            :aria-disabled="previewAwaited || undefined"
            class="h-10 gap-2.5 rounded-[10px] px-4 text-sm font-semibold ring-inverted aria-disabled:opacity-50"
            @click="onSubmit"
          >
            {{ t('generateNext.script.add') }}
            <span aria-hidden="true" class="flex">
              <UKbd value="meta" variant="solid" :ui="{ base: 'bg-transparent px-0 font-mono text-xs font-normal text-muted' }" />
              <UKbd value="enter" variant="solid" :ui="{ base: 'bg-transparent px-0 font-mono text-xs font-normal text-muted' }" />
            </span>
          </UButton>
        </UTooltip>
      </div>
    </div>
  </section>
</template>
