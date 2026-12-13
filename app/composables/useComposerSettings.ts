import type { Format, Model, SpeechCatalog } from '#core/client'
import type { Ref } from 'vue'

type Field = 'voiceId' | 'model' | 'format'
type ConfiguredDefaults = { voiceId?: string; model?: string; format?: string }

/**
 * Voice / Model / Format for the v2 Composer (#120). Each resolves on mount as
 * last-selected (`genSettings`) → configured default (GET /api/settings/generation-defaults)
 * → built-in fallback, the same order as the old Generate page. A choice the user makes
 * while the defaults request is pending is never overwritten by that resolution, and every
 * explicit choice is remembered as the new last-selected value.
 */
export function useComposerSettings(refs: {
  voiceId: Ref<string>
  model: Ref<Model>
  format: Ref<Format>
  catalog: Ref<SpeechCatalog>
}) {
  const { genSettings, setGenSetting } = useViewPreferences()
  const ready = ref(false)
  const changedDuringLoad = new Set<Field>()

  async function resolve() {
    let configured: ConfiguredDefaults = {}
    try {
      const res = await $fetch<{ generationDefaults: ConfiguredDefaults }>('/api/settings/generation-defaults')
      configured = res.generationDefaults ?? {}
    } catch {
      // configured defaults are optional
    }
    const last = genSettings.value
    if (!changedDuringLoad.has('voiceId')) {
      refs.voiceId.value = last.voiceId ?? configured.voiceId ?? refs.catalog.value.voices[0]?.id ?? ''
    }
    if (!changedDuringLoad.has('model')) {
      refs.model.value = (last.model ?? configured.model ?? 'gpt-4o-mini-tts') as Model
    }
    if (!changedDuringLoad.has('format')) {
      refs.format.value = (last.format ?? configured.format ?? 'mp3') as Format
    }
    ready.value = true
  }

  function set(field: 'voiceId', value: string): void
  function set(field: 'model', value: Model): void
  function set(field: 'format', value: Format): void
  function set(field: Field, value: string) {
    if (!ready.value) changedDuringLoad.add(field)
    if (field === 'voiceId') refs.voiceId.value = value
    else if (field === 'model') refs.model.value = value as Model
    else refs.format.value = value as Format
    setGenSetting(field, value)
  }

  return { resolve, set }
}
