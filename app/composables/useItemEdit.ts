import type { Ref } from 'vue'
import type { QueueItem } from './queueItem'
import type { ItemEdit, VoiceSettings } from './useQueue'

const VOICE_FIELDS = ['voiceId', 'model', 'format', 'speed'] as const

/** What the Composer and the Tags section show of the loaded Queue item. */
type Draft = Required<Omit<ItemEdit, 'audio' | 'instructions'>> & Pick<ItemEdit, 'instructions'>

interface Editing {
  clientId: string
  /** The item's own values, to tell what the user changed. */
  base: Draft
  draft: Draft
}

const snapshot = (item: QueueItem): Draft => JSON.parse(JSON.stringify({
  text: item.text, voiceId: item.voiceId, model: item.model, format: item.format, speed: item.speed, metadata: item.metadata,
  instructions: item.instructions,
}))
/** Compared as JSON: a Tag cleared to `undefined` equals one that was never there. */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The Queue item loaded into the Composer (#234). Its values are a draft of their own: the page's
 * voice settings and Tags, and the unsent text, stay untouched beside it, so whatever reaches those
 * meanwhile (a page load, a Batch import) never reaches the item, and they are back when it ends.
 */
export function useItemEdit(items: Ref<QueueItem[]>) {
  const editing = ref<Editing | null>(null)
  const draft = computed(() => editing.value?.draft ?? null)
  const editedId = computed(() => editing.value?.clientId)
  const editedItem = computed(() => items.value.find((i) => i.clientId === editedId.value))
  /** The item's number in the Queue; it follows a reorder. */
  const position = computed(() => items.value.findIndex((i) => i.clientId === editedId.value) + 1)

  const tagsChanged = computed(() =>
    editing.value !== null && !same(editing.value.draft.metadata, editing.value.base.metadata),
  )
  const changed = computed(() => {
    if (!editing.value) return false
    const { base, draft } = editing.value
    return tagsChanged.value
      || draft.text.trim() !== base.text
      || draft.instructions !== base.instructions
      || VOICE_FIELDS.some((field) => draft[field] !== base[field])
  })

  /** Nothing has changed since the loaded item was saved. */
  const saved = ref(false)
  watch(changed, (now) => {
    if (now) saved.value = false
  })

  function start(item: QueueItem) {
    saved.value = false
    editing.value = { clientId: item.clientId, base: snapshot(item), draft: snapshot(item) }
  }
  /** Call once the loaded item was saved: its new values are what the next change is told from. */
  function markSaved() {
    if (!editedItem.value) return
    start(editedItem.value)
    saved.value = true
  }
  function end() {
    editing.value = null
  }

  // "Apply voice bar", or a first Model for an item without one, can change the loaded item: the
  // draft follows, except in the fields the user has changed.
  watch(
    () => VOICE_FIELDS.map((field) => editedItem.value?.[field]),
    () => {
      if (!editing.value || !editedItem.value) return
      const { base, draft } = editing.value
      const { voiceId, model, format, speed } = editedItem.value
      const now: VoiceSettings = { voiceId, model, format, speed }
      const untouched = VOICE_FIELDS.filter((field) => draft[field] === base[field])
      Object.assign(draft, Object.fromEntries(untouched.map((field) => [field, now[field]])))
      Object.assign(base, now)
    },
  )

  /**
   * Call once a Tag field was switched on: the item may have just got its shared value. A Tag the
   * draft already has stays, since a refreshed default must not reach the item being edited.
   */
  function takeShownTags() {
    if (!editing.value || !editedItem.value) return
    const { base, draft } = editing.value
    const added = Object.entries(snapshot(editedItem.value).metadata)
      .filter(([key]) => !(key in base.metadata) && !(key in draft.metadata))
    if (added.length === 0) return
    base.metadata = { ...base.metadata, ...Object.fromEntries(added) }
    draft.metadata = { ...draft.metadata, ...Object.fromEntries(added) }
  }

  /** The draft as it is to be stored, with the text as the Composer validated it. */
  function result(text: string): ItemEdit {
    const { metadata, ...rest } = editing.value!.draft
    return { ...rest, text, ...(tagsChanged.value && { metadata }) }
  }

  return { draft, editedId, editedItem, position, changed, saved, start, markSaved, end, takeShownTags, result }
}
