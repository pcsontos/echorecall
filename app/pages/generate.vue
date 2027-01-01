<script setup lang="ts">
import { modelLacksVoice, voicesForModel, type BatchBaseInput, type BatchDocumentError, type Format, type Metadata, type Model, type ResolvedQueueInput } from '#core/client'
import { speechRequest } from '../composables/useGeneration'
import type { QueueItem } from '../composables/queueItem'
import { isPreviewOf, lookUpPreviews, type StoredPreview } from '../composables/storedPreviews'
import type { VoiceSettings } from '../composables/useQueue'
import type { FileError, QueueFileDocument } from '../composables/useQueueFile'
import { defaultMetadataFields, type MetadataFieldPref } from '../composables/useViewPreferences'

// The Generate screen (#115, at /generate since the cutover #152; #120 was the tracer
// bullet): the Composer on the left and the Queue panel on the right, wired to a
// page-owned useQueue. Tags, selection, running the Queue and Recently generated
// follow in #122–#125. The Tags section (#121)
// sits below the Composer: it starts from the Defaults, and only its visible fields
// (Visible fields dialog, persisted per device) reach new Queue items. #123 runs the
// generate target (selected items, else the Queue) behind the generation dialog, with the
// page inert meanwhile; a failed item stays queued with an inline Retry. #125 adds queue
// files (Save / Load queue, asking before a load replaces a non-empty Queue) and batch
// import (Import → preview → append the selected candidates).
const { t } = useI18n()

const { catalog, loaded: catalogLoaded, loadCatalog, isWithdrawn } = useSpeechCatalog()
const { metadataFields, setMetadataFields } = useViewPreferences()
const {
  items, voiceId, model, format, speed, metadata, queueCost, targetCost, checkedIds, nextItemId, generateTarget,
  addItem, saveItem, addEditedItem, applyVoiceBar, removeItem, reorder, editTags, setDefaults, toggleChecked, toggleAll, removeMany, clear,
  applyMetadataToPending, stampDerivedMetadata, serialize, loadDocument, appendImported, projectMetadata,
} = useQueue({
  visibleMetadataFields: () => metadataFields.value.filter((f) => f.visible).map((f) => f.id),
  gatewayRates: () => catalog.value.rates,
  onVoiceBarTaken: (taken) => settings.fillWhenResolved(taken),
})
const fieldsOpen = useOpenState()
// The field choice lives in localStorage, which the server cannot read: until the page is
// mounted, render the default field set the server rendered, or hydration keeps the
// server's fields and order.
const hydrated = ref(false)
const tagFields = computed(() =>
  hydrated.value ? metadataFields.value : defaultMetadataFields(),
)
const settings = useComposerSettings({ voiceId, model, format, speed, catalog })
// The Composer shows the voice settings, or those of the Queue item loaded into it (#234).
const unsentText = ref('')
const { draft, editedId, editedItem, position: editedPosition, changed: editChanged, saved: editSaved, start: startEdit, markSaved, end: endEdit, takeShownTags, result: editResult } = useItemEdit(items)
const shown = computed<VoiceSettings>(() => draft.value ?? {
  voiceId: voiceId.value, model: model.value, format: format.value, speed: speed.value,
})
const composerText = computed({
  get: () => draft.value?.text ?? unsentText.value,
  set: (text) => {
    if (draft.value) draft.value.text = text
    else unsentText.value = text
  },
})
/**
 * What the unsent text was restored with (pcsontos/issue-tracker#281), until it is added or another
 * Preview is restored: its `instructions`, and its Voice, which stays even if its Model does not offer it.
 */
const restored = shallowRef<Pick<StoredPreview, 'instructions' | 'voiceId' | 'model'>>()
const instructions = computed(() => (draft.value ?? restored.value)?.instructions)
/** They are not shown, so the Composer says they are there; not for an item that has them anyway. */
const instructionsNote = computed(() => {
  if (!instructions.value || (draft.value && instructions.value === editedItem.value?.instructions)) return undefined
  return t(`shell.generate.composer.warnings.${draft.value ? 'instructionsItem' : 'instructions'}`)
})
/** Take a voice setting chosen in the Composer; one chosen for a loaded item is not the last used. */
function choose<K extends keyof VoiceSettings>(field: K, next: VoiceSettings[K]) {
  if (draft.value) Object.assign(draft.value, { [field]: next })
  else settings.set(field, next)
}
// #228: the Voice menu offers the selected model's own voices, else the built-in ones.
const modelVoices = computed(() => voicesForModel(catalog.value, shown.value.model))
/** #230: a voice replaced on page load, shown as a warning line until the next voice or model choice. */
const replacedVoice = ref<{ voice: string; replacement: string } | null>(null)
const voiceLabel = (id: string) => catalog.value.voices.find((v) => v.id === id)?.label ?? id
const voiceWarning = computed(() => replacedVoice.value && !draft.value
  ? t('shell.generate.composer.warnings.voiceReplaced', {
      voice: voiceLabel(replacedVoice.value.voice), replacement: voiceLabel(replacedVoice.value.replacement),
    })
  : '')
/**
 * A new model whose list lacks the current voice gets the first voice of that list. Before the
 * Gateway's lists are in (still loading, or it could not be reached) the voice is kept.
 */
function chooseModel(next: Model) {
  if (!draft.value) replacedVoice.value = null
  choose('model', next)
  if (!catalogLoaded.value || catalog.value.catalogError) return
  const offered = modelVoices.value
  const first = offered[0]
  if (first && !offered.some((v) => v.id === shown.value.voiceId)) choose('voiceId', first.id)
}
function chooseVoice(next: string) {
  if (!draft.value) replacedVoice.value = null
  choose('voiceId', next)
}
/** The name of the shown Voice, if its Model does not offer it (#234, pcsontos/issue-tracker#281). */
const unofferedVoice = computed(() => {
  if (!draft.value && !settings.ready.value) return undefined
  const { voiceId: id, model: itsModel } = shown.value
  return modelLacksVoice(catalog.value, itsModel, id) ? voiceLabel(id) : undefined
})
/**
 * On page load, a known voice (built-in, or listed for another model) that the model's own list
 * lacks gives way to the list's first voice. A typed-in id, a model without a list, and an
 * unreachable Gateway keep the voice, as does a restored text, which has its audio. The replacement
 * becomes the last used voice; the saved defaults keep theirs.
 */
function reconcileVoice(bar: { voiceId: string; model: string }): string {
  if (restored.value?.voiceId === bar.voiceId && restored.value.model === bar.model) return bar.voiceId
  const first = catalog.value.voicesByModel[bar.model]?.[0]
  if (!first || !modelLacksVoice(catalog.value, bar.model, bar.voiceId)) return bar.voiceId
  if (!catalog.value.voices.some((v) => v.id === bar.voiceId)) return bar.voiceId
  replacedVoice.value = { voice: bar.voiceId, replacement: first.id }
  return first.id
}
/**
 * What the Gateway's answer means for Generate (#238, #240; Paper "Átjáró kötelező (#226)").
 * `blocked` names why nothing can be generated: no address, no key, or no model to generate with.
 * An unreachable Gateway or a refused key only warns while a model is selected.
 */
const gatewayNotice = computed(() => {
  if (!catalogLoaded.value || !settings.ready.value) return null
  const code = catalog.value.catalogError
  const noModel = !model.value
  if (code === 'NO_BASE_URL') return { key: 'gatewayMissing', action: 'gatewayMissing.action', retry: false, blocked: 'generateBlocked' }
  if (code === 'NO_KEY') return { key: 'gatewayNoKey', action: 'gatewayNoKey.action', retry: false, blocked: 'generateBlockedNoKey' }
  const blocked = noModel ? 'generateBlockedNoModel' : undefined
  if (code === 'UNAUTHORIZED') {
    return { key: 'gatewayRefused', description: noModel ? 'descriptionNoModel' : undefined, action: 'gatewaySettings', retry: false, blocked }
  }
  if (code) {
    return { key: 'gatewayUnreachable', description: noModel ? 'descriptionNoModel' : undefined, action: 'gatewaySettings', retry: true, blocked }
  }
  if (catalog.value.models.length === 0) return { key: 'gatewayNoModel', action: 'gatewaySettings', retry: true, blocked: 'generateBlockedNoModel' }
  return null
})
const noticeTitle = computed(() => gatewayNotice.value ? t(`shell.generate.${gatewayNotice.value.key}.title`) : '')
const noticeDescription = computed(() => gatewayNotice.value
  ? t(`shell.generate.${gatewayNotice.value.key}.${gatewayNotice.value.description ?? 'description'}`)
  : '')
const catalogNotice = computed(() => gatewayNotice.value ? `${noticeTitle.value} ${noticeDescription.value}` : '')
/** Voice, Model, a new Preview, adding, Import and generating wait: there is nothing to generate with. */
const blocked = computed(() => Boolean(gatewayNotice.value?.blocked))
const blockedReason = computed(() =>
  gatewayNotice.value?.blocked ? t(`shell.generate.queue.${gatewayNotice.value.blocked}`) : undefined,
)
/**
 * "Újrapróbálás": ask the Gateway again. A page without a model takes its first one, as on page
 * load, without keeping it as the last used one; so do Queue items added before any model was known.
 */
async function retryCatalog() {
  await loadCatalog()
  const first = catalog.value.models[0]?.id
  if (model.value || !first) return
  model.value = first
  voiceId.value = reconcileVoice({ voiceId: voiceId.value, model: first })
  fillItemsWithoutModel()
}
/** Queue items added before any model was known take the voice bar's. */
function fillItemsWithoutModel() {
  if (!model.value) return
  for (const item of items.value) {
    if (!item.model) Object.assign(item, { model: model.value, voiceId: voiceId.value })
  }
}
const {
  recordings: recentRecordings, loaded: recentLoaded, failed: recentFailed, load: loadRecent,
} = useRecentRecordings()

const previewGone = () => t('shell.generate.queue.previewGone')

// --- Running a Generate (#123) -----------------------------------------------------
const { generating, progress, generateAll, requestCancel, reset } = useGeneration({ previewGone, queue: () => items.value })
// "Number from": the first track number of the run (session-only).
const startTrack = ref(1)
// The generation dialog shows the run's items and stays open on the summary until the
// user dismisses it.
const dialogOpen = ref(false)
// Another page is shown while this one is kept alive (#259).
const away = ref(false)
const runItems = ref<QueueItem[]>([])

// --- Preview (pcsontos/issue-tracker#261) --------------------------------------------
const previewPlayer = ref<HTMLAudioElement | null>(null)
const { state: previewState, error: previewError, awaited: previewAwaited, making: previewMaking, pending: previewPending, made: previewsMade, audio: previewAudio, listed: listedPreview, restore: takePreview, press: pressPreview, stop: stopPreview, onStopped: onPreviewStopped } = usePreview({
  request: computed(() => speechRequest({
    ...shown.value,
    text: composerText.value.trim(),
    instructions: instructions.value,
  })),
  editedId,
  editedItem,
  unsentId: nextItemId,
  player: previewPlayer,
  quiet: () => away.value || dialogOpen.value,
  gone: previewGone,
  takeFailed: (reason) => t('shell.generate.composer.earlier.takeFailed', { reason }),
})
/** The Preview the shown item, or the text not yet in the Queue, carries: it can be made for another one. */
const carriedPreviewId = computed(() => (editedItem.value ? editedItem.value.audio : previewAudio.value)?.id)
/** One sound at a time: whichever player of the page starts, the others stop. */
function onPlay(event: Event) {
  for (const other of (event.currentTarget as Element).querySelectorAll('audio')) {
    if (other !== event.target) other.pause()
  }
}

/** Generate the given Queue items, unless there is nothing to generate or to generate with. */
function run(target: QueueItem[]) {
  if (target.length === 0 || generating.value || blocked.value) return
  confirmLeavingEdit(target.some((i) => i.clientId === editedId.value), () => startRun(target))
}
/** Each success leaves the Queue, failures stay. */
async function startRun(target: QueueItem[]) {
  stopPreview()
  // Stamp the Tags onto un-edited items, then derive Title + Track.
  // A failed item keeps the Track of its first attempt: earlier items may have left the
  // Queue since, and renumbering it by its new position would repeat a used number.
  const failedTracks = new Map(
    target.filter((i) => i.status === 'failed').map((i) => [i, i.metadata.track]),
  )
  applyMetadataToPending(target)
  stampDerivedMetadata(target, startTrack.value)
  for (const [item, track] of failedTracks) item.metadata = { ...item.metadata, track }
  reset()
  runItems.value = [...target]
  dialogOpen.value = true
  await generateAll(target, removeItem)
  if (away.value) announceRunEnd()
  // #124: the run's new Recordings join "Recently generated" (a stopped run included),
  // and the sidebar's Library count follows (#152).
  if (progress.value.succeeded.length > 0) {
    void refreshLibraryTotal()
    await loadRecent()
  }
}

const RUN_TOAST = 'generation-run-ended'
/** Say on the page now shown that the run has ended (#259); with failures it waits for the user. */
function announceRunEnd() {
  const { succeeded, failed, state } = progress.value
  toast.add({
    id: RUN_TOAST,
    title: t(`shell.generate.run.title.${state}`),
    description: [
      t('shell.generate.run.summary.succeeded', { count: succeeded.length }),
      t('shell.generate.run.summary.failed', { count: failed.length }),
    ].join(' · '),
    color: failed.length > 0 ? 'error' : 'success',
    icon: failed.length > 0 ? 'i-lucide-circle-alert' : 'i-lucide-check',
    // 0: until closed.
    ...(failed.length > 0 && { duration: 0 }),
    actions: [{ label: t('shell.generate.run.open'), to: '/generate', color: 'neutral', variant: 'outline' }],
  })
}

/** Generate the Queue items with these ids, in Queue order (row Retry, done dialog Retry). */
function runByIds(ids: string[]) {
  const wanted = new Set(ids)
  return run(items.value.filter((i) => wanted.has(i.clientId)))
}
function onDialogDone() {
  dialogOpen.value = false
  reset()
}

// --- Editing a Queue item in the Composer (#234) -------------------------------------
// The question "Discard changes?": what goes on once it is confirmed. The item's number is kept
// apart, as the dialog still shows it while it closes.
const afterDiscard = shallowRef<(() => void) | null>(null)
const discardPosition = ref(0)
/** The loaded item has a Preview, made or in the making, that Save has not given it: it is paid for (pcsontos/issue-tracker#262). */
const previewUnsaved = computed(() => previewPending.value
  || (previewAudio.value !== undefined && previewAudio.value !== editedItem.value?.audio))
const editUnsaved = computed(() => draft.value !== null && (editChanged.value || previewUnsaved.value))
/** What the Composer's header says. A Preview still being made at the save belongs to it, and joins the item below. */
const editStatus = computed(() => editSaved.value ? 'saved' : editUnsaved.value ? 'unsaved' : undefined)
watch(previewPending, (pending) => {
  // A Preview started after the save is a change of its own.
  if (pending) editSaved.value = false
})
watch(previewAudio, (audio) => {
  if (audio && editSaved.value && editedItem.value) editedItem.value.audio = audio
})
/**
 * Do something that ends the editing if it `touches` the loaded item: at once without unsaved
 * changes, else only after the user agreed to lose them.
 */
function confirmLeavingEdit(touches: boolean, action: () => void) {
  if (!draft.value || !touches) return action()
  const proceed = () => {
    endEdit()
    action()
  }
  if (!editUnsaved.value) return proceed()
  discardPosition.value = editedPosition.value
  afterDiscard.value = proceed
}
function onConfirmDiscard() {
  const proceed = afterDiscard.value
  afterDiscard.value = null
  proceed?.()
}
/** Load a Queue item into the Composer; during the page load, once the item has its voice settings. */
async function onEditItem(id: string) {
  await settings.whenResolved
  const item = items.value.find((i) => i.clientId === id)
  if (!item || generating.value || id === editedId.value) return
  confirmLeavingEdit(true, () => startEdit(item))
}
/** Load the previous or the next item of the Queue (pcsontos/issue-tracker#272). */
function onStep(delta: -1 | 1) {
  const neighbour = items.value[editedPosition.value - 1 + delta]
  if (neighbour) onEditItem(neighbour.clientId)
}
/** Put the loaded item away; the focus goes back to it in the Queue. */
function closeEdit() {
  const index = editedPosition.value - 1
  endEdit()
  nextTick(() => document.querySelectorAll<HTMLElement>('[data-test="queue-row-text"]')[index]?.focus())
}
function onSaveItem(text: string) {
  saveItem(editedId.value!, { ...editResult(text), audio: previewAudio.value })
  markSaved()
}
function onAddItem(text: string) {
  if (!editedId.value) {
    addItem(text, previewAudio.value, instructions.value)
    restored.value = undefined
    return
  }
  addEditedItem(editedId.value, { ...editResult(text), audio: previewAudio.value })
  closeEdit()
}

// --- Restoring an earlier Preview (pcsontos/issue-tracker#281) -----------------------
/** The question before the Composer's text is lost; called with the answer. */
const answerRestore = shallowRef<((agreed: boolean) => void) | null>(null)
function onAnswerRestore(agreed: boolean) {
  answerRestore.value?.(agreed)
  answerRestore.value = null
}
/**
 * Put an earlier Preview's text, settings and audio into the Composer, unless it is gone. Asks first if
 * the Composer's text would be lost: it has no stored Preview of its own to be brought back from.
 */
async function onRestore(preview: StoredPreview, listed: StoredPreview[]) {
  const now = composerText.value.trim()
  // ponytail: looks only among the Previews listed so far; one further down is asked about needlessly.
  const own = listed.filter((p) => isPreviewOf(p, { ...shown.value, text: now, instructions: instructions.value })).map((p) => p.id)
  const stored = await listedPreview.lookUp(preview.id, [...own, previewAudio.value?.id ?? []].flat())
  if (!stored) return undefined
  if (!stored.has(preview.id)) return 'gone'
  const kept = now === '' || now === preview.text || now === editedItem.value?.text || stored.size > 1
  if (!kept && !await new Promise<boolean>((resolve) => { answerRestore.value = resolve })) return undefined

  const { text, instructions: its, voiceId, model, format, speed = 1 } = preview
  composerText.value = text
  if (draft.value) {
    Object.assign(draft.value, { voiceId, model, format, speed, instructions: its })
    // Right after a save too, the item gets it only with the next one.
    editSaved.value = false
  } else {
    replacedVoice.value = null
    restored.value = { instructions: its, voiceId, model }
    settings.set('voiceId', voiceId)
    settings.set('model', model)
    settings.set('format', format)
    settings.set('speed', speed)
  }
  takePreview(preview.id)
  return 'restored'
}
function onApplyFields(fields: MetadataFieldPref[]) {
  setMetadataFields(fields)
  // Once the Queue has put the newly visible Tags on its items.
  nextTick(takeShownTags)
}
function onEditTags(next: Metadata) {
  if (draft.value) draft.value.metadata = next
}

// --- Queue files and batch import (#125) -------------------------------------------
const { exportQueue, importQueue } = useQueueFile()
const {
  state: batchState, preview: batchPreview, error: batchError, selectBatchFile, cancelBatchImport,
  finishBatchImport, downloadBatchExample,
} = useBatchImport()
const toast = useToast()
// The last queue or batch file that could not be used, shown in the Queue panel until
// dismissed or replaced by the next pick.
const fileError = ref<FileError | null>(null)
const queueFileInput = ref<HTMLInputElement | null>(null)
const batchFileInput = ref<HTMLInputElement | null>(null)
/** A queue file, and which of its Previews the server has. */
interface LoadedQueue { doc: QueueFileDocument; stored: StoredPreview[] }
// A loaded queue file waiting for the Replace queue answer (the Queue was not empty).
const pendingDoc = shallowRef<LoadedQueue | null>(null)

/** Take the file the picker returned and reset the input, so the same file can be picked again. */
function takePickedFile(event: Event): File | undefined {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  return file
}

function onSaveQueue() {
  if (items.value.length === 0) return
  exportQueue(serialize())
  toast.add({
    title: t('generateNext.actionBar.queueSaved', { count: items.value.length }),
    color: 'success',
    icon: 'i-lucide-check',
  })
}

/** Resolves once no run is under way and its dialog is closed. */
async function runOver() {
  if (dialogOpen.value) await new Promise((resolve) => watch(dialogOpen, resolve, { once: true }))
}
let queueFilePicks = 0
/** Validate a picked queue file; replace the Queue at once if empty, else ask first. */
async function onQueueFileChosen(event: Event) {
  const file = takePickedFile(event)
  if (!file) return
  const pick = ++queueFilePicks
  const result = await importQueue(file)
  if (!result.ok) {
    fileError.value = { source: 'queue', message: t(`generate.queueFile.error.${result.reason}`) }
    return
  }
  fileError.value = null
  const ids = result.doc.items.flatMap((i) => i.previewId ?? [])
  const loaded: LoadedQueue = { doc: result.doc, stored: [] }
  // A run takes its items out of the Queue by id, and the loaded ones can have the same; it can also
  // delete Previews (pcsontos/issue-tracker#278). So the server is asked again after one started meanwhile.
  do {
    await runOver()
    loaded.stored = await lookUpPreviews(ids) ?? []
  } while (dialogOpen.value)
  // Another file was picked since: that one counts.
  if (pick !== queueFilePicks) return
  if (items.value.length > 0) pendingDoc.value = loaded
  else replaceQueue(loaded)
}
function onConfirmReplace() {
  const loaded = pendingDoc.value
  pendingDoc.value = null
  if (loaded) confirmLeavingEdit(true, () => replaceQueue(loaded))
}
/** Load a queue file, and say how many of its items have lost the audio of their Preview. */
function replaceQueue({ doc, stored }: LoadedQueue) {
  const lost = loadDocument(doc, stored)
  if (lost === 0) return
  toast.add({
    title: t('shell.generate.queueLoaded.title', doc.items.length),
    description: t('shell.generate.queueLoaded.lost', lost),
    color: 'neutral',
    icon: 'i-lucide-info',
  })
}

/** A batch file that cannot be used: the reason, then where in the file, if known. */
function batchErrorMessage(error: BatchDocumentError): string {
  const location = [
    error.path,
    error.line === undefined ? undefined : t('shell.generate.batchImport.line', { line: error.line }),
    error.column === undefined ? undefined : t('shell.generate.batchImport.column', { column: error.column }),
  ].filter(Boolean).join(' · ')
  const message = t(`generateNext.batchImport.error.${error.code}`)
  return location ? `${message} (${location})` : message
}
// Screen readers hear the parsing and the preview, which can take a moment for a big file.
const batchStatus = computed(() => {
  const state = batchState.value
  if (state.status === 'reading' || state.status === 'parsing') {
    return t('generateNext.batchImport.parsing', { filename: state.filename })
  }
  if (state.status === 'preview') {
    return t('generateNext.batchImport.ready', {
      valid: state.preview.counts.valid, rejected: state.preview.counts.rejected,
    })
  }
  return ''
})
watch(batchError, (error) => {
  if (error) fileError.value = { source: 'batch', message: batchErrorMessage(error) }
})

const batchImporting = computed(() => ['reading', 'parsing'].includes(batchState.value.status))

/**
 * Parse the picked batch into a preview, with the voice settings and Tags as of the pick. During
 * the page load that waits for the defaults: candidates without their own values take them. If
 * generating turns out to be disabled by then, the file is dropped; the notice says why (#242).
 */
async function onBatchFileChosen(event: Event) {
  const file = takePickedFile(event)
  if (!file) return
  fileError.value = null
  const currentBase = (): BatchBaseInput | null => blocked.value ? null : ({
    voiceId: voiceId.value,
    model: model.value,
    format: format.value,
    speed: speed.value,
    metadata: projectMetadata(metadata.value),
  })
  await selectBatchFile(
    file,
    settings.ready.value ? currentBase() : settings.whenResolved.then(currentBase),
    () => catalog.value.voicesByModel,
  )
}
function onConfirmBatchImport(inputs: ResolvedQueueInput[]) {
  if (!batchPreview.value || inputs.length === 0) return
  // The Gateway's answer to a retry can disable generating while the preview is open (#242).
  if (blocked.value) {
    cancelBatchImport()
    return
  }
  const { filename, format: batchFormat, counts } = batchPreview.value
  const appended = appendImported(inputs, filename, {
    metadataMode: batchFormat === 'text' ? 'text' : 'structured',
  })
  finishBatchImport(appended.length)
  toast.add({
    title: t('generateNext.batchImport.success', { added: appended.length, rejected: counts.rejected, filename }),
    color: 'success',
    icon: 'i-lucide-check',
  })
}
/** Close the questions and the dialogs a picked file opened, as if cancelled. */
function closeDialogs() {
  afterDiscard.value = null
  pendingDoc.value = null
  onAnswerRestore(false)
  if (batchPreview.value) cancelBatchImport()
}
function onCancelBatchImport() {
  cancelBatchImport()
  nextTick(() => document.querySelector<HTMLElement>('[data-test="action-import-batch"]')?.focus())
}

// --- Loading, on page load and again on every return (#259) ------------------------
const savedDefaultTags = shallowRef<Metadata>()
// Not during a run: its Queue items already carry their Tags, Title and Track.
watch([savedDefaultTags, generating], () => {
  if (savedDefaultTags.value && !generating.value) setDefaults(savedDefaultTags.value)
})

async function loadDefaultTags() {
  try {
    savedDefaultTags.value = (await $fetch<{ defaultTags: Metadata }>('/api/settings/defaults')).defaultTags ?? {}
  } catch {
    // Defaults are optional: the Tags stay as they are
  }
}
async function loadPage() {
  void loadRecent()
  // Beside the catalog, not after it: a slow Gateway must not hold back the Tags.
  await Promise.all([loadCatalog(), loadDefaultTags()])
  await settings.resolve(reconcileVoice)
  fillItemsWithoutModel()
}
// One after the other: a quick leave and return must not resolve from a half-loaded page.
let loading = Promise.resolve()
function load() {
  loading = loading.then(loadPage)
}

onMounted(() => {
  hydrated.value = true
  load()
})

// --- Another page is shown while this one is kept alive (#259) -----------------------
onDeactivated(() => {
  away.value = true
  stopPreview()
  closeDialogs()
})
onActivated(() => {
  if (!away.value) return // the first showing
  // A file still being read on leaving may have asked its question meanwhile.
  closeDialogs()
  away.value = false
  toast.remove(RUN_TOAST)
  for (const [el, top] of scrollTops) el.scrollTop = top
  load()
})
// A detached page loses its scroll positions, before any hook could read them: note each scroll.
const scrollTops = new Map<Element, number>()
function onScroll(event: Event) {
  const el = event.target as Element
  scrollTops.set(el, el.scrollTop)
}
</script>

<template>
  <div data-test="generate" class="flex min-h-0 flex-1" :inert="generating" @scroll.capture.passive="onScroll" @play.capture="onPlay">
    <div class="flex min-w-0 flex-1 flex-col gap-7 overflow-y-auto px-10 pt-9 pb-8">
      <header class="flex flex-col gap-1.5">
        <p class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">{{ t('common.tabs.generate') }}</p>
        <h1 class="text-[28px] leading-[34px] font-bold tracking-[-0.025em] text-highlighted">
          {{ t('shell.generate.title') }}
        </h1>
      </header>

      <!-- #238, #240: the Gateway's state (Paper "Átjáró kötelező (#226)" › 1–3, "6 · Állapotok").
           Not aria-hidden: its buttons must stay reachable. The status region announces it.
           shrink-0: an overflow-hidden flex child would otherwise shrink to its padding in this column. -->
      <UAlert
        v-if="gatewayNotice"
        data-test="gateway-notice"
        color="primary"
        variant="soft"
        orientation="horizontal"
        icon="i-lucide-triangle-alert"
        class="shrink-0"
        :title="noticeTitle"
        :description="noticeDescription"
        :ui="{ title: 'text-sm font-semibold text-highlighted', description: 'text-[13px] leading-[18px] text-highlighted', wrapper: 'gap-0.5', icon: 'size-4.5' }"
      >
        <template #actions>
          <UButton
            data-test="gateway-notice-settings"
            to="/settings#connection"
            color="neutral"
            :variant="gatewayNotice.retry ? 'ghost' : 'outline'"
            :label="t(`shell.generate.${gatewayNotice.action}`)"
            :class="['h-8 px-3 font-semibold', !gatewayNotice.retry && 'bg-default']"
          />
          <UButton
            v-if="gatewayNotice.retry"
            data-test="gateway-notice-retry"
            color="neutral"
            variant="outline"
            :label="t('shell.generate.gatewayRetry')"
            class="h-8 bg-default px-3 font-semibold"
            @click="retryCatalog"
          />
        </template>
      </UAlert>

      <!-- Editing has one of its own: a menu or an error never carries over to the unsent text. -->
      <Composer
        :key="draft ? 'edit' : 'new'"
        v-model:text="composerText"
        :edited-id="editedId"
        :edited-position="editedPosition"
        :item-count="items.length"
        :edit-status="editStatus"
        :voice-id="shown.voiceId"
        :model="shown.model"
        :format="shown.format"
        :speed="shown.speed"
        :voices="modelVoices"
        :models="catalog.models"
        :rates="catalog.rates"
        :voice-warning="voiceWarning"
        :no-gateway="blocked"
        :unoffered-voice="unofferedVoice"
        :instructions-note="instructionsNote"
        :preview-state="previewState"
        :preview-error="previewError"
        :preview-awaited="previewAwaited"
        :preview-blocked="blocked || !settings.ready.value"
        :model-withdrawn="!blocked && isWithdrawn(shown.model)"
        @update:voice-id="chooseVoice"
        @update:model="chooseModel"
        @update:format="(v: Format) => choose('format', v)"
        @update:speed="(v: number) => choose('speed', v)"
        @add="onAddItem"
        @save="onSaveItem"
        @cancel="closeEdit"
        @step="onStep"
        @preview="pressPreview"
      >
        <template #beside-preview="{ cost, valid }">
          <EarlierPreviews
            :item-id="editedId ?? nextItemId"
            :carried-id="carriedPreviewId"
            :editing="draft !== null"
            :current-id="previewAudio?.id"
            :made="previewsMade"
            :making="previewMaking"
            :blocked="blocked || !settings.ready.value || !valid"
            :cost="cost"
            :voice-label="voiceLabel"
            :player="listedPreview"
            :restore="onRestore"
            :asking="answerRestore !== null"
          />
        </template>
      </Composer>
      <!-- Without controls: the Composer's button drives it. Native, as @nuxt/ui has no audio component. -->
      <audio
        ref="previewPlayer"
        data-test="preview-player"
        class="hidden"
        @pause="onPreviewStopped"
        @ended="onPreviewStopped"
        @error="onPreviewStopped"
      />

      <!-- Kept aside while an item is edited, with the custom fields still being filled in. -->
      <KeepAlive>
        <TagsSection
          v-if="!draft"
          :model-value="metadata"
          :fields="tagFields"
          @update:model-value="editTags"
          @configure="fieldsOpen = true"
        />
      </KeepAlive>
      <TagsSection
        v-if="draft"
        :key="editedId"
        editing
        :model-value="draft.metadata"
        :fields="tagFields"
        @update:model-value="onEditTags"
        @configure="fieldsOpen = true"
      />

      <RecentSection :recordings="recentRecordings" :loaded="recentLoaded" :failed="recentFailed" />
    </div>

    <VisibleFieldsDialog
      v-model:open="fieldsOpen"
      :fields="metadataFields"
      :defaults="defaultMetadataFields"
      :label="(id) => t(`generate.metadata.${id}`)"
      :title="t('shell.generate.fields.title')"
      :description="t('shell.generate.fields.description')"
      field-test-prefix="mfield"
      dialog-test-prefix="metadata-fields"
      @apply="onApplyFields"
    />

    <!-- Teleports to <body>, so the page's inert never reaches it. -->
    <GenerationDialog
      :open="dialogOpen && !away"
      :progress="progress"
      :items="runItems"
      :blocked-reason="blockedReason"
      @confirm-cancel="requestCancel"
      @retry-failed="runByIds(progress.failed.map((f) => f.clientId))"
      @done="onDialogDone"
    />

    <QueuePanel
      v-model:start-track="startTrack"
      :items="items"
      :cost="queueCost"
      :target-cost="targetCost"
      :selected-ids="checkedIds"
      :edited-id="editedId"
      :file-error="fileError"
      :importing="batchImporting"
      :voice-label="voiceLabel"
      :model-withdrawn="blocked ? undefined : isWithdrawn"
      :blocked-reason="blockedReason"
      @generate="run(generateTarget)"
      @retry="(id: string) => runByIds([id])"
      @edit="onEditItem"
      @remove="(id: string) => confirmLeavingEdit(id === editedId, () => removeItem(id))"
      @reorder="reorder"
      @toggle="toggleChecked"
      @toggle-all="toggleAll(items)"
      @apply-voice-bar="applyVoiceBar(items.filter((i) => checkedIds.has(i.clientId)), shown)"
      @delete-selected="confirmLeavingEdit(checkedIds.has(editedId ?? ''), () => removeMany([...checkedIds]))"
      @clear="confirmLeavingEdit(true, clear)"
      @save-queue="onSaveQueue"
      @load-queue="queueFileInput?.click()"
      @download-batch-example="downloadBatchExample"
      @import-batch="batchFileInput?.click()"
      @dismiss-file-error="fileError = null"
    />

    <!-- Hidden file pickers (display:none keeps them out of the tab order; the Queue panel's
         menu items and Import button are the accessible triggers). -->
    <input
      ref="queueFileInput"
      data-test="queue-file-input"
      type="file"
      accept=".json,application/json"
      class="hidden"
      @change="onQueueFileChosen"
    >
    <input
      ref="batchFileInput"
      data-test="batch-file-input"
      type="file"
      accept=".txt,.yaml,.yml,.json,text/plain,application/yaml,text/yaml,application/json"
      class="hidden"
      @change="onBatchFileChosen"
    >

    <!-- Always on the page, so the text that appears in it is announced. Native <p>: @nuxt/ui
         has no live-region component, and a v-if'd UAlert would arrive with its text. -->
    <p data-test="catalog-status" role="status" aria-live="polite" class="sr-only">{{ catalogNotice }}</p>
    <p data-test="batch-import-status" role="status" aria-live="polite" class="sr-only">{{ batchStatus }}</p>

    <BatchImportPreviewDialog
      v-if="batchPreview && !away"
      :open="true"
      :preview="batchPreview"
      :voice-label="voiceLabel"
      @confirm="onConfirmBatchImport"
      @cancel="onCancelBatchImport"
    />

    <ConfirmDialog
      :open="pendingDoc !== null && !away"
      :title="t('shell.generate.replaceQueue.title')"
      :message="t('shell.generate.replaceQueue.message', items.length)"
      :confirm-label="t('shell.generate.replaceQueue.confirm')"
      :cancel-label="t('shell.generate.replaceQueue.cancel')"
      icon="i-lucide-repeat"
      @confirm="onConfirmReplace"
      @cancel="pendingDoc = null"
    />

    <ConfirmDialog
      :open="afterDiscard !== null && !away"
      :title="t('shell.generate.discardEdit.title')"
      :message="t('shell.generate.discardEdit.message', { position: discardPosition })"
      :confirm-label="t('shell.generate.discardEdit.confirm')"
      :cancel-label="t('shell.generate.discardEdit.cancel')"
      icon="i-lucide-pencil"
      @confirm="onConfirmDiscard"
      @cancel="afterDiscard = null"
    />

    <ConfirmDialog
      :open="answerRestore !== null && !away"
      :title="t('shell.generate.restorePreview.title')"
      :message="t('shell.generate.restorePreview.message')"
      :confirm-label="t('shell.generate.restorePreview.confirm')"
      :cancel-label="t('shell.generate.restorePreview.cancel')"
      icon="i-lucide-history"
      @confirm="onAnswerRestore(true)"
      @cancel="onAnswerRestore(false)"
    />
  </div>
</template>
