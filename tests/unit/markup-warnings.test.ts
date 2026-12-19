import { describe, expect, it } from 'vitest'
import { findWarnings } from '../../src/core/tts/speech-plan'

const omni = { model: 'voicestudio-omnivoice', voiceId: '9c0d6e10' }

describe('findWarnings', () => {
  it.each(['[sic]', '[puase 1s]', '[pauses]', '[/pause]', '[Laughter]'])('reports unknown bracketed text: %s', (marker) => {
    expect(findWarnings(`A ${marker} B`, omni)).toEqual([{ kind: 'unknown', marker }])
  })

  it.each([
    ['[pause 60m]', 'pauseTooLong'],
    ['[pause 500]', 'pauseTooLong'],
    ['[PAUSE 61S]', 'pauseTooLong'],
    ['[pause abc]', 'pauseInvalid'],
    ['[pause -2s]', 'pauseInvalid'],
  ])('reports a pause that will last 1 second instead: %s', (marker, kind) => {
    expect(findWarnings(`A ${marker} B`, omni)).toEqual([{ kind, marker }])
  })

  it('reports a Reaction only for a model that does not perform it', () => {
    expect(findWarnings('A [sigh]', { ...omni, model: 'tts-1' })).toEqual([{ kind: 'reaction', marker: '[sigh]' }])
    expect(findWarnings('A [sigh]', omni)).toEqual([])
  })

  it.each(['', 'A B', '[pause] A [pause 1] B [pause 1.5s] C [pause 3600ms] D [pause 1m]', 'A [pause', 'A [] B'])(
    'has nothing to report: %s', (text) => {
      expect(findWarnings(text, omni)).toEqual([])
    })

  it('reports slow and fast only for the model that ignores them, once for a pair', () => {
    const text = 'A [slow]B[/slow] [fast]C[/fast] [spell]D[/spell] [/slow]'
    expect(findWarnings(text, { ...omni, model: 'gpt-4o-mini-tts' })).toEqual([
      { kind: 'tempo', marker: '[slow]' },
      { kind: 'tempo', marker: '[fast]' },
    ])
    expect(findWarnings(text, omni)).toEqual([])
  })

  it('keeps the order of the text and reports a repeated marker once', () => {
    expect(findWarnings('[x] A [pause 60m] B [x]', omni)).toEqual([
      { kind: 'unknown', marker: '[x]' },
      { kind: 'pauseTooLong', marker: '[pause 60m]' },
    ])
  })

  describe('a narrator that may change', () => {
    const alloy = { ...omni, voiceId: 'alloy' }

    it('is reported for a built-in voice with OmniVoice when the text needs two requests', () => {
      expect(findWarnings('A [pause] B', alloy)).toEqual([{ kind: 'narrator' }])
    })

    it('is reported for a slow passage too, unless it is the whole text', () => {
      expect(findWarnings('A [slow]B[/slow]', alloy)).toEqual([{ kind: 'narrator' }])
      expect(findWarnings('[slow]A B[/slow]', alloy)).toEqual([])
    })

    it('is not reported when the Tempo leaves no difference', () => {
      expect(findWarnings('A [fast]B[/fast]', { ...alloy, speed: 4 })).toEqual([])
    })

    it.each([
      ['one request', 'A B', alloy],
      ['one request with pauses around it', '[pause] A [pause] …', alloy],
      ['a voice of the Gateway', 'A [pause] B', omni],
      ['another model', 'A [pause] B', { ...alloy, model: 'tts-1' }],
    ])('is not reported for %s', (_case, text, voice) => {
      expect(findWarnings(text, voice)).toEqual([])
    })
  })
})
