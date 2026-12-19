import { describe, expect, it } from 'vitest'
import { encodeMp3, generateSpeech, TagLibAudioTagger } from '#core'

/** Raw speech audio as the Gateway returns it: 24 kHz, 16-bit, mono. */
function tone(seconds: number): Buffer {
  const pcm = Buffer.alloc(Math.round(seconds * 24_000) * 2)
  for (let i = 0; i < pcm.length / 2; i++) {
    pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)), i * 2)
  }
  return pcm
}

describe('encodeMp3 (real WASM)', () => {
  it('gives an MP3 as long as the raw audio, which takes Tags', async () => {
    const mp3 = await encodeMp3(tone(2.5))

    // MP3 padding: whole 24 ms frames, plus the encoder's own delay.
    const seconds = mp3.length / (128_000 / 8)
    expect(seconds).toBeGreaterThanOrEqual(2.5)
    expect(seconds).toBeLessThan(2.6)

    const tagger = await TagLibAudioTagger.create()
    const { bytes } = await tagger.tag('mp3', mp3, { title: 'Próba' })

    expect(bytes.subarray(0, 3).toString('latin1')).toBe('ID3')
    // TagLib reports whole seconds.
    expect(await tagger.readAudioProperties(bytes)).toEqual({
      codec: 'MP3',
      bitrate: 128,
      sampleRate: 24_000,
      duration: 2,
    })
  })

  it('keeps two encodings running at the same time apart', async () => {
    const [short, long] = [tone(1.5), tone(3)]
    const alone = [await encodeMp3(short), await encodeMp3(long)]

    expect(await Promise.all([encodeMp3(short), encodeMp3(long)])).toEqual(alone)
  })

  it('encodes text with a pause as one MP3 and one WAV that take Tags', async () => {
    const provider = { synthesize: async () => tone(1) }
    const input = { text: 'Első. [pause 2s] Második.', voiceId: 'nova', model: 'tts-1' }
    const tagger = await TagLibAudioTagger.create()

    for (const format of ['mp3', 'wav'] as const) {
      const audio = await generateSpeech(provider, { ...input, format })
      const { bytes } = await tagger.tag(format, audio, { title: 'Próba' })
      expect(await tagger.readAudioProperties(bytes)).toMatchObject({ sampleRate: 24_000, duration: 4 })
    }
  })
})
