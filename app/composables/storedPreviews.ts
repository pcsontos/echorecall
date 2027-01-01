import { speechKey, speechRequest, type SpeechRequest } from './useGeneration'
import type { QueueFileItem } from './useQueueFile'

/** What the server says of a Preview it has: the request it was made from. */
export type StoredPreview = SpeechRequest & { id: string }

/** The address a stored Preview is played from. */
export const storedPreviewUrl = (id: string) => `/api/previews/${encodeURIComponent(id)}/audio`

interface LookupAnswer { previews: StoredPreview[]; requestStored?: boolean }
async function lookUp(body: { ids: string[]; request?: SpeechRequest }): Promise<LookupAnswer | null> {
  try {
    // An answer that does not come must not hold the Queue back.
    return await $fetch<LookupAnswer>('/api/previews/lookup', { method: 'POST', body, timeout: 10_000 })
  } catch {
    return null
  }
}

/** Which of these Previews the server has (pcsontos/issue-tracker#276); null if it cannot answer. */
export async function lookUpPreviews(ids: string[]): Promise<StoredPreview[] | null> {
  if (ids.length === 0) return []
  return (await lookUp({ ids }))?.previews ?? null
}

/** Whether the server has this Preview, and one made from this request; null if it cannot answer. */
export async function lookUpForRestore(id: string, request: SpeechRequest): Promise<{ gone: boolean; requestStored: boolean } | null> {
  const answer = await lookUp({ ids: [id], request })
  return answer && { gone: answer.previews.length === 0, requestStored: answer.requestStored === true }
}

/** Whether a stored Preview is the audio of exactly these values: the file may have been edited by hand. */
export const isPreviewOf = (preview: StoredPreview, item: QueueFileItem): boolean =>
  speechKey(speechRequest({ ...preview, speed: preview.speed ?? 1 })) === speechKey(speechRequest({ ...item, speed: item.speed ?? 1 }))

/** An earlier Preview, as the list at the Composer shows it (pcsontos/issue-tracker#280). */
export type EarlierPreview = StoredPreview & { createdAt: string; itemId?: string }
interface EarlierPreviews { previews: EarlierPreview[]; total: number; more: boolean }

/** The Previews made for a Queue item, or for the text it will be made of, and those it has carried. */
export const fetchItemPreviews = (itemId: string, carriedIds: string[]) =>
  $fetch<EarlierPreviews>('/api/previews', { query: { itemId, carriedId: carriedIds } })

/** A page of all the Previews, the newest first; the next ones `after` the last one there is. */
export const fetchAllPreviews = (after?: EarlierPreview) =>
  $fetch<EarlierPreviews>('/api/previews', { query: { beforeId: after?.id, beforeTime: after?.createdAt } })
