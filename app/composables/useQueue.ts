import type {
  CostEstimate,
  Format,
  GatewayRate,
  Metadata,
  Model,
  ResolvedQueueInput,
} from '#core/client'
import { estimateItemCost, stripMarkers } from '#core/client'
import { markRaw, toRaw } from 'vue'
import type { PreviewAudio, QueueItem } from './queueItem'
import { isPreviewOf, type StoredPreview } from './storedPreviews'
import { speechKey, speechRequest } from './useGeneration'
// Types only (imported by relative path per the repo typecheck gotcha): the saved-
// queue document `serialize`/`loadDocument` round-trip through (005 · US2 / FR-013).
import type { QueueFileDocument, QueueFileItem } from './useQueueFile'
import type { MetadataFieldId } from './useViewPreferences'

/** The voice bar's values, stored on each Queue item when it is added. */
export type VoiceSettings = Pick<QueueItem, 'voiceId' | 'model' | 'format' | 'speed'>

/**
 * A Queue item's values as edited in the Composer (#234); `metadata` only when its Tags were changed,
 * `audio` only when there is a Preview of these values.
 */
export type ItemEdit = VoiceSettings & Pick<QueueItem, 'text' | 'audio' | 'instructions'> & { metadata?: Metadata }

export interface AppendImportedOptions {
  metadataMode: 'structured' | 'text'
}

/**
 * Client-derived cost aggregate for the queue (007 · US5 / G-PRICING, FR-018/FR-019).
 * `perItem` maps each row's clientId to its estimate (from `item.text` without Markup +
 * `item.model`); `totalUsd` sums ONLY estimable amounts (an unavailable item is never
 * counted as $0); `unavailableCount` drives the "+ N unavailable" note. Display-only —
 * derived, never persisted, and never gates Generate.
 */
export interface QueueCost {
  perItem: Map<string, CostEstimate>
  totalUsd: number
  unavailableCount: number
}

/**
 * The cost estimate of what a Generate run would process (#122, Queue panel): the
 * checked items if any, otherwise the whole queue. Same rules as `QueueCost` (unavailable
 * items are counted, never summed as $0). `selectedCount` is 0 when nothing is checked.
 */
export interface TargetCost {
  totalUsd: number
  unavailableCount: number
  selectedCount: number
}

/** Options for {@link useQueue}. */
export interface UseQueueOptions {
  /**
   * The metadata fields currently visible in the Configure Visible Fields dialog (007). Only
   * these fields are written onto queue rows; a hidden configurable field is stripped from a
   * row's saved metadata. Omitted keeps every field (the pre-feature behavior). Non-configurable
   * keys (e.g. deployment default tags for fields not in the metadata form) always pass through.
   */
  visibleMetadataFields?: () => readonly MetadataFieldId[]
  /** Gateway-reported rates from GET /api/tts/catalog. Empty/omitted → unknown models unavailable. */
  gatewayRates?: () => Readonly<Record<string, GatewayRate>>
  /** Called with the Queue items that just took the voice bar's values (added or applied). */
  onVoiceBarTaken?: (items: QueueItem[]) => void
}

/**
 * Ephemeral batch queue (FR-001/010). Holds the per-row list plus the form-level
 * Voice/Model/Format/Tempo given to every new Queue item. Lives only in client state and is
 * never sent anywhere except, item by item, to the generate endpoint.
 */
export function useQueue(options?: UseQueueOptions) {
  const items = ref<QueueItem[]>([])
  const voiceId = ref('')
  // Set by the page once the Gateway's models are in (#240): there is no fixed default model.
  const model = ref<Model>('')
  const format = ref<Format>('mp3')
  const speed = ref(1)
  // Form-level metadata applied to every newly-added row (US2). Each row gets its
  // own deep copy so later per-row edits (US3) never mutate the shared defaults.
  const metadata = ref<Metadata>({})
  // Multi-select set (by clientId) backing the checkbox column — used for bulk
  // delete and as the Generate target (checked-else-all).
  const checkedIds = ref<Set<string>>(new Set())

  // The configurable metadata fields (mirrors useViewPreferences' METADATA_FIELD_IDS). Only
  // the currently-visible subset is written onto a row; a hidden configurable field is dropped
  // before the row's metadata is saved (007). Any key outside this list — e.g. deployment
  // defaults for fields not in the metadata form, or the derived `title`/`track` — is always
  // preserved. `title` and `track` are intentionally NOT configurable: they are derived at
  // generation time by {@link stampDerivedMetadata}, so the projection must never strip them.
  const configurableMetadataFields: MetadataFieldId[] = [
    'artist', 'album', 'genre', 'recordedAt', 'comment', 'languages', 'customText', 'customUrl',
  ]
  const visibleMetadataFields = () => options?.visibleMetadataFields?.() ?? configurableMetadataFields
  // A primitive derived from the visible set so the metadata watcher re-projects rows when the
  // user shows/hides a field (not only when the form metadata itself changes).
  const visibleMetadataKey = computed(() => [...visibleMetadataFields()].join(','))

  /** Clone `m`, dropping any configurable field that is currently hidden (007). */
  function projectMetadata(m: Metadata): Metadata {
    const visible = new Set<string>(visibleMetadataFields())
    const clone = cloneMetadata(m)
    for (const key of configurableMetadataFields) {
      if (!visible.has(key)) Reflect.deleteProperty(clone, key)
    }
    return clone
  }

  // The form-level Voice/Model/Format/Tempo are copied onto a Queue item when it is added; a later
  // change reaches a waiting item only through {@link applyVoiceBar}. The form metadata stays
  // live: an edit rewrites every waiting item not edited individually (`metadataEdited`).
  // Re-projects on a form-metadata edit AND on a visibility change (showing a field re-adds its
  // value from the form; hiding one drops it from every non-edited row).
  watch(
    [metadata, visibleMetadataKey],
    () => {
      for (const item of items.value) {
        if (item.status === 'done' || item.metadataEdited) continue
        // A failed item keeps the Track of its first attempt: its retry must not lose it.
        const { track } = item.metadata
        item.metadata = projectMetadata(metadata.value)
        if (item.status === 'failed' && track !== undefined) item.metadata.track = track
      }
    },
    { deep: true },
  )

  /**
   * The id the text not yet in the Queue has: its Previews are stored for it, and the item made of the
   * text takes it over (pcsontos/issue-tracker#276).
   */
  const nextItemId = ref(newClientId())

  const voiceBar = (): VoiceSettings => ({
    voiceId: voiceId.value, model: model.value, format: format.value, speed: speed.value,
  })

  function makeItem(text: string): QueueItem {
    // A new row inherits only the visible fields of the shared form metadata (007); the
    // recording date is NOT pre-stamped here (007 · US6 / FR-020). useGeneration fills it
    // for each attempt and retains it only on success, which also keeps failed retries fresh.
    const itemMetadata = projectMetadata(metadata.value)
    const clientId = nextItemId.value
    nextItemId.value = newClientId()
    return {
      clientId,
      text,
      ...voiceBar(),
      metadata: itemMetadata,
      status: 'queued',
      source: 'text',
    }
  }

  /** Append one Queue item from trimmed text, with its Preview and `instructions` if there are any; ignores blank input. */
  function addItem(text: string, audio?: PreviewAudio, instructions?: string): QueueItem | null {
    const trimmed = text.trim()
    if (trimmed.length === 0) return null
    items.value.push({ ...makeItem(trimmed), audio, instructions })
    const item = items.value.at(-1)!
    options?.onVoiceBarTaken?.([item])
    return item
  }

  /** New values for an item, and its audio if that is right for them too. */
  function withValues<T extends Partial<QueueItem>>(item: QueueItem, values: T) {
    const unchanged = speechKey(speechRequest({ ...item, ...values })) === speechKey(speechRequest(item))
    return { ...values, audio: unchanged ? item.audio : undefined }
  }

  /**
   * An item's values with an edit on top (#234). What the Composer does not show is kept, except a
   * title derived from the old text: the next run derives it again. The item gets Tags of its own
   * only if they were changed, else it goes on following the shared ones. Without a Preview of its
   * own, the edit keeps the item's audio only if it is still right for the values.
   */
  function withEdit(item: QueueItem, { metadata: tags, audio, ...edit }: ItemEdit) {
    const itemMetadata = cloneMetadata(tags ?? item.metadata)
    if (itemMetadata.title === deriveTitle(item.text)) delete itemMetadata.title
    return {
      ...withValues(item, edit),
      ...(audio && { audio }),
      metadata: itemMetadata,
      metadataEdited: item.metadataEdited || tags !== undefined,
    }
  }

  /** Save an edited Queue item in place; a failed one stays failed until it is generated again. */
  function saveItem(clientId: string, edit: ItemEdit): void {
    const item = items.value.find((i) => i.clientId === clientId)
    if (item) Object.assign(item, withEdit(item, edit))
  }

  /** Append an edited Queue item as a new, queued one; the original stays as it is. */
  function addEditedItem(clientId: string, edit: ItemEdit): void {
    const original = items.value.find((i) => i.clientId === clientId)
    if (!original) return
    const { error: _error, result: _result, ...kept } = original
    const added: QueueItem = { ...kept, ...withEdit(original, edit), clientId: newClientId(), status: 'queued' }
    // A failed item holds the track number of its own run.
    if (original.status === 'failed') delete added.metadata.track
    items.value.push(added)
  }

  /**
   * Write the Voice, Model, Format and Tempo onto the given Queue items ("Apply voice bar"): those
   * for new items, or those of the item being edited. Audio made with other values is dropped.
   */
  function applyVoiceBar(target: QueueItem[], settings: VoiceSettings = voiceBar()): void {
    const { voiceId, model, format, speed } = settings
    for (const item of target) Object.assign(item, withValues(item, { voiceId, model, format, speed }))
    options?.onVoiceBarTaken?.(target)
  }

  /** Append already-normalized import inputs without disturbing existing queue state. */
  function appendImported(
    inputs: readonly ResolvedQueueInput[],
    filename: string,
    options: AppendImportedOptions,
  ): QueueItem[] {
    const appended = inputs.map((input): QueueItem => ({
      clientId: newClientId(),
      text: input.text,
      voiceId: input.voiceId,
      model: input.model,
      format: input.format,
      speed: input.speed,
      ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
      metadata: cloneMetadata(input.metadata),
      metadataEdited: options.metadataMode === 'structured',
      status: 'queued',
      source: 'upload',
      sourceName: filename,
    }))
    items.value.push(...appended)
    return appended
  }

  function removeItem(clientId: string): void {
    items.value = items.value.filter((i) => i.clientId !== clientId)
    forget([clientId])
  }

  /** Drop client ids from the checked set. */
  function forget(clientIds: string[]): void {
    if (checkedIds.value.size > 0) {
      const next = new Set(checkedIds.value)
      for (const id of clientIds) next.delete(id)
      checkedIds.value = next
    }
  }

  /** Remove several rows at once (multi-select delete), clearing their state. */
  function removeMany(clientIds: string[]): void {
    const drop = new Set(clientIds)
    items.value = items.value.filter((i) => !drop.has(i.clientId))
    forget(clientIds)
  }

  /** Toggle one row's membership in the checked set (reassigned for reactivity). */
  function toggleChecked(clientId: string): void {
    const next = new Set(checkedIds.value)
    if (next.has(clientId)) next.delete(clientId)
    else next.add(clientId)
    checkedIds.value = next
  }

  /**
   * Header-checkbox behaviour over the given rows: if every one is already
   * checked, clear them; otherwise check them all. Operates on the rows passed in,
   * leaving any off-list selection intact.
   */
  function toggleAll(rows: QueueItem[]): void {
    const ids = rows.map((r) => r.clientId)
    const allChecked = ids.length > 0 && ids.every((id) => checkedIds.value.has(id))
    const next = new Set(checkedIds.value)
    if (allChecked) for (const id of ids) next.delete(id)
    else for (const id of ids) next.add(id)
    checkedIds.value = next
  }

  function clear(): void {
    items.value = []
    checkedIds.value = new Set()
  }

  /**
   * Reorder the queue to match `orderedClientIds` — the new row order produced by a
   * drag-and-drop in the QueuePanel (007). The same row objects are kept (identity
   * preserved), only their order changes, so per-row status/selection/edits survive.
   * Robust to a partial or stale list: unknown ids are skipped, and any queue item
   * absent from the list keeps its relative order appended after the named ones (so a
   * concurrent add can never drop a row). Since the derived Track is the row's queue
   * position, generating after a reorder renumbers the tracks to the new order.
   */
  function reorder(orderedClientIds: string[]): void {
    const byId = new Map(items.value.map((i) => [i.clientId, i]))
    const next: QueueItem[] = []
    for (const id of orderedClientIds) {
      const item = byId.get(id)
      if (item) {
        next.push(item)
        byId.delete(id)
      }
    }
    for (const item of items.value) if (byId.has(item.clientId)) next.push(item)
    items.value = next
  }

  // The Tags the user has edited or cleared: a default never touches these again (#259).
  const editedTags = new Set<string>()
  /** Take the Tags as the user edited them on the form. */
  function editTags(next: Metadata): void {
    const before = metadata.value as Record<string, unknown>
    for (const [key, value] of Object.entries(next)) {
      if (JSON.stringify(value) !== JSON.stringify(before[key])) editedTags.add(key)
    }
    metadata.value = next
  }

  let appliedDefaults = '{}'
  /**
   * Fill the form-level metadata from the default Tags (US10 / FR-048), on page load and again
   * when they may have changed (#259). Title is never defaulted, so it is stripped even if
   * present. Only the fields the user has not touched follow: an edited or cleared one stays.
   * Unchanged defaults do nothing, so the waiting rows are not rewritten.
   */
  function setDefaults(defaults: Metadata): void {
    const seeded = cloneMetadata(defaults)
    delete seeded.title
    const json = JSON.stringify(seeded)
    if (json === appliedDefaults) return
    appliedDefaults = json
    const edited = Object.fromEntries(Object.entries(metadata.value).filter(([key]) => editedTags.has(key)))
    metadata.value = { ...seeded, ...edited } as Metadata
  }

  /**
   * Apply the current form-level metadata to every not-yet-generated row in the
   * batch that hasn't been edited individually. Called right before generation so
   * the metadata shown on the form reaches the batch — including rows added before
   * it was filled (single shared editor). A row with its own per-row metadata edit
   * is left untouched so its values survive generation. The batch defaults to the
   * whole queue, but the caller passes the actual generate target (checked-else-all)
   * so rows that are NOT being generated are never silently overwritten (FR-005a).
   */
  function applyMetadataToPending(target: QueueItem[] = items.value): void {
    for (const item of target) {
      if (item.status !== 'done' && !item.metadataEdited) item.metadata = projectMetadata(metadata.value)
    }
  }

  /**
   * Stamp the derived Title + Track onto each target row right before generation (007). Neither
   * is user-editable on Generate (both are removed from the metadata form + Configure Visible
   * Fields dialog); they are derived here so every generated recording carries a sensible title
   * and its queue position as a track number:
   *
   * - **Title** — the first 120 characters of the row's text, ellipsised when longer. Filled only
   *   when the row has no title, so a title carried in from an imported queue survives.
   * - **Track** — the row's position in the full queue (what the QueuePanel shows) offset by
   *   `startTrack` (the first track number configured in the action bar, default 1), always
   *   refreshed so it matches the current order. The first row gets `startTrack`, the next
   *   `startTrack + 1`, and so on.
   *
   * Runs AFTER {@link applyMetadataToPending} so the projection (which never touches
   * title/track) can't drop the derived values.
   */
  function stampDerivedMetadata(target: QueueItem[] = items.value, startTrack = 1): void {
    for (const item of target) {
      if (item.status === 'done') continue
      const next = cloneMetadata(item.metadata)
      if (next.title === undefined || next.title === '') next.title = deriveTitle(item.text)
      const position = items.value.indexOf(item)
      if (position >= 0) next.track = String(position + startTrack)
      item.metadata = next
    }
  }

  /**
   * What a Generate run processes (FR-005a): the checked rows if any are checked,
   * otherwise the ENTIRE queue. A fresh array so removing rows on success (US2) can't
   * disturb the in-flight iteration.
   */
  const generateTarget = computed(() =>
    checkedIds.value.size > 0
      ? items.value.filter((i) => checkedIds.value.has(i.clientId))
      : [...items.value],
  )

  // Per-item + total cost estimate over the whole queue (US5 / FR-018/FR-019). Each row
  // is priced by its own model against its text (chars for the character-priced models,
  // spoken duration for gpt-4o-mini-tts); any unavailable (unknown-model) row is counted
  // separately and excluded from the total, never treated as $0.
  const queueCost = computed<QueueCost>(() => {
    const perItem = new Map<string, CostEstimate>()
    for (const item of items.value) {
      // Audio that is already there costs nothing more.
      perItem.set(item.clientId, item.audio
        ? { amountUsd: 0 }
        : estimateItemCost(item.model, item.text, options?.gatewayRates?.()))
    }
    return { perItem, ...sumEstimates(perItem.values()) }
  })

  // Cost of the generate target (checked-else-all), priced from the per-item estimates.
  const targetCost = computed<TargetCost>(() => {
    const { perItem } = queueCost.value
    const selectedCount = checkedIds.value.size > 0 ? generateTarget.value.length : 0
    return { ...sumEstimates(generateTarget.value.map((i) => perItem.get(i.clientId))), selectedCount }
  })

  /** Snapshot the queue as a versioned saved-queue document (regeneratable inputs only). */
  function serialize(): QueueFileDocument {
    return {
      schema: 'echorecall.queue',
      version: 1,
      items: items.value.map((item) => {
        const fileItem: QueueFileItem = {
          text: item.text,
          voiceId: item.voiceId,
          model: item.model,
          format: item.format,
          speed: item.speed,
          metadata: cloneMetadata(item.metadata),
          source: item.source,
          id: item.clientId,
        }
        if (item.audio?.id !== undefined) fileItem.previewId = item.audio.id
        if (item.instructions !== undefined) fileItem.instructions = item.instructions
        if (item.source === 'upload' && item.sourceName !== undefined) {
          fileItem.sourceName = item.sourceName
        }
        return fileItem
      }),
    }
  }

  /**
   * Replace the queue with the rows from an imported document (fresh state). An item takes its audio
   * back if its Preview is among the `stored` ones and is right for its values. Returns how many
   * items have lost theirs.
   */
  function loadDocument(doc: QueueFileDocument, stored: readonly StoredPreview[] = []): number {
    const previews = new Map(stored.map((preview) => [preview.id, preview]))
    const audioOf = (fileItem: QueueFileItem) => {
      const preview = previews.get(fileItem.previewId ?? '')
      return preview && isPreviewOf(preview, fileItem) ? markRaw({ id: preview.id }) : undefined
    }
    // Two items never share an id, even if the file was edited by hand.
    const taken = new Set<string>()
    const idOf = ({ id }: QueueFileItem) => {
      const own = id !== undefined && !taken.has(id) ? id : newClientId()
      taken.add(own)
      return own
    }
    // An item without Tags of its own follows the shared ones, from the start.
    const hasOwnTags = (fileItem: QueueFileItem) => Object.keys(fileItem.metadata).length > 0
    items.value = doc.items.map((fileItem) => ({
      clientId: idOf(fileItem),
      text: fileItem.text,
      voiceId: fileItem.voiceId,
      model: fileItem.model,
      format: fileItem.format,
      speed: fileItem.speed ?? 1,
      metadata: hasOwnTags(fileItem) ? cloneMetadata(fileItem.metadata) : projectMetadata(metadata.value),
      metadataEdited: hasOwnTags(fileItem),
      status: 'queued',
      source: fileItem.source,
      audio: audioOf(fileItem),
      ...(fileItem.instructions !== undefined ? { instructions: fileItem.instructions } : {}),
      ...(fileItem.sourceName !== undefined ? { sourceName: fileItem.sourceName } : {}),
    }))
    checkedIds.value = new Set()
    return doc.items.filter((fileItem, i) => fileItem.previewId !== undefined && !items.value[i]!.audio).length
  }

  return {
    items,
    voiceId,
    model,
    format,
    speed,
    metadata,
    checkedIds,
    nextItemId,
    generateTarget,
    queueCost,
    targetCost,
    serialize,
    loadDocument,
    projectMetadata,
    addItem,
    saveItem,
    addEditedItem,
    applyVoiceBar,
    appendImported,
    removeItem,
    removeMany,
    toggleChecked,
    toggleAll,
    reorder,
    applyMetadataToPending,
    stampDerivedMetadata,
    editTags,
    setDefaults,
    clear,
  }
}

/**
 * Sum cost estimates the way every queue total does: only estimable amounts are added, and an
 * `unavailable` estimate is counted, never treated as $0 (FR-018/FR-019).
 */
function sumEstimates(estimates: Iterable<CostEstimate | undefined>): { totalUsd: number; unavailableCount: number } {
  let totalUsd = 0
  let unavailableCount = 0
  for (const estimate of estimates) {
    if (estimate === 'unavailable') unavailableCount++
    else if (estimate) totalUsd += estimate.amountUsd
  }
  return { totalUsd, unavailableCount }
}

/**
 * Derive a row's title from its text (007), without its Markup and Reactions: chopped at the first line break (the script
 * textarea allows multi-line text, but a Title tag should hold only the first line — the rest
 * is discarded, not joined in), then the first 120 characters of that line, with an ellipsis
 * appended when longer. A first line of 120 characters or fewer is used as-is.
 */
function deriveTitle(text: string): string {
  const firstLine = stripMarkers(text).trim().split('\n')[0]!.trim()
  return firstLine.length > 120 ? `${firstLine.slice(0, 120)}…` : firstLine
}

/** Deep copy of a Metadata value (JSON-safe: plain strings/arrays only). */
function cloneMetadata(metadata: Metadata): Metadata {
  return structuredClone(deepToRaw(metadata)) as Metadata
}

/** Recursively remove Vue proxies so the platform clone algorithm can consume nested arrays. */
function deepToRaw(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const raw = toRaw(value)
  if (Array.isArray(raw)) return raw.map(deepToRaw)
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>)
      .map(([key, entry]) => [key, deepToRaw(entry)]),
  )
}

/**
 * A unique client id for a queue row. Prefers `crypto.randomUUID`, but falls back
 * to a v4-shaped id when it is unavailable — `crypto.randomUUID` requires a secure
 * context, so a self-hosted deployment reached over plain HTTP on a LAN address
 * (not `localhost`) would otherwise crash on add/import. These ids only tie a queue row to its
 * stored Previews and guard nothing, so the non-cryptographic fallback is acceptable.
 */
function newClientId(): string {
  const cryptoObj = globalThis.crypto
  if (typeof cryptoObj?.randomUUID === 'function') return cryptoObj.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const rand = Math.floor(Math.random() * 16)
    const value = char === 'x' ? rand : (rand % 4) + 8
    return value.toString(16)
  })
}
