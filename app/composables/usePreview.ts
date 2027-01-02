import { markRaw, type Ref } from 'vue'
import { wavHeader } from '#core/client'
import { useGatewayStatus } from './useGatewayStatus'
import { extractApiError, extractApiErrorCode, speechKey, speechRequest, type SpeechRequest } from './useGeneration'
import type { PreviewAudio, QueueItem } from './queueItem'
import { lookUpForRestore, lookUpPreviews, storedPreviewUrl } from './storedPreviews'

/** What the Preview button does next; `loading` waits for the Gateway. */
export type PreviewState = 'generate' | 'loading' | 'play' | 'stop'

/** The Preview of one text: the unsent one, or that of the Queue item being edited. */
interface Slot {
  /** The last audio made or restored, and the request it answers: it is the Preview of nothing else. */
  audio?: { key: string; preview: PreviewAudio }
  /** The request it was last shown with; it stays while the slot is set aside. */
  key?: string
  /** The request being made into a Preview, if any. */
  loading?: string
  /** An earlier Preview was restored meanwhile: the one being made goes to the list only. */
  passedOver?: boolean
  /** The item saved with that request meanwhile: it gets the Preview, even if it is no longer shown. */
  taker?: QueueItem
  error: string
}
const emptySlot = (): Slot => shallowReactive({ error: '' })

/** Whether two are the same Preview; one of them may hold its bytes, the other its id only. */
const isSame = (a: PreviewAudio, b: PreviewAudio | undefined) => a === b || (a.id !== undefined && a.id === b?.id)

/** The audio as a browser can play it: raw audio needs a WAV header. */
const playable = (blob: Blob, format: string) =>
  format === 'pcm' ? new Blob([wavHeader(blob.size), blob], { type: 'audio/wav' }) : blob

/**
 * Have the Preview of a request made, and stored for the Queue item with this id. If it is the same
 * audio as the stored Preview `currentId`, it comes back with that id.
 */
async function requestPreview(request: SpeechRequest, itemId: string, currentId?: string): Promise<PreviewAudio> {
  // Not $fetch: asked for a Blob, it hands over the error envelope as one too.
  const response = await fetch('/api/previews', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...request, itemId, currentId }),
  })
  if (response.ok) {
    // Without an id it could not be stored; it plays all the same.
    return markRaw({ id: response.headers.get('X-Preview-Id') ?? undefined, blob: await response.blob() })
  }
  throw Object.assign(new Error(response.statusText), { data: await response.json().catch(() => undefined) })
}

/**
 * The **Preview** (pcsontos/issue-tracker#203) of what the Composer shows.
 * `request` is what generating the shown text would send, `editedId` and `editedItem` the Queue item
 * it belongs to, if any, `unsentId` the id the unsent text will have in the Queue, and `player` the
 * page's audio element. While `quiet()`, a finished Preview does not start by itself. `gone` is the
 * error of a stored Preview that is no longer there, `takeFailed` what the list of earlier Previews says
 * when a new take could not be made.
 */
export function usePreview(options: {
  request: Ref<SpeechRequest>
  editedId: Ref<string | undefined>
  editedItem: Ref<QueueItem | undefined>
  unsentId: Ref<string>
  player: Ref<HTMLAudioElement | null>
  quiet: () => boolean
  gone: () => string
  takeFailed: (reason: string) => string
}) {
  const { request, editedId, editedItem, unsentId, player, quiet, gone, takeFailed } = options
  const gateway = useGatewayStatus()

  const unsent = emptySlot()
  const edited = shallowRef(emptySlot())
  const slot = computed(() => (editedId.value === undefined ? unsent : edited.value))
  const key = computed(() => speechKey(request.value))
  /** What sounds now, and whether it was started from the list of earlier Previews. */
  const sounding = shallowRef<{ preview: PreviewAudio; listed: boolean }>()
  /** What the list has to say: its Preview did not play, or its new take failed. */
  const listError = ref('')
  /** The list's last new take was the same audio again as the Preview there is (pcsontos/issue-tracker#284). */
  const sameTake = ref(false)
  function clearListMessages() {
    listError.value = ''
    sameTake.value = false
  }
  /** Grows with each Preview made, whichever text it belongs to. */
  const made = ref(0)

  const state = computed<PreviewState>(() => {
    if (sounding.value && isSame(sounding.value.preview, audio.value)) return 'stop'
    if (audio.value && slot.value.passedOver) return 'play'
    if (slot.value.loading) return 'loading'
    return audio.value ? 'play' : 'generate'
  })
  const error = computed(() => slot.value.error)
  /** A Preview is being made for what is shown, whatever sounds meanwhile. */
  const making = computed(() => slot.value.loading !== undefined)
  /** As `making`, and what is shown will take it: no earlier one was restored meanwhile. */
  const pending = computed(() => making.value && !slot.value.passedOver)
  /** The Preview of exactly what is shown is being made: an item made of it now would miss it. */
  const awaited = computed(() => pending.value && slot.value.loading === key.value)
  /**
   * The Preview of exactly what is shown, if there is one: what a Queue item made of it carries. It is
   * the last one made or restored, or the one the edited item already has.
   */
  const audio = computed(() => {
    if (slot.value.audio?.key === key.value) return slot.value.audio.preview
    const item = editedItem.value
    return item?.audio && speechKey(speechRequest(item)) === key.value ? item.audio : undefined
  })

  let url = ''
  let starts = 0
  /** Play a Preview, the one shown or another one. Tells whether it turned out to be gone. */
  async function play(preview: PreviewAudio, listed = false): Promise<boolean> {
    if (!player.value) return false
    URL.revokeObjectURL(url)
    // A stored one is fetched now, playable as it comes. Only the shown one can have its bytes here.
    url = preview.blob
      ? URL.createObjectURL(playable(preview.blob, request.value.format))
      : storedPreviewUrl(preview.id)
    const start = ++starts
    // A new source starts from the beginning.
    player.value.src = url
    sounding.value = { preview, listed }
    try {
      await player.value.play()
    } catch (e) {
      // Refused by the browser, or stopped before it began; a later start is not this one's to end.
      if (starts !== start) return false
      sounding.value = undefined
      if (!preview.blob && (e as Error).name === 'NotSupportedError') return onUnplayable(preview, listed, start)
    }
    return false
  }
  /** A stored Preview did not load. If the server no longer has it, the item gives it up. */
  async function onUnplayable(preview: PreviewAudio & { blob?: undefined }, listed: boolean, start: number): Promise<boolean> {
    const target = slot.value
    const item = editedItem.value
    const found = await lookUpPreviews([preview.id])
    const lost = found?.length === 0
    if (lost && item?.audio && !item.audio.blob && isSame(item.audio, preview)) item.audio = undefined
    // Not once something else was started, the text changed or the list was closed.
    if (starts === start) {
      const message = lost ? gone() : extractApiError(undefined)
      if (listed) listError.value = message
      else target.error = message
    }
    return lost
  }
  function stop() {
    starts++
    sounding.value = undefined
    player.value?.pause()
  }
  /** For the player's `pause`, `ended` and `error` events: something else may have stopped it. */
  function onStopped() {
    // The `pause` of a stop can arrive after the next start.
    if (player.value?.paused || player.value?.error) sounding.value = undefined
  }

  async function generate(listed = false) {
    const target = slot.value
    if (target.loading) return
    const requestKey = key.value
    // Only a new take is compared with the Preview there is.
    const current = listed ? audio.value : undefined
    target.loading = requestKey
    target.error = ''
    clearListMessages()
    try {
      const preview = await requestPreview(request.value, editedId.value ?? unsentId.value, current?.id)
      const same = current !== undefined && isSame(preview, current)
      if (!same) made.value++
      gateway.reportGeneration({ ok: true })
      const { taker } = target
      if (taker && speechKey(speechRequest(taker)) === requestKey) {
        // The same object, not just the same id: Previews are told apart by identity.
        taker.audio = same ? current : preview
      }
      if (target.passedOver) return
      if (same) {
        // The one there is stays, and whatever sounds goes on.
        if (slot.value === target && key.value === requestKey) sameTake.value = true
        return
      }
      target.audio = { key: requestKey, preview }
      if (slot.value === target && key.value === requestKey && !quiet()) void play(preview, listed)
    } catch (e) {
      // Not for a text that has changed since, which was never tried, nor beside a restored Preview.
      if (target.key === requestKey && !target.passedOver) {
        target.error = extractApiError(e)
        if (listed && slot.value === target) listError.value = takeFailed(target.error)
      }
      gateway.reportGeneration({ ok: false, code: extractApiErrorCode(e) })
    } finally {
      target.loading = undefined
      target.passedOver = false
      target.taker = undefined
    }
  }

  /** The button's press. */
  function press() {
    if (state.value === 'stop') stop()
    else if (state.value === 'play') {
      slot.value.error = ''
      void play(audio.value!)
    }
    else if (state.value === 'generate') void generate()
  }

  /** Call for an item just saved with what is shown: a Preview still being made of that is its own. */
  function deliverTo(item: QueueItem) {
    slot.value.taker = awaited.value ? item : undefined
  }

  /** Take a stored Preview as that of what is shown, which has just got its text and settings. */
  function restore(id: string) {
    stop()
    const target = slot.value
    target.error = ''
    target.passedOver = target.loading !== undefined
    // The same object if the item or the Composer has it: they are told apart by identity, and it can hold the bytes.
    const known = [editedItem.value?.audio, target.audio?.preview].find((audio) => audio?.id === id)
    target.audio = { key: key.value, preview: known ?? markRaw({ id }) }
  }

  let closings = 0
  /** What the list of earlier Previews plays and has made. */
  const listed = {
    error: listError,
    sameTake,
    soundingId: computed(() => sounding.value?.preview.id),
    /** Play or stop one of the list, by its id. Tells whether it turned out to be gone. */
    async toggle(id: string): Promise<boolean> {
      clearListMessages()
      if (sounding.value?.preview.id === id) {
        stop()
        return false
      }
      return play(audio.value?.id === id ? audio.value : markRaw({ id }), true)
    },
    /**
     * Whether a Preview to restore is `gone`, which the list then says, and whether there is a stored one
     * of what is shown (`requestStored`). Undefined if the server cannot tell, or the list was closed meanwhile.
     */
    async lookUp(id: string) {
      clearListMessages()
      const closing = closings
      const found = await lookUpForRestore(id, request.value)
      if (closing !== closings) return undefined
      if (!found) listError.value = extractApiError(undefined)
      else if (found.gone) listError.value = gone()
      return found ?? undefined
    },
    /** Another Preview of what is shown; the one there is stays until this one is made. */
    newTake: () => void generate(true),
    /** The list was closed: a sound started from it stops. */
    close() {
      closings++
      clearListMessages()
      // Without a sound too: one may just be found to be gone.
      if (!sounding.value || sounding.value.listed) stop()
    },
  }

  watch(editedId, () => {
    edited.value = emptySlot()
  }, { flush: 'sync' })
  watch([slot, key], ([now, nowKey], [before]) => {
    stop()
    clearListMessages()
    now.key = nowKey
    // The unsent text comes back from an edit with its error, if it had one.
    if (now === before) now.error = ''
  }, { immediate: true })
  onBeforeUnmount(() => {
    stop()
    URL.revokeObjectURL(url)
  })

  return { state, error, awaited, making, pending, made, audio, listed, deliverTo, restore, press, stop, onStopped }
}
