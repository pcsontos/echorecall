import { describe, expect, it } from 'vitest'
import { planSpeech } from '../../src/core/tts/speech-plan'

describe('planSpeech', () => {
  it('splits the text at a pause', () => {
    expect(planSpeech('Első. [pause 1s] Második.')).toEqual({
      leadingPauseMs: 0,
      parts: [
        { text: 'Első.', speed: 1, pauseAfterMs: 1000 },
        { text: 'Második.', speed: 1, pauseAfterMs: 0 },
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
      { text: 'A', speed: 1, pauseAfterMs: ms },
      { text: 'B', speed: 1, pauseAfterMs: 0 },
    ])
  })

  it('adds up adjacent pauses, and keeps those at the start and the end', () => {
    expect(planSpeech('[pause 1s][pause 2s] A [pause 1s]\n[pause 500ms]')).toEqual({
      leadingPauseMs: 3000,
      parts: [{ text: 'A', speed: 1, pauseAfterMs: 1500 }],
      markupCount: 4,
    })
  })

  it('joins punctuation left alone to its neighbour', () => {
    expect(planSpeech('A [pause 1s] … [pause 2s] B [pause 1s].').parts).toEqual([
      { text: 'A…', speed: 1, pauseAfterMs: 3000 },
      { text: 'B.', speed: 1, pauseAfterMs: 1000 },
    ])
    expect(planSpeech('„[pause 1s] A”')).toEqual({
      leadingPauseMs: 1000,
      parts: [{ text: '„A”', speed: 1, pauseAfterMs: 0 }],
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
      expect(planSpeech(text)).toEqual({ leadingPauseMs: 0, parts: [{ text, speed: 1, pauseAfterMs: 0 }], markupCount: 0 })
    }
  })

  it('speaks a Reaction that stands alone between pauses', () => {
    expect(planSpeech('A [pause] [laughter]').parts.map((p) => p.text)).toEqual(['A', '[laughter]'])
  })
})

describe('planSpeech with slow, fast and spell', () => {
  /** The parts as [text, speed], with the speed as it would be read. */
  const spoken = (text: string, speed = 1, model = 'tts-1') =>
    planSpeech(text, { model, speed }).parts.map((p) => [p.text, Number(p.speed.toFixed(4))])

  it('slows and speeds up only the passage', () => {
    expect(spoken('Egy [slow]kettő[/slow] három [FAST]négy[/Fast] öt')).toEqual([
      ['Egy', 1], ['kettő', 0.7], ['három', 1], ['négy', 1.15], ['öt', 1],
    ])
  })

  it.each([
    ['[slow]A[/slow]', 2, 1.4],
    ['[fast]A[/fast]', 2, 2.3],
    ['[slow]A[/slow]', 0.3, 0.25],
    ['[fast]A[/fast]', 4, 4],
  ])('multiplies the Tempo, within 0.25–4: %s at %d', (text, speed, expected) => {
    expect(spoken(text, speed)).toEqual([['A', expected]])
  })

  it('lets the innermost tag win', () => {
    expect(spoken('[slow]A [fast]B[/fast] C[/slow] D')).toEqual([['A', 0.7], ['B', 1.15], ['C', 0.7], ['D', 1]])
  })

  it('keeps an unclosed tag to the end of the text, across pauses', () => {
    expect(planSpeech('A [slow]B [pause 2s] C', { model: 'tts-1' })).toEqual({
      leadingPauseMs: 0,
      parts: [
        { text: 'A', speed: 1, pauseAfterMs: 0 },
        { text: 'B', speed: 0.7, pauseAfterMs: 2000 },
        { text: 'C', speed: 0.7, pauseAfterMs: 0 },
      ],
      markupCount: 2,
    })
  })

  it('removes a stray closing tag without splitting', () => {
    expect(spoken('A [/slow] B[/spell] C')).toEqual([['A B C', 1]])
  })

  it('does not split where the speed stays the same', () => {
    expect(spoken('[slow]A[/slow], [slow]B.[/slow] [slow]C[/slow]')).toEqual([['A, B. C', 0.7]])
    expect(spoken('A [fast]B[/fast]', 4)).toEqual([['A B', 4]])
  })

  it('joins punctuation left alone to the passage beside it', () => {
    expect(spoken('„[slow]Szia[/slow]”')).toEqual([['„Szia”', 0.7]])
    expect(spoken('Ez [slow]lassú[/slow].')).toEqual([['Ez', 1], ['lassú.', 0.7]])
  })

  it('removes slow and fast without effect for gpt-4o-mini-tts', () => {
    expect(spoken('A [slow] B [/slow] C[fast]D', 1.5, 'gpt-4o-mini-tts')).toEqual([['A B CD', 1]])
  })

  it.each([
    ['A [spell]TV[/spell]-ben', 'A T V-ben'],
    ['[spell]TV BC[/spell]', 'T V B C'],
    ['[spell]o\u0301e\u0301[/spell]', 'o\u0301 e\u0301'],
    ['[spell]ab[sigh][sic][/spell]', 'a b [sigh][sic]'],
    ['[spell]AB', 'A B'],
  ])('spells without splitting: %j', (text, expected) => {
    expect(spoken(text)).toEqual([[expected, 1]])
  })

  it('keeps spelling across other Markup that does not split', () => {
    expect(spoken('[spell]T[slow]V[/slow]X[/spell]', 1, 'gpt-4o-mini-tts')).toEqual([['T V X', 1]])
    expect(spoken('[spell]T[/slow]V[/spell]X')).toEqual([['T VX', 1]])
    expect(spoken('[spell]T[fast]V[/fast][/spell]', 4)).toEqual([['T V', 4]])
  })

  it('leaves closing punctuation with the passage it follows', () => {
    expect(spoken('Ez [slow]jó[/slow]! Igen.')).toEqual([['Ez', 1], ['jó!', 0.7], ['Igen.', 1]])
    expect(spoken('„[slow]Szia[/slow]”, mondta')).toEqual([['„Szia”,', 0.7], ['mondta', 1]])
    expect(spoken('A [fast].NET[/fast]')).toEqual([['A', 1], ['.NET', 1.15]])
    expect(spoken('A[fast].NET[/fast]')).toEqual([['A', 1], ['.NET', 1.15]])
  })

  it('spells inside a slow passage too', () => {
    expect(spoken('[slow]a [spell]TV[/spell][/slow] b')).toEqual([['a T V', 0.7], ['b', 1]])
  })

  it('counts an opening and closing pair once', () => {
    expect(planSpeech('[slow]A[/slow] [spell]B[/spell] [fast]C [pause] D').markupCount).toBe(4)
  })

  it('has no parts when the tags hold nothing to speak', () => {
    expect(planSpeech('[slow] … [/slow][spell][/spell]').parts).toEqual([])
  })
})
