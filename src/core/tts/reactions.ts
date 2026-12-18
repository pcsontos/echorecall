/** OmniVoice's non-verbal sounds (its `_NONVERBAL_PATTERN`); any other spelling is read aloud. */
export const REACTIONS = {
  emotion: ['laughter', 'sigh', 'confirmation-en', 'dissatisfaction-hnn'],
  question: ['question-en', 'question-ah', 'question-oh', 'question-ei', 'question-yi'],
  surprise: ['surprise-ah', 'surprise-oh', 'surprise-wa', 'surprise-yo'],
} as const

const TAG = `\\[(?:${Object.values(REACTIONS).flat().join('|')})\\]`
// A run of Reactions with the spaces around it, and the punctuation mark that follows, if any.
const REACTION_RUN = new RegExp(`[^\\S\\n]*(?:${TAG}[^\\S\\n]*)+([,.;:!?…)]?)`, 'g')

/** Whether a model performs Reactions: only OmniVoice is known to. */
export function takesReactions(model: string): boolean {
  return model.toLowerCase().includes('omnivoice')
}

/** The text without its Reactions, with one space (none before punctuation) where they stood. */
export function stripReactions(text: string): string {
  return text.replace(REACTION_RUN, (_run, mark: string) => mark || ' ')
}
