import type { Ref } from 'vue'
import { wavHeader } from '#core/client'
import { useGatewayStatus } from './useGatewayStatus'
import { extractApiError, extractApiErrorCode, speechKey, speechRequest, type SpeechRequest } from './useGeneration'
import type { QueueItem } from './queueItem'

/** What the Preview button does next; `loading` waits for the Gateway. */
export type PreviewState = 'generate' | 'loading' | 'play' | 'stop'

/** The Preview of one text: the unsent one, or that of the Queue item being edited. */
interface Slot {
  /** The last audio made, and the request it answers: it is the Preview of nothing else. */
  audio?: { key: string; blob: Blob }
  /** The request it was last shown with; it stays while the slot is set aside. */
  key?: string
  loading: boolean
  error: string
}
const emptySlot = (): Slot => shallowReactive({ loading: false, error: '' })

/** The audio as a browser can play it: raw audio needs a WAV header. */
const playable = (blob: Blob, format: string) =>
  format === 'pcm' ? new Blob([wavHeader(blob.size), blob], { type: 'audio/wav' }) : blob

async function requestPreview(request: SpeechRequest): Promise<Blob> {
  // Not $fetch: asked for a Blob, it hands over the error envelope as one too.
  const response = await fetch('/api/previews', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (response.ok) return response.blob()
  throw Object.assign(new Error(response.statusText), { data: await response.json().catch(() => undefined) })
}

/**
 * The **Preview** (pcsontos/issue-tracker#203) of what the Composer shows, kept in memory only.
 * `request` is what generating the shown text would send, `editedId` and `editedItem` the Queue item
 * it belongs to, if any, and `player` the page's audio element. While `quiet()`, a finished Preview
 * does not start by itself.
 */
export function usePreview(options: {
  request: Ref<SpeechRequest>
  editedId: Ref<string | undefined>
  editedItem: Ref<QueueItem | undefined>
  player: Ref<HTMLAudioElement | null>
  quiet: () => boolean
}) {
  const { request, editedId, editedItem, player, quiet } = options
  const gateway = useGatewayStatus()

  const unsent = emptySlot()
  const edited = shallowRef(emptySlot())
  const slot = computed(() => (editedId.value === undefined ? unsent : edited.value))
  const key = computed(() => speechKey(request.value))
  const playing = ref(false)

  const state = computed<PreviewState>(() => {
    if (playing.value) return 'stop'
    if (slot.value.loading) return 'loading'
    return audio.value ? 'play' : 'generate'
  })
  const error = computed(() => slot.value.error)
  /**
   * The Preview of exactly what is shown, if there is one: what a Queue item made of it carries. It is
   * the last one made, or the one the edited item already has.
   */
  const audio = computed(() => {
    if (slot.value.audio?.key === key.value) return slot.value.audio.blob
    const item = editedItem.value
    return item?.audio && speechKey(speechRequest(item)) === key.value ? item.audio : undefined
  })

  let url = ''
  async function play() {
    if (!player.value || !audio.value) return
    URL.revokeObjectURL(url)
    const started = (url = URL.createObjectURL(playable(audio.value, request.value.format)))
    // A new source starts from the beginning.
    player.value.src = started
    playing.value = true
    try {
      await player.value.play()
    } catch {
      // Refused by the browser, or stopped before it began; a later start is not this one's to end.
      if (url === started) playing.value = false
    }
  }
  function stop() {
    playing.value = false
    player.value?.pause()
  }
  /** For the player's `pause`, `ended` and `error` events: something else may have stopped it. */
  function onStopped() {
    // The `pause` of a stop can arrive after the next start.
    if (player.value?.paused || player.value?.error) playing.value = false
  }

  async function generate() {
    const target = slot.value
    const requestKey = key.value
    target.loading = true
    target.error = ''
    try {
      target.audio = { key: requestKey, blob: await requestPreview(request.value) }
      gateway.reportGeneration({ ok: true })
      if (slot.value === target && key.value === requestKey && !quiet()) void play()
    } catch (e) {
      // Not for a text that has changed since: that one was never tried.
      if (target.key === requestKey) target.error = extractApiError(e)
      gateway.reportGeneration({ ok: false, code: extractApiErrorCode(e) })
    } finally {
      target.loading = false
    }
  }

  /** The button's press. */
  function press() {
    if (state.value === 'stop') stop()
    else if (state.value === 'play') void play()
    else if (state.value === 'generate') void generate()
  }

  watch(editedId, () => {
    edited.value = emptySlot()
  }, { flush: 'sync' })
  watch([slot, key], ([now, nowKey], [before]) => {
    stop()
    now.key = nowKey
    // The unsent text comes back from an edit with its error, if it had one.
    if (now === before) now.error = ''
  }, { immediate: true })
  onBeforeUnmount(() => {
    stop()
    URL.revokeObjectURL(url)
  })

  return { state, error, audio, press, stop, onStopped }
}
