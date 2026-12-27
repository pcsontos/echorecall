/** One selectable voice or model in the merged Generate catalog. */
export interface CatalogEntry {
  id: string
  label: string
  /** `builtin`: an OpenAI voice, the fallback for a model without its own list. Models are never built in (#240). */
  source: 'builtin' | 'gateway' | 'retained'
  /** Explicit TTS provider. Models only; omitted voices stay ungrouped. */
  provider?: string
}

/** OpenAI's provider id, listed first among the providers. */
export const BUILTIN_MODEL_PROVIDER = 'openai'

/** Models with no gateway-reported provider. */
export const OTHER_MODEL_PROVIDER = 'other'

/** Gateway-reported pre-generation rate fields for a model id. */
export interface GatewayRate {
  inputCostPerCharacter?: number
  outputCostPerCharacter?: number
  outputCostPerSecond?: number
}

/** Why catalog discovery or Test Connection failed. */
export type ConnectionTestCode = 'NO_BASE_URL' | 'NO_KEY' | 'UNREACHABLE' | 'UNAUTHORIZED' | 'TIMEOUT' | 'UNKNOWN'

/** Merged Generate catalog plus optional gateway rates and discovery error. */
export interface SpeechCatalog {
  /** Built-in voices, then every Gateway voice of any model (de-duplicated). */
  voices: CatalogEntry[]
  /** Only the Gateway's speech models (#240); empty when it lists none or cannot be asked. */
  models: CatalogEntry[]
  /** Each Gateway model's own voices (`model_info.voices`), only where the list is not empty. */
  voicesByModel: Record<string, CatalogEntry[]>
  rates: Record<string, GatewayRate>
  catalogError?: ConnectionTestCode
}

/** Outcome of Settings Test Connection. Never includes the API key. */
export type ConnectionTestResult = { ok: true } | { ok: false; code: ConnectionTestCode }

const SPEECH_MODES = new Set(['audio_speech', 'audio'])

interface GatewayModelInput {
  id: string
  label?: string
  mode?: string
  provider?: string
  voices?: readonly { id: string; label?: string }[]
}

export interface MergeSpeechCatalogInput {
  builtinVoices: readonly { id: string; label: string }[]
  gatewayModels?: readonly GatewayModelInput[]
  retainedVoiceId?: string
  retainedModel?: string
  catalogError?: SpeechCatalog['catalogError']
}

function filterGatewayModels(models: readonly GatewayModelInput[]): readonly GatewayModelInput[] {
  const anyMode = models.some((model) => model.mode)
  if (!anyMode) return models
  return models.filter((model) => model.mode !== undefined && SPEECH_MODES.has(model.mode))
}

function entry(
  id: string,
  label: string,
  source: CatalogEntry['source'],
  provider?: string,
): CatalogEntry {
  const trimmed = provider?.trim()
  return trimmed ? { id, label, source, provider: trimmed } : { id, label, source }
}

/** Provider id used for grouping: explicit field, else `other`. */
export function modelProviderOf(entry: CatalogEntry): string {
  const provider = entry.provider?.trim()
  return provider ? provider : OTHER_MODEL_PROVIDER
}

/** Distinct providers: openai first, then catalog order, `other` last. */
export function listModelProviders(models: readonly CatalogEntry[]): string[] {
  const rest: string[] = []
  const seen = new Set<string>()
  let hasOpenai = false
  let hasOther = false
  for (const model of models) {
    const provider = modelProviderOf(model)
    if (provider === BUILTIN_MODEL_PROVIDER) {
      hasOpenai = true
      continue
    }
    if (provider === OTHER_MODEL_PROVIDER) {
      hasOther = true
      continue
    }
    if (seen.has(provider)) continue
    seen.add(provider)
    rest.push(provider)
  }
  const result: string[] = []
  if (hasOpenai) result.push(BUILTIN_MODEL_PROVIDER)
  result.push(...rest)
  if (hasOther) result.push(OTHER_MODEL_PROVIDER)
  return result
}

export function modelsForProvider(
  models: readonly CatalogEntry[],
  provider: string,
): CatalogEntry[] {
  return models.filter((entry) => modelProviderOf(entry) === provider)
}

export function firstModelIdForProvider(
  models: readonly CatalogEntry[],
  provider: string,
): string | undefined {
  return modelsForProvider(models, provider)[0]?.id
}

/** The voices to offer for a model: its own Gateway list, else the built-in voices. */
export function voicesForModel(
  catalog: Pick<SpeechCatalog, 'voices' | 'voicesByModel'>,
  model: string,
): CatalogEntry[] {
  return catalog.voicesByModel[model] ?? catalog.voices.filter((voice) => voice.source === 'builtin')
}

/** Whether the model's own list lacks this voice. Without such a list nobody can tell: false. */
export function modelLacksVoice(
  catalog: Pick<SpeechCatalog, 'voicesByModel' | 'catalogError'>,
  model: string,
  voiceId: string,
): boolean {
  const own = catalog.catalogError ? undefined : catalog.voicesByModel[model]
  return own !== undefined && own.length > 0 && !own.some((voice) => voice.id === voiceId)
}

/**
 * Pure Generate-catalog merge. Voices: built-in first, gateway-only append, case-sensitive
 * de-dupe (builtin wins). Models: the Gateway's speech models only (#240). Optional retained
 * current/imported ids; on catalogError the Gateway's entries are ignored.
 */
export function mergeSpeechCatalog(
  input: MergeSpeechCatalogInput,
): Pick<SpeechCatalog, 'voices' | 'models' | 'voicesByModel' | 'catalogError'> {
  const voices: CatalogEntry[] = input.builtinVoices.map((voice) =>
    entry(voice.id, voice.label, 'builtin'),
  )
  const models: CatalogEntry[] = []
  const voiceIds = new Set(voices.map((voice) => voice.id))
  const modelIds = new Set<string>()
  const voicesByModel: Record<string, CatalogEntry[]> = {}

  if (!input.catalogError) {
    for (const model of filterGatewayModels(input.gatewayModels ?? [])) {
      const own = (model.voices ?? []).map((voice) => entry(voice.id, voice.label ?? voice.id, 'gateway'))
      if (own.length > 0) voicesByModel[model.id] = own
      for (const voice of own) {
        if (voiceIds.has(voice.id)) continue
        voices.push(voice)
        voiceIds.add(voice.id)
      }
      if (modelIds.has(model.id)) continue
      models.push(entry(model.id, model.label ?? model.id, 'gateway', model.provider))
      modelIds.add(model.id)
    }
  }

  const retainedVoice = input.retainedVoiceId?.trim()
  if (retainedVoice && !voiceIds.has(retainedVoice)) {
    voices.push(entry(retainedVoice, retainedVoice, 'retained'))
  }
  const retainedModel = input.retainedModel?.trim()
  if (retainedModel && !modelIds.has(retainedModel)) {
    models.push(entry(retainedModel, retainedModel, 'retained'))
  }

  return input.catalogError
    ? { voices, models, voicesByModel, catalogError: input.catalogError }
    : { voices, models, voicesByModel }
}
