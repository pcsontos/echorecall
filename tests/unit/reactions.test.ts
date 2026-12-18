import { describe, expect, it } from 'vitest'
import { takesReactions } from '../../src/core/tts/reactions'

describe('takesReactions', () => {
  it.each([
    ['voicestudio-omnivoice', true],
    ['VoiceStudio/OmniVoice', true],
    ['voicestudio-kittentts', false],
    ['gpt-4o-mini-tts', false],
  ])('%s: %s', (model, expected) => {
    expect(takesReactions(model)).toBe(expected)
  })
})
