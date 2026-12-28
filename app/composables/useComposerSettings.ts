import type { Format, SpeechCatalog } from '#core/client'
import type { Ref } from 'vue'
import type { QueueItem } from './queueItem'
import type { VoiceSettings } from './useQueue'

type Field = keyof VoiceSettings
type ConfiguredDefaults = Partial<Omit<VoiceSettings, 'speed'>>
const FIELDS: readonly Field[] = ['voiceId', 'model', 'format', 'speed']

/** Copy one field between two sets of voice settings, keeping the field's own type. */
function copyField<K extends Field>(field: K, from: VoiceSettings, to: Pick<VoiceSettings, K>) {
  to[field] = from[field]
}

/**
 * Voice / Model / Format / Tempo for the Composer (#120). Each resolves on page load, and again
 * on every return to the page (#259), as
 * last-selected (`genSettings`) → configured default (GET /api/settings/generation-defaults)
 * → the catalog's first entry (the Tempo has no configured default). A choice the user makes while the
 * defaults request is pending is never overwritten by that resolution, and every explicit
 * choice is remembered as the new last-selected value. Queue items that took the voice bar's
 * values before that resolution get the resolved ones too (`fillWhenResolved`).
 */
export function useComposerSettings(
  refs: { [K in Field]: Ref<VoiceSettings[K]> } & { catalog: Ref<SpeechCatalog> },
) {
  const { genSettings, setGenSetting } = useViewPreferences()
  // As of the page load: a choice made during the load must not pose as the earlier one.
  const last = { ...genSettings.value }
  const ready = ref(false)
  /** Settles once `resolve` has set the voice bar's values. */
  const whenResolved = new Promise<void>((done) => {
    watch(ready, () => done(), { once: true, flush: 'sync' })
  })
  const changedDuringLoad = new Set<Field>()
  // Queue items holding placeholders, with the fields the user had not chosen by then.
  const unresolvedItems = new Map<QueueItem, Field[]>()
  const voiceBar = reactive({ voiceId: refs.voiceId, model: refs.model, format: refs.format, speed: refs.speed }) as VoiceSettings

  /**
   * `reconcileVoice` (#230) may swap the resolved voice for one the model offers, before the Queue
   * items that took placeholders get it. A voice the user chose during the load stays.
   *
   * Called again (#259), it reads the last-selected values anew, and where neither those nor the
   * configured defaults say anything, the voice bar keeps what it has. A choice made during such
   * a later load is a last-selected value by then, but its voice too gives way if not offered.
   */
  async function resolve(reconcileVoice?: (settings: VoiceSettings) => string) {
    const again = ready.value
    const current: Partial<VoiceSettings> = again ? { ...voiceBar } : {}
    let configured: ConfiguredDefaults = current
    try {
      const res = await $fetch<{ generationDefaults: ConfiguredDefaults }>('/api/settings/generation-defaults')
      configured = res.generationDefaults ?? {}
    } catch {
      // configured defaults are optional
    }
    const selected = again ? genSettings.value : last
    const resolved: VoiceSettings = {
      voiceId: selected.voiceId ?? configured.voiceId ?? (current.voiceId || undefined) ?? refs.catalog.value.voices[0]?.id ?? '',
      // #240: no fixed fallback model; without a Gateway model none is selected.
      model: selected.model ?? configured.model ?? (current.model || undefined) ?? refs.catalog.value.models[0]?.id ?? '',
      format: (selected.format ?? configured.format ?? 'mp3') as Format,
      speed: selected.speed ?? 1,
    }
    for (const field of unchosenFields()) copyField(field, resolved, voiceBar)
    if (reconcileVoice && !changedDuringLoad.has('voiceId')) {
      resolved.voiceId = reconcileVoice({ ...voiceBar })
      if (resolved.voiceId !== voiceBar.voiceId) {
        voiceBar.voiceId = resolved.voiceId
        setGenSetting('voiceId', resolved.voiceId)
      }
    }
    for (const [item, fields] of unresolvedItems) {
      for (const field of fields) copyField(field, resolved, item)
    }
    unresolvedItems.clear()
    changedDuringLoad.clear()
    ready.value = true
  }

  function unchosenFields(): Field[] {
    return FIELDS.filter((field) => !changedDuringLoad.has(field))
  }

  /** Call for items that just took the voice bar's values; does nothing once resolved. */
  function fillWhenResolved(items: QueueItem[]) {
    if (ready.value) return
    for (const item of items) unresolvedItems.set(item, unchosenFields())
  }

  function set<K extends Field>(field: K, value: VoiceSettings[K]) {
    if (!ready.value) changedDuringLoad.add(field)
    voiceBar[field] = value
    setGenSetting(field, value)
  }

  return { ready, resolve, set, fillWhenResolved, whenResolved }
}
