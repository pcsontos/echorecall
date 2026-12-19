/** OmniVoice's non-verbal sounds (its `_NONVERBAL_PATTERN`); any other spelling is read aloud. */
export const REACTIONS = {
  emotion: ['laughter', 'sigh', 'confirmation-en', 'dissatisfaction-hnn'],
  question: ['question-en', 'question-ah', 'question-oh', 'question-ei', 'question-yi'],
  surprise: ['surprise-ah', 'surprise-oh', 'surprise-wa', 'surprise-yo'],
} as const

/** Regex source that matches one Reaction. */
export const REACTION = `\\[(?:${Object.values(REACTIONS).flat().join('|')})\\]`

/** Whether a model performs Reactions: only OmniVoice is known to. */
export function takesReactions(model: string): boolean {
  return model.toLowerCase().includes('omnivoice')
}
