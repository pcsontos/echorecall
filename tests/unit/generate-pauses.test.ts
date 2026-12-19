import { describe, expect, it } from 'vitest'
import { generateSpeech } from '../../src/core/tts/generate'
import { EmptyInputError, InvalidFormatError, ProviderUnavailableError, TooMuchMarkupError } from '../../src/core/shared/errors'
import type { TtsProvider } from '../../src/core/tts/provider'

const LEVEL = 8000

/** Raw speech audio (24 kHz, 16-bit, mono) at one level; 0 is silence. */
function pcm(seconds: number, level = LEVEL): Buffer {
  const bytes = Buffer.alloc(seconds * 48_000)
  for (let i = 0; i < bytes.length; i += 2) bytes.writeInt16LE(level, i)
  return bytes
}

/** Answers every request with the next clip, and records what was asked. */
function fakeProvider(...clips: (Buffer | Error)[]) {
  const calls: Parameters<TtsProvider['synthesize']>[0][] = []
  let running = 0
  const provider: TtsProvider = {
    synthesize: async (input) => {
      expect(running++, 'one request at a time').toBe(0)
      await Promise.resolve()
      running--
      const clip = clips[calls.length]!
      calls.push(input)
      if (clip instanceof Error) throw clip
      return clip
    },
  }
  return { provider, calls }
}

/** The audio as [seconds, sample level] runs. */
function runs(audio: Buffer): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i < audio.length; i += 2) {
    const level = audio.readInt16LE(i)
    const last = out.at(-1)
    if (last?.[1] === level) last[0]++
    else out.push([1, level])
  }
  return out.map(([samples, level]) => [samples / 24_000, level])
}

const voice = { voiceId: 'nova', model: 'tts-1' }

describe('generateSpeech with pauses', () => {
  it('requests the parts in order as raw audio, and joins them with the pause', async () => {
    const { provider, calls } = fakeProvider(pcm(0.5), pcm(0.25))

    const audio = await generateSpeech(provider, {
      ...voice, text: 'Első. [pause 1s] Második.', format: 'pcm', speed: 1.5,
    })

    expect(calls).toMatchObject([
      { text: 'Első.', format: 'pcm', speed: 1.5, voiceId: 'nova', model: 'tts-1' },
      { text: 'Második.', format: 'pcm', speed: 1.5, voiceId: 'nova', model: 'tts-1' },
    ])
    expect(runs(audio)).toEqual([[0.5, LEVEL], [1, 0], [0.25, LEVEL]])
  })

  it('counts the silence at the edges of the parts towards the pause', async () => {
    const quiet = 20 // Not digital silence, but nobody hears it.
    const { provider } = fakeProvider(
      Buffer.concat([pcm(0.5), pcm(0.25, quiet)]),
      Buffer.concat([pcm(0.125, quiet), pcm(0.5)]),
    )

    const audio = await generateSpeech(provider, { ...voice, text: 'A [pause 1s] B', format: 'pcm' })

    expect(runs(audio)).toEqual([[0.5, LEVEL], [1, 0], [0.5, LEVEL]])
  })

  it('keeps pauses at the start and the end, with one request', async () => {
    const { provider, calls } = fakeProvider(pcm(0.5))

    const audio = await generateSpeech(provider, {
      ...voice, text: '[pause 2s] A [pause 1.5s]', format: 'pcm',
    })

    expect(calls.map((c) => c.text)).toEqual(['A'])
    expect(runs(audio)).toEqual([[2, 0], [0.5, LEVEL], [1.5, 0]])
  })

  it('leaves the outer edges and the volume of the parts as they came', async () => {
    const { provider } = fakeProvider(
      Buffer.concat([pcm(0.25, 0), pcm(0.5, 3000)]),
      Buffer.concat([pcm(0.5, 9000), pcm(0.25, 0)]),
    )

    const audio = await generateSpeech(provider, { ...voice, text: 'A [pause] B', format: 'pcm' })

    expect(runs(audio)).toEqual([[0.25, 0], [0.5, 3000], [1, 0], [0.5, 9000], [0.25, 0]])
  })

  it('drops an odd last byte of a part, which would turn the rest into noise', async () => {
    const { provider } = fakeProvider(Buffer.concat([pcm(0.5), Buffer.from([1])]), pcm(0.5))

    const audio = await generateSpeech(provider, { ...voice, text: 'A [pause] B', format: 'pcm' })

    expect(runs(audio)).toEqual([[0.5, LEVEL], [1, 0], [0.5, LEVEL]])
  })

  it('gives a WAV file with a header that fits the joined audio', async () => {
    const { provider, calls } = fakeProvider(pcm(0.5), pcm(0.5))

    const wav = await generateSpeech(provider, { ...voice, text: 'A [pause 1s] B', format: 'wav' })

    expect(calls.map((c) => c.format)).toEqual(['pcm', 'pcm'])
    expect(wav.subarray(0, 4).toString()).toBe('RIFF')
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8)
    expect(wav.subarray(8, 16).toString()).toBe('WAVEfmt ')
    // Header size, PCM, mono, 24 kHz, bytes per second, bytes per sample, bits.
    expect([
      wav.readUInt32LE(16), wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24),
      wav.readUInt32LE(28), wav.readUInt16LE(32), wav.readUInt16LE(34),
    ]).toEqual([16, 1, 1, 24_000, 48_000, 2, 16])
    expect(wav.subarray(36, 40).toString()).toBe('data')
    expect(wav.readUInt32LE(40)).toBe(96_000)
    expect(runs(wav.subarray(44))).toEqual([[0.5, LEVEL], [1, 0], [0.5, LEVEL]])
  })

  it.each(['flac', 'opus', 'aac'])('refuses %s before any request, only when joining is needed', async (format) => {
    const refused = fakeProvider()
    const error = await generateSpeech(refused.provider, { ...voice, text: 'A [pause] B', format }).catch((e) => e)
    expect(error).toBeInstanceOf(InvalidFormatError)
    expect(error.message).toContain(format.toUpperCase())
    expect(error.message).toContain('MP3, WAV')
    expect(refused.calls).toHaveLength(0)

    const whole = fakeProvider(Buffer.from('as it came'))
    expect(await generateSpeech(whole.provider, { ...voice, text: 'A [sic] B', format })).toEqual(Buffer.from('as it came'))
    expect(whole.calls).toMatchObject([{ text: 'A [sic] B', format }])
  })

  it('refuses text with nothing to speak besides pauses as empty, before any request', async () => {
    const { provider, calls } = fakeProvider()
    await expect(generateSpeech(provider, { ...voice, text: '[pause 2s] … [pause]' })).rejects.toBeInstanceOf(EmptyInputError)
    expect(calls).toHaveLength(0)
  })

  it('refuses more than 50 pauses before any request; Reactions do not count', async () => {
    const refused = fakeProvider()
    const error = await generateSpeech(refused.provider, { ...voice, text: `A${'[pause 0s]'.repeat(51)}` }).catch((e) => e)
    expect(error).toBeInstanceOf(TooMuchMarkupError)
    expect(error.message).toContain('50')
    expect(refused.calls).toHaveLength(0)

    const taken = fakeProvider(pcm(0.5))
    await generateSpeech(taken.provider, {
      ...voice, text: `A${'[sigh]'.repeat(10)}${'[pause 1s]'.repeat(50)}`, format: 'pcm',
    })
    expect(taken.calls).toHaveLength(1)
  })

  it('fails as a whole when a part fails, and asks for nothing after it', async () => {
    const { provider, calls } = fakeProvider(pcm(0.5), new Error('network down'))
    await expect(
      generateSpeech(provider, { ...voice, text: 'A [pause] B [pause] C' }),
    ).rejects.toBeInstanceOf(ProviderUnavailableError)
    expect(calls).toHaveLength(2)
  })
})

describe('generateSpeech with slow, fast and spell', () => {
  it('requests a slow passage at its own speed and joins it without a gap', async () => {
    const { provider, calls } = fakeProvider(
      Buffer.concat([pcm(0.5), pcm(0.25, 0)]),
      Buffer.concat([pcm(0.125, 0), pcm(0.5, 5000), pcm(0.25, 0)]),
      Buffer.concat([pcm(0.125, 0), pcm(0.5)]),
    )

    const audio = await generateSpeech(provider, {
      ...voice, text: 'Ez [slow]nagyon lassú[/slow] volt.', format: 'pcm', speed: 2,
    })

    expect(calls).toMatchObject([
      { text: 'Ez', speed: 2, format: 'pcm' },
      { text: 'nagyon lassú', speed: 1.4, format: 'pcm' },
      { text: 'volt.', speed: 2, format: 'pcm' },
    ])
    expect(runs(audio)).toEqual([[0.5, LEVEL], [0.5, 5000], [0.5, LEVEL]])
  })

  it.each(['mp3', 'wav', 'pcm', 'flac', 'opus', 'aac'])('makes one request for text entirely inside slow: %s', async (format) => {
    const { provider, calls } = fakeProvider(Buffer.from('as it came'))
    const audio = await generateSpeech(provider, { ...voice, text: '[slow]Lassan. Nagyon.[/slow]', format })
    expect(audio).toEqual(Buffer.from('as it came'))
    expect(calls).toMatchObject([{ text: 'Lassan. Nagyon.', speed: 0.7, format }])
  })

  it('sends spelled text in one request', async () => {
    const { provider, calls } = fakeProvider(Buffer.from('as it came'))
    await generateSpeech(provider, { ...voice, text: 'A [spell]TV[/spell] szól.', format: 'flac' })
    expect(calls).toMatchObject([{ text: 'A T V szól.', format: 'flac' }])
  })

  it('sends gpt-4o-mini-tts the text without slow and fast, in one request', async () => {
    const { provider, calls } = fakeProvider(Buffer.from('as it came'))
    await generateSpeech(provider, {
      voiceId: 'nova', model: 'gpt-4o-mini-tts', text: 'A [slow]B[/slow] [fast]C[/fast]', format: 'opus', speed: 2,
    })
    expect(calls).toMatchObject([{ text: 'A B C', speed: 1, format: 'opus' }])
  })
})
