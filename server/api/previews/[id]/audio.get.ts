import { encodeWav } from '#core'
import { contentTypeFor } from '../../../utils/audio-response'
import { getPreviewStore } from '../../../utils/container'
import { respondError } from '../../../utils/errors'

/** A stored Preview, to be played: raw audio gets the WAV header a browser needs. */
export default defineEventHandler(async (event) => {
  try {
    const { format, bytes } = await getPreviewStore().readAudio(getRouterParam(event, 'id'))
    const raw = format === 'pcm'
    setResponseHeader(event, 'Content-Type', contentTypeFor(raw ? 'wav' : format))
    return raw ? encodeWav(bytes) : bytes
  } catch (err) {
    return respondError(event, err)
  }
})
