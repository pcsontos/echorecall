import { generateSpeech, type GenerationInput } from '#core'
import { contentTypeFor } from '../utils/audio-response'
import { getPreviewStore, getTtsProvider } from '../utils/container'
import { respondError } from '../utils/errors'
import { runPreviewCleanup } from '../utils/preview-cleanup'

/**
 * A Preview (pcsontos/issue-tracker#203): the speech alone, without Tags. It is stored for later
 * (pcsontos/issue-tracker#276) under the id in `X-Preview-Id`; without one, it could not be. A new take
 * that is the same audio as the Preview `currentId` is not stored again: it gets that id back
 * (pcsontos/issue-tracker#284).
 */
export default defineEventHandler(async (event) => {
  try {
    const { itemId, currentId, ...input } = (await readBody<(GenerationInput & { itemId?: unknown; currentId?: unknown }) | undefined>(event))
      ?? { text: '', voiceId: '' }
    const bytes = await generateSpeech(getTtsProvider(), input)
    try {
      const id = await getPreviewStore().save(input, bytes, itemId, currentId)
      setResponseHeader(event, 'X-Preview-Id', id)
      // Not if nothing was stored: the cleanup could delete the old Preview just answered with.
      if (id !== currentId) await runPreviewCleanup()
    } catch (err) {
      // It is paid for: it still plays.
      console.error('[previews] The Preview could not be stored:', err)
    }
    setResponseHeader(event, 'Content-Type', contentTypeFor(input.format ?? 'mp3'))
    return bytes
  } catch (err) {
    return respondError(event, err)
  }
})
