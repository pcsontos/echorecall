import { MAX_AUDIO_BYTES, UploadTooLargeError, checkSpeech, effectiveSpeed, generateSpeech } from '#core'
import type { Format, Metadata, Model } from '#core'
import { getLibraryService, getPreviewStore, getTtsProvider } from '../utils/container'
import { respondError } from '../utils/errors'
import { toGenerationDto } from '../utils/serialize'

interface GenerationBody {
  text?: string
  voiceId?: string
  model?: string
  format?: string
  speed?: number
  instructions?: string
  metadata?: Metadata
  /** The stored Preview that becomes the Recording (pcsontos/issue-tracker#276). */
  previewId?: unknown
}

/** What the values and Tags may add to the audio in one request. */
const REQUEST_OVERHEAD_BYTES = 1024 * 1024

/**
 * The request, and the audio of a Queue item that carries its Preview's
 * (pcsontos/issue-tracker#262): the stored one it names, else, for a Preview that could not be
 * stored, a form with the JSON in `request` and the file in `audio`.
 */
async function readRequest(event: Parameters<typeof readFormData>[0]): Promise<{ body?: GenerationBody; audio?: Buffer }> {
  if (!getRequestHeader(event, 'content-type')?.startsWith('multipart/form-data')) {
    const body = await readBody<GenerationBody>(event)
    if (body?.previewId === undefined) return { body }
    return { body, audio: (await getPreviewStore().readAudio(body.previewId)).bytes }
  }
  if (Number(getRequestHeader(event, 'content-length')) > MAX_AUDIO_BYTES + REQUEST_OVERHEAD_BYTES) {
    throw new UploadTooLargeError(MAX_AUDIO_BYTES)
  }
  const form = await readFormData(event)
  const audio = form.get('audio')
  return {
    body: JSON.parse(String(form.get('request'))) as GenerationBody,
    audio: audio instanceof Blob ? Buffer.from(await audio.arrayBuffer()) : Buffer.alloc(0),
  }
}

export default defineEventHandler(async (event) => {
  try {
    const { body, audio } = await readRequest(event)
    const input = {
      text: body?.text ?? '',
      voiceId: body?.voiceId ?? '',
      model: body?.model,
      format: body?.format,
      speed: body?.speed,
      instructions: body?.instructions,
    }

    // Validation (voice/model/format/length + instructions rule) runs inside
    // generateSpeech before any provider call. The provider is resolved per
    // request from the required base URL + active key (UI→env); without an address
    // it refuses with NO_BASE_URL before anything is validated or sent (#238).
    // Audio that came along is held to the same rules and saved without the Gateway.
    if (audio) checkSpeech(input, audio)
    const bytes = audio ?? await generateSpeech(getTtsProvider(), input)

    // After validation the model/format are known-good; the audio is tagged with
    // the metadata (inside save) before being written under a dated, slug-named
    // path. `skippedTags` reports any fields dropped for the format (FR-021).
    const service = await getLibraryService()
    const { skippedTags, ...entry } = await service.save(
      {
        text: input.text,
        voiceId: input.voiceId,
        model: (input.model as Model | undefined) ?? null,
        format: input.format as Format | undefined,
        // Persist the speed actually used for synthesis (clamped, 1 where the model
        // ignores it), not the raw request value, so the library row matches the clip.
        speed: effectiveSpeed(input.model, input.speed),
        metadata: body?.metadata ?? {},
      },
      bytes,
    )

    setResponseStatus(event, 201)
    return toGenerationDto(entry, skippedTags)
  } catch (err) {
    return respondError(event, err)
  }
})
