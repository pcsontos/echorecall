import { describe, expect, it } from 'vitest'
import type { BatchBaseInput, BatchParseResult } from '../../src/core/batch/contract'
import { parseBatch } from '../../src/core/batch/parse-batch'

// pcsontos/issue-tracker#232: a batch item that names its model but no voice gets the
// first voice of that model, if the voice bar's voice is not in the model's list.

const base: BatchBaseInput = { voiceId: 'alloy', model: 'tts-1', format: 'mp3', speed: 1, metadata: {} }
const voicesByModel = {
  'voicestudio-omnivoice': [{ id: '9c0d6e10' }, { id: 'alloy' }],
  'voicestudio-kittentts': [{ id: 'expr-voice-2-f' }, { id: 'expr-voice-3-m' }],
}

function voicesOf(yaml: string, barVoice = base.voiceId): (string | undefined)[] {
  const result: BatchParseResult = parseBatch({
    content: `schema: echorecall.batch\nversion: 1\n${yaml}`,
    filename: 'batch.yaml',
    format: 'yaml',
    base: { ...base, voiceId: barVoice },
    voicesByModel,
  })
  if (!result.ok) throw new Error(result.error.code)
  return result.preview.candidates.map((c) => c.input?.voiceId)
}

describe('Batch import: the model\'s own voice (#232)', () => {
  it('gives an item with a model but no voice the first voice of that model', () => {
    expect(voicesOf('items:\n  - text: A\n    model: voicestudio-kittentts\n')).toEqual(['expr-voice-2-f'])
  })

  it('keeps the voice bar\'s voice when the model\'s list holds it', () => {
    expect(voicesOf('items:\n  - text: A\n    model: voicestudio-omnivoice\n')).toEqual(['alloy'])
  })

  it('never changes a voice named in the file, on the item or in the defaults', () => {
    expect(voicesOf(`defaults:
  voiceId: nova
items:
  - text: A
    model: voicestudio-kittentts
  - text: B
    model: voicestudio-kittentts
    voiceId: my-typed-id
`)).toEqual(['nova', 'my-typed-id'])
  })

  it('applies to a model named in the defaults', () => {
    expect(voicesOf('defaults:\n  model: voicestudio-kittentts\nitems:\n  - text: A\n')).toEqual(['expr-voice-2-f'])
  })

  it('keeps the voice bar\'s voice for a model without a list, and when no model is named', () => {
    expect(voicesOf('items:\n  - text: A\n    model: gpt-4o-mini-tts\n  - text: B\n', 'my-typed-id'))
      .toEqual(['my-typed-id', 'my-typed-id'])
  })

  it('shows the given voice in the preview row', () => {
    const result = parseBatch({
      content: 'schema: echorecall.batch\nversion: 1\nitems:\n  - text: A\n    model: voicestudio-kittentts\n',
      filename: 'batch.yaml',
      format: 'yaml',
      base,
      voicesByModel,
    })
    expect(result.ok && result.preview.candidates[0]!.display.voiceId).toBe('expr-voice-2-f')
  })
})
