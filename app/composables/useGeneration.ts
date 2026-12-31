import { markRaw, readonly, ref } from 'vue'
import { effectiveSpeed } from '#core/client'
import type { QueueItem } from './queueItem'
import { useGatewayStatus } from './useGatewayStatus'

export function extractApiError(e: unknown): string {
  const data = (e as { data?: { error?: { message?: string } } })?.data
  return data?.error?.message ?? 'Something went wrong. Please try again.'
}

export function extractApiErrorCode(e: unknown): string | undefined {
  return (e as { data?: { error?: { code?: string } } })?.data?.error?.code
}

/**
 * Live state of a generation run (007 · US4 / G-CANCEL, data-model §5). Drives the
 * GenerationDialog: the current file, the running per-item tally, and —
 * once the loop stops — a succeeded/failed/not-generated summary. In-memory only.
 *
 * `state` follows `idle` (pre-run / after {@link useGeneration.reset}) → `running`
 * → (`completed` when the loop finishes) | (`cancelled` when a cancel request breaks
 * the loop after the in-flight file finishes). `notGenerated` is populated only on
 * `cancelled` — the non-done target items not reached in the current run, including
 * rows whose `failed` status came from an earlier attempt.
 */
export interface GenerationProgress {
  /** Target items to process this run. */
  total: number
  /** 0-based position of the current item within the target. */
  index: number
  /** The file currently generating; `null` between/after items. */
  current: QueueItem | null
  /** Saved generation ids of the successes so far. */
  succeeded: string[]
  /** Per-item failures (isolated — a failure never aborts the run, FR-015). */
  failed: { clientId: string; label: string; error: string }[]
  /** On cancel: target items left unprocessed when the loop broke (FR-017). */
  notGenerated: QueueItem[]
  state: 'idle' | 'running' | 'completed' | 'cancelled'
}

function idleProgress(): GenerationProgress {
  return { total: 0, index: 0, current: null, succeeded: [], failed: [], notGenerated: [], state: 'idle' }
}

type Speech = Pick<QueueItem, 'text' | 'voiceId' | 'model' | 'format' | 'speed' | 'instructions'>
/** What the Gateway is asked for: the part of a Queue item that decides how it sounds. */
export type SpeechRequest = Omit<Speech, 'speed'> & { speed?: number }

export function speechRequest(item: Speech): SpeechRequest {
  const speed = effectiveSpeed(item.model, item.speed)
  return {
    text: item.text,
    voiceId: item.voiceId,
    model: item.model,
    format: item.format,
    // 1× is the model's own pace: the request then carries no speed.
    speed: speed === 1 ? undefined : speed,
    instructions: item.instructions,
  }
}

/** Tells whether audio made for one request is right for another: equal for equal requests. */
export const speechKey = (request: SpeechRequest): string => JSON.stringify(request)

/**
 * The body that saves an item as a Recording. The audio it carries is the server's own file, named by
 * its id (pcsontos/issue-tracker#276); one that is not stored goes along in a form.
 */
function generationBody(item: QueueItem) {
  const { audio } = item
  const request = { ...speechRequest(item), metadata: item.metadata }
  if (!audio) return request
  if (audio.id !== undefined || !audio.blob) return { ...request, previewId: audio.id }
  const form = new FormData()
  form.set('request', JSON.stringify(request))
  form.set('audio', audio.blob)
  return form
}

/** Today as a local calendar date for metadata written by a successful generation. */
function todayIso(): string {
  const date = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function itemLabel(item: QueueItem): string {
  return item.sourceName ?? item.text
}

/**
 * The state of the one run there can be, shared with the sidebar, which shows it while another
 * page is open (#259). A module-level ref for the reasons given at useGatewayStatus.
 */
const progress = ref<GenerationProgress>(idleProgress())

/** The run as seen from outside Generate: its state only, nothing to start or stop it with. */
export const useRunProgress = () => readonly(progress)

/**
 * Drives batch generation: one request per queue row with per-item progress and
 * isolated failures (a failing item never aborts the rest, FR-006/007). On the
 * 005 redesign each successfully generated row is removed from the queue while
 * failures remain for retry (FR-005b).
 *
 * `previewGone` is what a failed item says when the Preview it carried is no longer stored; `queue`
 * gives the items in the Queue now, whose Previews outlive a run.
 */
export function useGeneration(options?: { previewGone?: () => string; queue?: () => QueueItem[] }) {
  const generating = ref(false)
  // 007 · US4 (G-CANCEL): a cancel flag checked BETWEEN items — the in-flight file finishes,
  // then the loop breaks before the next (graceful stop, not an AbortController). Cleared at
  // each run's start so a stale request never leaks into a fresh run.
  const cancelRequested = ref(false)

  const gateway = useGatewayStatus()

  async function requestRecording(item: QueueItem) {
    const send = () => $fetch<{ id: string; audioUrl?: string; skippedTags?: string[] }>(
      '/api/generations',
      { method: 'POST', body: generationBody(item) },
    )
    try {
      return await send()
    } catch (e) {
      if (extractApiErrorCode(e) !== 'PREVIEW_NOT_FOUND') throw e
      // Not stored any more, but this page may still hold the audio. If not, the item fails without a
      // paid request, as it was shown as free; a retry generates it.
      item.audio = item.audio?.blob && markRaw({ blob: item.audio.blob })
      if (!item.audio) throw e
      return await send()
    }
  }

  async function generateItem(item: QueueItem) {
    const hadAudio = item.audio !== undefined
    item.status = 'generating'
    item.error = undefined
    item.result = undefined // clear any stale result so it signals only this run's success
    // FR-020: a blank date belongs to the successful generation attempt, not to the
    // queue row or batch start. Restore the original metadata when the request fails so
    // a retry on a later day receives that later day's date.
    const originalMetadata = item.metadata
    const recordedAt = originalMetadata.recordedAt
    const stampedRecordingDate = recordedAt === undefined || recordedAt === ''
    if (stampedRecordingDate) {
      item.metadata = { ...originalMetadata, recordedAt: todayIso() }
    }
    try {
      const entry = await requestRecording(item)
      item.status = 'done'
      if (!hadAudio) gateway.reportGeneration({ ok: true })
      item.result = {
        id: entry.id,
        audioUrl: entry.audioUrl ?? `/api/generations/${entry.id}/audio`,
        skippedTags: entry.skippedTags,
      }
    } catch (e) {
      if (stampedRecordingDate) item.metadata = originalMetadata
      item.status = 'failed'
      const gone = extractApiErrorCode(e) === 'PREVIEW_NOT_FOUND' ? options?.previewGone?.() : undefined
      item.error = gone ?? extractApiError(e)
      if (!hadAudio) gateway.reportGeneration({ ok: false, code: extractApiErrorCode(e) })
    }
  }

  /**
   * Tell the server which Previews have become Recordings; it deletes them if the user wants that
   * (pcsontos/issue-tracker#278). If it cannot, they stay, which harms nothing: it is only logged.
   */
  async function reportGenerated(items: QueueItem[]) {
    const needed = new Set(options?.queue?.().map((item) => item.audio?.id))
    const ids = [...new Set(items.flatMap((item) => item.audio?.id ?? []))].filter((id) => !needed.has(id))
    if (ids.length === 0) return
    try {
      const { deleted } = await $fetch<{ deleted: boolean }>('/api/previews/generated', {
        method: 'POST', body: { ids }, timeout: 10_000,
      })
      if (!deleted) return
      // The Composer can still hold the same audio, and give it to a new item: without the dead id.
      for (const { audio } of items) if (audio?.blob && !needed.has(audio.id)) audio.id = undefined
    } catch (err) {
      console.error('[previews] Deleting after generating failed:', err)
    }
  }

  /** Request a graceful stop: the in-flight item finishes, then the loop breaks (US4). */
  function requestCancel() {
    cancelRequested.value = true
  }

  /** Return progress to idle and clear any pending cancel (before/after a run, US4). */
  function reset() {
    progress.value = idleProgress()
    cancelRequested.value = false
  }

  /**
   * Generate every not-yet-done item in the target list in order, isolating
   * per-item failures. The target is chosen by the caller (checked-else-all,
   * FR-005a). Each success is recorded in the run's {@link progress} and, when a
   * `remove` callback is given, dropped from the queue (FR-005b); failures stay.
   *
   * 007 · US4: publishes live {@link progress} (current file + succeeded/failed tally)
   * and honours {@link requestCancel} — the flag is checked BETWEEN items, so the
   * in-flight item finishes and the loop breaks before the next; the remaining target
   * items are reported as `notGenerated` and the run ends `cancelled` (FR-016/FR-017).
   */
  async function generateAll(
    items: QueueItem[],
    remove?: (clientId: string) => void,
  ) {
    generating.value = true
    cancelRequested.value = false
    const succeeded: string[] = []
    const generated: QueueItem[] = []
    const failed: { clientId: string; label: string; error: string }[] = []
    // Snapshot so removing successes from the queue can't disturb iteration or the
    // not-generated tail (the callers already pass a fresh `generateTarget` array).
    const target = [...items]
    progress.value = {
      total: target.length,
      index: 0,
      current: null,
      succeeded: [],
      failed: [],
      notGenerated: [],
      state: 'running',
    }
    let end: 'completed' | 'cancelled' = 'completed'
    try {
      for (let i = 0; i < target.length; i++) {
        const item = target[i]!
        if (item.status === 'done') continue
        progress.value.index = i
        progress.value.current = item
        await generateItem(item)
        // `result` is set only on success (and cleared at the start of each attempt),
        // so it is the reliable per-run success signal — failures leave it undefined.
        if (item.result) {
          succeeded.push(item.result.id)
          generated.push(item)
          progress.value.succeeded = [...succeeded]
          remove?.(item.clientId)
        } else {
          failed.push({
            clientId: item.clientId,
            label: itemLabel(item),
            error: item.error ?? 'unknown',
          })
          progress.value.failed = [...failed]
        }
        // Graceful cancel: check AFTER the in-flight item settled, break before the next.
        if (cancelRequested.value) {
          progress.value.notGenerated = target
            .slice(i + 1)
            .filter((it) => it.status !== 'done')
          end = 'cancelled'
          break
        }
      }
      progress.value.current = null
      // Part of the run: a queue file loaded after it must find these Previews gone.
      await reportGenerated(generated)
      progress.value.state = end
    } finally {
      generating.value = false
    }
  }

  return {
    generating,
    progress,
    generateAll,
    requestCancel,
    reset,
  }
}
