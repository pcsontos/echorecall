import { generateSpeech, type GenerationInput } from '#core'
import { contentTypeFor } from '../utils/audio-response'
import { getTtsProvider } from '../utils/container'
import { respondError } from '../utils/errors'

/** A Preview (pcsontos/issue-tracker#203): the speech alone. Nothing is tagged or stored. */
export default defineEventHandler(async (event) => {
  try {
    const input = (await readBody<GenerationInput | undefined>(event)) ?? { text: '', voiceId: '' }
    const bytes = await generateSpeech(getTtsProvider(), input)
    setResponseHeader(event, 'Content-Type', contentTypeFor(input.format ?? 'mp3'))
    return bytes
  } catch (err) {
    return respondError(event, err)
  }
})
