import { describe, expect, it } from 'vitest'
import { planSpeech } from '../../src/core/tts/speech-plan'

describe('planSpeech', () => {
  it('splits the text at a pause', () => {
    expect(planSpeech('Első. [pause 1s] Második.')).toEqual({
      leadingPauseMs: 0,
      parts: [
        { text: 'Első.', pauseAfterMs: 1000 },
        { text: 'Második.', pauseAfterMs: 0 },
      ],
      markupCount: 1,
    })
  })

  it.each([
    ['[pause]', 1000],
    ['[pause 1]', 1000],
    ['[pause 1s]', 1000],
    ['[pause 1.5s]', 1500],
    ['[pause 3600ms]', 3600],
    ['[pause 1m]', 60_000],
    ['[PAUSE 2S]', 2000],
    ['[pause 0s]', 0],
    // Invalid or too long: the same as `[pause]`.
    ['[pause 60m]', 1000],
    ['[pause 500]', 1000],
    ['[pause abc]', 1000],
    ['[pause -2s]', 1000],
  ])('reads %s as %i ms', (marker, ms) => {
    expect(planSpeech(`A ${marker} B`).parts).toEqual([
      { text: 'A', pauseAfterMs: ms },
      { text: 'B', pauseAfterMs: 0 },
    ])
  })

  it('adds up adjacent pauses, and keeps those at the start and the end', () => {
    expect(planSpeech('[pause 1s][pause 2s] A [pause 1s]\n[pause 500ms]')).toEqual({
      leadingPauseMs: 3000,
      parts: [{ text: 'A', pauseAfterMs: 1500 }],
      markupCount: 4,
    })
  })

  it('joins punctuation left alone to its neighbour', () => {
    expect(planSpeech('A [pause 1s] … [pause 2s] B [pause 1s].').parts).toEqual([
      { text: 'A…', pauseAfterMs: 3000 },
      { text: 'B.', pauseAfterMs: 1000 },
    ])
    expect(planSpeech('„[pause 1s] A”')).toEqual({
      leadingPauseMs: 1000,
      parts: [{ text: '„A”', pauseAfterMs: 0 }],
      markupCount: 1,
    })
  })

  it.each(['~', '|', '=', '+', '<', '>', '^', '`'])('treats a lone %s like punctuation', (symbol) => {
    expect(planSpeech(`A [pause] ${symbol} [pause] B`).parts.map((p) => p.text)).toEqual([`A${symbol}`, 'B'])
    expect(planSpeech(`[pause] ${symbol}`).parts).toEqual([])
  })

  it('speaks a lone emoji or currency sign', () => {
    expect(planSpeech('A [pause] € [pause] 😀').parts.map((p) => p.text)).toEqual(['A', '€', '😀'])
  })

  it('has no parts when there is nothing to speak besides pauses', () => {
    expect(planSpeech('[pause] … [pause 2s]').parts).toEqual([])
    expect(planSpeech('  ').parts).toEqual([])
  })

  it('leaves text without Markup whole, other brackets and lone punctuation too', () => {
    for (const text of ['Egy [sic] kettő. [laughter]', '[pauses] [pause', '…']) {
      expect(planSpeech(text)).toEqual({ leadingPauseMs: 0, parts: [{ text, pauseAfterMs: 0 }], markupCount: 0 })
    }
  })

  it('speaks a Reaction that stands alone between pauses', () => {
    expect(planSpeech('A [pause] [laughter]').parts.map((p) => p.text)).toEqual(['A', '[laughter]'])
  })
})
