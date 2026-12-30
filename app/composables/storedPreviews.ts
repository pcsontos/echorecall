import { speechKey, speechRequest, type SpeechRequest } from './useGeneration'
import type { QueueFileItem } from './useQueueFile'

/** What the server says of a Preview it has: the request it was made from. */
export type StoredPreview = SpeechRequest & { id: string }

/** The address a stored Preview is played from. */
export const storedPreviewUrl = (id: string) => `/api/previews/${encodeURIComponent(id)}/audio`

/** Which of these Previews the server has (pcsontos/issue-tracker#276); null if it cannot answer. */
export async function lookUpPreviews(ids: string[]): Promise<StoredPreview[] | null> {
  if (ids.length === 0) return []
  try {
    // An answer that does not come must not hold the Queue back.
    const { previews } = await $fetch<{ previews: StoredPreview[] }>('/api/previews/lookup', {
      method: 'POST', body: { ids }, timeout: 10_000,
    })
    return previews
  } catch {
    return null
  }
}

/** Whether a stored Preview is the audio of exactly these values: the file may have been edited by hand. */
export const isPreviewOf = (preview: StoredPreview, item: QueueFileItem): boolean =>
  speechKey(speechRequest({ ...preview, speed: preview.speed ?? 1 })) === speechKey(speechRequest({ ...item, speed: item.speed ?? 1 }))
