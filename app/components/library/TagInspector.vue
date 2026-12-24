<script setup lang="ts">
import type { Metadata } from '#core/client'
import type { LibraryItem } from '../../composables/useLibrary'
import type { TagDraft } from '../../composables/useTagDrafts'
import type { InspectorFieldId, InspectorFieldPref } from '../../composables/useViewPreferences'
import { recordingTitle } from '../../utils/recordingTitle'
import { splitFilename } from '../../utils/splitFilename'

// Tags inspector (#132 read-only, #133 editing; Paper "Könyvtár" › Inspector). Shows
// the active Recording's title, filename + extension and its Tags as editable fields, in
// the order and visibility the Visible fields dialog sets. Edits mutate the page's staged
// `draft` in place (the page's useTagDrafts buffer), so they survive switching Recordings;
// a field that differs from the saved `base` gets an accent dot next to its label. The
// footer counts the Recordings with unsaved edits and offers Discard / Save (⌘S on the page).
// The header's trash icon (#135) asks the page to delete the active Recording.
const props = defineProps<{
  item: LibraryItem | null
  hasPrev: boolean
  hasNext: boolean
  /** Field order + visibility (useViewPreferences.inspectorFields). */
  fields: InspectorFieldPref[]
  /** The saved values under the active draft (drives the edited-field markers). */
  base: TagDraft | null
  /** Whether the active Recording has unsaved edits. */
  dirty: boolean
  /** How many Recordings have unsaved edits (the footer count). */
  dirtyCount: number
  saving: boolean
  /** Why the last Save failed, shown in the footer (null when it did not fail). */
  saveError: string | null
  /** Whether a Re-read would let the failed Save through (the file changed outside EchoRecall). */
  offerReread: boolean
  /** Whether the saved Tags changed under the unsaved edits. */
  savedTagsChanged: boolean
  /** The edited Tags whose own saved value changed: Save would overwrite it, so it is shown. */
  conflicts: (keyof Metadata)[]
}>()
// The page's staged editable view for the active Recording. Only nested fields are
// written, so the page's buffer (the same object) stays the single source of truth.
const draft = defineModel<TagDraft | null>('draft', { default: null })
const emit = defineEmits<{ prev: []; next: []; save: []; discard: []; reread: []; delete: []; 'open-fields-dialog': [] }>()

const { t } = useI18n()
const toast = useToast()

// After a Re-read its button is gone: the page moves the focus on to Save, the next step, or
// to the inspector itself when nothing is left to save.
const saveButton = ref<{ $el?: HTMLElement } | null>(null)
const root = ref<HTMLElement | null>(null)
defineExpose({ focusSave: () => (props.dirty ? saveButton.value?.$el : root.value)?.focus() })

// The header shows the Title being edited, and the filename split into base + extension.
const title = computed(() =>
  props.item ? recordingTitle({ filename: props.item.filename, metadata: draft.value?.metadata ?? props.item.metadata }) : '',
)
const filenameParts = computed(() => splitFilename(props.item?.filename ?? ''))

// --- Renaming (the pencil): edits the staged filename base; the extension never changes.
// Enter (or leaving the field) stages a valid name, Escape leaves it as it was. The server
// slugs the name on Save and can still refuse it (the footer then says why).
const renaming = ref(false)
const nameInput = ref('')
const nameError = ref<string | null>(null)
const filenameBase = computed(() => draft.value?.filenameBase ?? filenameParts.value.base)
const filenameEdited = computed(() => !!draft.value && !!props.base && draft.value.filenameBase !== props.base.filenameBase)
function startRename() {
  nameInput.value = filenameBase.value
  nameError.value = null
  renaming.value = true
}
function stopRename() {
  renaming.value = false
  nameError.value = null
}
function commitRename() {
  if (!renaming.value) return
  const name = nameInput.value.trim()
  if (!name) {
    nameError.value = t('shell.library.inspector.filenameEmpty')
    return
  }
  if (draft.value) draft.value.filenameBase = name
  stopRename()
}
// ⌘S / Ctrl+S in the field stages the name first, so the page's ⌘S (the event bubbles on to
// it) saves it too; an empty name shows its reason and the event stops here: no Save.
function onRenameSaveKey(event: KeyboardEvent) {
  if (event.altKey || event.key.toLowerCase() !== 's') return
  commitRename()
  if (renaming.value) {
    event.preventDefault()
    event.stopPropagation()
  }
}
// Leaving the field keeps a valid name and quietly drops an empty one.
function onRenameBlur() {
  if (nameInput.value.trim()) commitRename()
  else stopRename()
}
watch(() => props.item?.id, stopRename)

// --- Copying the Source text (pcsontos/issue-tracker#201). The browser offers the clipboard
// only on HTTPS or localhost, and may still refuse; both end in the same error toast. Not
// VueUse's useClipboard: its legacy fallback reports success even when nothing was copied.
async function copySourceText() {
  if (!props.item) return
  try {
    await navigator.clipboard.writeText(props.item.text)
    toast.add({ title: t('shell.library.inspector.copied'), color: 'success', icon: 'i-lucide-check' })
  } catch {
    toast.add({
      title: t('shell.library.inspector.copyFailed'),
      description: t('shell.library.inspector.copyFailedHint'),
      color: 'error',
      icon: 'i-lucide-circle-alert',
    })
  }
}

type FieldKind = 'text' | 'textarea' | 'integer' | 'language'
type TagFieldId = Exclude<InspectorFieldId, 'sourceText'>
interface FieldDef {
  /** i18n key under `library.inspector.fields` (the Notes tag `text` is keyed `notes`). */
  labelKey: string
  kind: FieldKind
  /** Backing Metadata key. */
  metaKey: keyof Metadata
  /** A short value: two short fields in a row share it (Paper pairs them). */
  short?: boolean
  mono?: boolean
}
const FIELD_DEFS: Record<TagFieldId, FieldDef> = {
  text: { labelKey: 'notes', kind: 'textarea', metaKey: 'notes' },
  title: { labelKey: 'title', kind: 'text', metaKey: 'title' },
  artist: { labelKey: 'artist', kind: 'text', metaKey: 'artist' },
  album: { labelKey: 'album', kind: 'text', metaKey: 'album' },
  comment: { labelKey: 'comment', kind: 'text', metaKey: 'comment' },
  date: { labelKey: 'date', kind: 'text', metaKey: 'recordedAt', short: true, mono: true },
  track: { labelKey: 'track', kind: 'text', metaKey: 'track', short: true },
  genre: { labelKey: 'genre', kind: 'text', metaKey: 'genre', short: true },
  encodedBy: { labelKey: 'encodedBy', kind: 'text', metaKey: 'encodedBy' },
  language: { labelKey: 'language', kind: 'language', metaKey: 'languages', short: true },
  albumArtist: { labelKey: 'albumArtist', kind: 'text', metaKey: 'albumArtist' },
  composer: { labelKey: 'composer', kind: 'text', metaKey: 'composer' },
  bpm: { labelKey: 'bpm', kind: 'integer', metaKey: 'bpm', short: true },
  rating: { labelKey: 'rating', kind: 'integer', metaKey: 'rating', short: true },
}
type Field = FieldDef & { id: TagFieldId }
/** One inspector row: the source text block, or one or two (short) Tags fields. */
type Row = { kind: 'source' } | { kind: 'fields'; fields: Field[] }

/** The visible fields in preference order, two consecutive short fields sharing a row. */
const rows = computed<Row[]>(() => {
  const result: Row[] = []
  for (const pref of props.fields) {
    if (!pref.visible) continue
    if (pref.id === 'sourceText') {
      result.push({ kind: 'source' })
      continue
    }
    const field = { id: pref.id, ...FIELD_DEFS[pref.id] }
    const last = result.at(-1)
    if (field.short && last?.kind === 'fields' && last.fields.length === 1 && last.fields[0]!.short) last.fields.push(field)
    else result.push({ kind: 'fields', fields: [field] })
  }
  return result
})

/** data-test suffix per field (lowercased: encodedBy → encodedby). */
const testId = (id: string) => `field-${id.toLowerCase()}`

/** Whether a field's staged value differs from its saved value. */
function edited(key: keyof Metadata): boolean {
  if (!draft.value || !props.base) return false
  return JSON.stringify(draft.value.metadata[key] ?? null) !== JSON.stringify(props.base.metadata[key] ?? null)
}

// --- Field get/set: every edit reassigns draft.metadata so the page's dirty check fires;
// clearing a field drops the Tag.
function fieldValue(f: FieldDef, metadata = draft.value?.metadata): string {
  const v = metadata?.[f.metaKey]
  if (v == null) return ''
  return Array.isArray(v) ? v.join(', ') : String(v)
}
const conflictLines = computed(() =>
  Object.values(FIELD_DEFS)
    .filter((f) => props.conflicts.includes(f.metaKey))
    .map((f) => ({
      key: f.metaKey,
      label: t(`library.inspector.fields.${f.labelKey}`),
      value: fieldValue(f, props.base?.metadata ?? {}) || t('shell.library.inspector.savedEmpty'),
    })),
)
function setMeta(key: keyof Metadata, next: unknown) {
  if (!draft.value) return
  draft.value.metadata = { ...draft.value.metadata, [key]: next }
}
function onInput(f: Field, raw: unknown) {
  const text = String(raw ?? '')
  if (f.kind === 'language') {
    const list = text.split(',').map((s) => s.trim()).filter(Boolean)
    setMeta(f.metaKey, list.length ? list : undefined)
  } else if (f.kind === 'integer') {
    const n = parseInt(text, 10)
    setMeta(f.metaKey, Number.isFinite(n) ? (f.id === 'rating' ? Math.max(0, Math.min(5, n)) : Math.max(0, n)) : undefined)
  } else {
    setMeta(f.metaKey, text === '' ? undefined : text)
  }
}
</script>

<template>
  <aside
    ref="root"
    tabindex="-1"
    data-test="tag-inspector"
    :aria-label="t('shell.library.inspector.title')"
    class="flex w-[400px] shrink-0 flex-col border-l border-default bg-default outline-none"
  >
    <header class="flex flex-col gap-3.5 border-b border-default px-6 pt-7 pb-5">
      <div class="flex items-center justify-between">
        <p class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">
          {{ t('shell.library.inspector.title') }}
        </p>
        <div class="flex gap-1">
          <UButton
            v-if="item"
            data-test="delete-item"
            color="error"
            variant="outline"
            size="xs"
            icon="i-lucide-trash-2"
            class="size-7 justify-center ring-default"
            :aria-label="t('shell.library.delete.button')"
            @click="emit('delete')"
          />
          <UButton
            data-test="inspector-fields-gear"
            color="neutral"
            variant="outline"
            size="xs"
            icon="i-lucide-settings-2"
            class="size-7 justify-center"
            :aria-label="t('library.inspector.configureFields')"
            @click="emit('open-fields-dialog')"
          />
          <UButton
            data-test="tags-prev"
            color="neutral"
            variant="outline"
            size="xs"
            icon="i-lucide-chevron-up"
            class="size-7 justify-center"
            :aria-label="t('library.tags.prev')"
            :disabled="!hasPrev"
            @click="emit('prev')"
          />
          <UButton
            data-test="tags-next"
            color="neutral"
            variant="outline"
            size="xs"
            icon="i-lucide-chevron-down"
            class="size-7 justify-center"
            :aria-label="t('library.tags.next')"
            :disabled="!hasNext"
            @click="emit('next')"
          />
        </div>
      </div>
      <template v-if="item">
        <h2 data-test="inspector-title" class="text-lg leading-[26px] font-bold tracking-[-0.02em] text-highlighted">
          {{ title }}
        </h2>
        <UFormField v-if="renaming" :error="nameError ?? false" :ui="{ error: 'text-xs' }">
          <UInput
            v-model="nameInput"
            data-test="edit-filename"
            autofocus
            size="sm"
            class="w-full"
            :aria-label="t('library.inspector.fields.name')"
            :ui="{ base: 'font-mono text-xs md:text-xs' }"
            @keydown.enter.prevent="commitRename"
            @keydown.escape.prevent.stop="stopRename"
            @keydown.meta.exact="onRenameSaveKey"
            @keydown.ctrl.exact="onRenameSaveKey"
            @blur="onRenameBlur"
          >
            <template #trailing>
              <span class="font-mono text-xs text-dimmed">{{ filenameParts.ext }}</span>
            </template>
          </UInput>
          <template v-if="nameError" #error>
            <span data-test="filename-error" role="alert">{{ nameError }}</span>
          </template>
        </UFormField>
        <p v-else data-test="inspector-filename" class="flex min-w-0 items-center gap-2 font-mono text-xs">
          <span class="truncate text-muted">{{ filenameBase }}</span>
          <span data-test="filename-ext" class="text-dimmed">{{ filenameParts.ext }}</span>
          <!-- A bare dot, not a UChip: a UChip marks another element, this marks the filename. -->
          <span
            v-if="filenameEdited"
            data-test="filename-edited"
            class="size-1.5 shrink-0 rounded-full bg-primary"
            :title="t('shell.library.inspector.edited')"
          />
          <UButton
            data-test="rename-filename"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-pencil"
            class="-my-1 text-muted"
            :aria-label="t('shell.library.inspector.rename')"
            :disabled="saving"
            @click="startRename"
          />
        </p>
      </template>
    </header>

    <template v-if="item && draft">
      <div data-test="inspector-fields" class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
        <template v-for="(row, i) in rows" :key="i">
          <section v-if="row.kind === 'source'" class="flex flex-col gap-1.5 rounded-md bg-muted p-3.5">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-xs font-semibold tracking-[0.06em] text-muted uppercase">
                {{ t('shell.library.inspector.sourceText') }}
              </h3>
              <UButton
                data-test="copy-source-text"
                color="neutral"
                variant="outline"
                size="xs"
                icon="i-lucide-copy"
                class="h-[26px] font-semibold ring-default"
                :aria-label="t('shell.library.inspector.copyLabel')"
                @click="copySourceText"
              >
                {{ t('shell.library.inspector.copy') }}
              </UButton>
            </div>
            <p data-test="source-text" class="text-sm leading-[21px] whitespace-pre-line text-highlighted">{{ item.text }}</p>
          </section>
          <div v-else class="flex gap-2.5">
            <UFormField
              v-for="f in row.fields"
              :key="f.id"
              class="grow basis-0"
              :ui="{ label: 'flex items-center gap-1.5 text-sm font-medium text-muted' }"
            >
              <template #label>
                {{ t(`library.inspector.fields.${f.labelKey}`) }}
                <!-- A bare dot, not a UChip: a UChip marks another element, this marks the label. -->
                <span
                  v-if="edited(f.metaKey)"
                  :data-test="`${testId(f.id)}-edited`"
                  class="size-1.5 shrink-0 rounded-full bg-primary"
                  :title="t('shell.library.inspector.edited')"
                />
              </template>
              <UTextarea
                v-if="f.kind === 'textarea'"
                :data-test="testId(f.id)"
                :model-value="fieldValue(f)"
                :rows="2"
                autoresize
                :disabled="saving"
                size="lg"
                class="w-full"
                :ui="{ base: 'text-sm md:text-sm' }"
                @update:model-value="(v) => onInput(f, v)"
              />
              <UInput
                v-else
                :data-test="testId(f.id)"
                :model-value="fieldValue(f)"
                :inputmode="f.kind === 'integer' ? 'numeric' : undefined"
                :disabled="saving"
                size="lg"
                class="w-full"
                :ui="{ base: f.mono ? 'font-mono text-sm md:text-sm' : 'text-sm md:text-sm' }"
                @update:model-value="(v) => onInput(f, v)"
              />
            </UFormField>
          </div>
        </template>
      </div>

      <footer class="flex items-center gap-2.5 border-t border-default px-6 py-4">
        <div class="flex min-w-0 grow basis-0 flex-col items-start gap-0.5">
          <div v-if="saveError" data-test="inspector-save-error" role="alert" class="flex flex-col items-start gap-2 pb-1 text-sm font-medium text-error">
            <p>{{ saveError }}</p>
            <UButton
              v-if="offerReread"
              data-test="inspector-reread"
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-rotate-cw"
              :disabled="saving"
              @click="emit('reread')"
            >
              {{ t('shell.library.reread.open') }}
            </UButton>
          </div>
          <!-- The live region is always there, so the text appearing in it is announced. -->
          <div role="status">
            <p v-if="savedTagsChanged" data-test="inspector-saved-changed" class="text-sm text-muted">
              {{ t('shell.library.inspector.savedChanged') }}
            </p>
            <ul v-if="conflictLines.length" class="max-h-32 overflow-y-auto text-sm text-muted">
              <li v-for="c in conflictLines" :key="c.key" data-test="inspector-conflict" class="break-words whitespace-pre-line">
                <span class="font-medium text-highlighted">{{ c.label }}:</span> {{ c.value }}
              </li>
            </ul>
          </div>
          <p v-if="dirtyCount > 0" data-test="inspector-dirty" class="text-sm font-semibold text-highlighted">
            {{ t('shell.library.inspector.unsaved', dirtyCount) }}
          </p>
          <UButton
            v-if="dirty"
            data-test="inspector-discard"
            color="neutral"
            variant="link"
            size="xs"
            class="p-0 text-xs font-normal text-muted"
            @click="emit('discard')"
          >
            {{ t('shell.library.inspector.discard') }}
          </UButton>
        </div>
        <UButton
          ref="saveButton"
          data-test="inspector-save"
          color="neutral"
          variant="solid"
          class="h-10 rounded-[10px] px-4 font-semibold"
          :disabled="!dirty"
          :loading="saving"
          aria-keyshortcuts="Meta+S Control+S"
          @click="emit('save')"
        >
          {{ t('library.inspector.save') }}
          <span aria-hidden="true" class="flex opacity-60">
            <UKbd value="meta" variant="solid" :ui="{ base: 'bg-transparent px-0 font-mono text-xs font-normal text-inverted' }" />
            <UKbd value="S" variant="solid" :ui="{ base: 'bg-transparent px-0 font-mono text-xs font-normal text-inverted' }" />
          </span>
        </UButton>
      </footer>
    </template>
    <UEmpty
      v-else
      data-test="tags-empty"
      variant="naked"
      icon="i-lucide-tags"
      :description="t('shell.library.inspector.empty')"
      class="px-6 py-10"
    />
  </aside>
</template>
