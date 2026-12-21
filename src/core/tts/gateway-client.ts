import OpenAI from 'openai'
import { mapConnectionError } from '../settings/api-key'
import { mergeSpeechCatalog, type ConnectionTestCode, type GatewayRate, type SpeechCatalog } from './catalog'
import { VOICES } from './provider'

const DEFAULT_TIMEOUT_MS = 10_000

export interface SpeechGatewayModel {
  id: string
  label?: string
  mode?: string
  provider?: string
  /** The model's own voices from `model_info.voices`; omitted when missing or empty. */
  voices?: SpeechGatewayVoice[]
}

export interface SpeechGatewayVoice {
  id: string
  label?: string
}

export interface SpeechGatewayClient {
  listModels(): Promise<SpeechGatewayModel[]>
  listRates(): Promise<Record<string, GatewayRate>>
}

export interface SpeechGatewayClientDeps {
  apiKey: string
  baseURL: string
  openai?: { models: { list: () => Promise<{ data: Array<{ id: string }> }> } }
  fetch?: typeof fetch
  timeoutMs?: number
}

/** Typed catalog-discovery failure. Never includes the API key. */
export class GatewayDiscoveryError extends Error {
  readonly code: ConnectionTestCode

  constructor(code: ConnectionTestCode, message?: string) {
    super(message ?? code)
    this.name = 'GatewayDiscoveryError'
    this.code = code
  }
}

interface ModelInfoRow {
  model_name?: unknown
  model_info?: unknown
  litellm_params?: unknown
}

interface ModelInfoPayload {
  data?: unknown
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function parseInfoRows(payload: unknown): ModelInfoRow[] {
  const root = asRecord(payload)
  const data = root?.data
  if (!Array.isArray(data)) return []
  return data.filter((row): row is ModelInfoRow => asRecord(row) !== undefined)
}

function infoMode(row: ModelInfoRow): string | undefined {
  const info = asRecord(row.model_info)
  return typeof info?.mode === 'string' ? info.mode : undefined
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function infoProvider(row: ModelInfoRow): string | undefined {
  const info = asRecord(row.model_info)
  const fromInfo = trimmedString(info?.litellm_provider)
  if (fromInfo) return fromInfo
  const params = asRecord(row.litellm_params)
  return trimmedString(params?.custom_llm_provider)
}

function infoRates(row: ModelInfoRow): GatewayRate | undefined {
  const info = asRecord(row.model_info)
  if (!info) return undefined
  const rate: GatewayRate = {}
  const input = finiteNumber(info.input_cost_per_character)
  const output = finiteNumber(info.output_cost_per_character)
  const perSecond = finiteNumber(info.output_cost_per_second)
  if (input !== undefined) rate.inputCostPerCharacter = input
  if (output !== undefined) rate.outputCostPerCharacter = output
  if (perSecond !== undefined) rate.outputCostPerSecond = perSecond
  return Object.keys(rate).length > 0 ? rate : undefined
}

function infoVoices(row: ModelInfoRow): SpeechGatewayVoice[] {
  const listed = asRecord(row.model_info)?.voices
  if (!Array.isArray(listed)) return []
  const voices: SpeechGatewayVoice[] = []
  for (const item of listed) {
    if (typeof item === 'string' && item.trim()) {
      voices.push({ id: item, label: item })
      continue
    }
    const rec = asRecord(item)
    if (typeof rec?.id === 'string' && rec.id.trim()) {
      voices.push({
        id: rec.id,
        label: typeof rec.label === 'string' && rec.label.trim() ? rec.label : rec.id,
      })
    }
  }
  return voices
}

function wrapDiscovery(err: unknown): GatewayDiscoveryError {
  if (err instanceof GatewayDiscoveryError) return err
  return new GatewayDiscoveryError(
    mapConnectionError(err),
    err instanceof Error ? err.message : undefined,
  )
}

/**
 * Injectable speech-gateway catalog client. Default adapter: SDK `models.list()`
 * plus optional `GET {baseURL}/model/info`. A 404 on `/model/info` means the
 * gateway does not publish extra metadata — not a catalog error.
 */
export function createSpeechGatewayClient(deps: SpeechGatewayClientDeps): SpeechGatewayClient {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fetchFn = deps.fetch ?? fetch
  const openai =
    deps.openai ??
    new OpenAI({ apiKey: deps.apiKey, baseURL: deps.baseURL, timeout: timeoutMs })
  const infoUrl = `${deps.baseURL.replace(/\/$/, '')}/model/info`

  let infoPromise: Promise<ModelInfoRow[] | null> | undefined

  async function loadInfo(): Promise<ModelInfoRow[] | null> {
    if (!infoPromise) {
      infoPromise = (async () => {
        try {
          const response = await fetchFn(infoUrl, {
            headers: { Authorization: `Bearer ${deps.apiKey}` },
            signal: AbortSignal.timeout(timeoutMs),
          })
          if (response.status === 404) return null
          if (!response.ok) {
            throw new GatewayDiscoveryError(mapConnectionError({ status: response.status }))
          }
          const payload = (await response.json()) as ModelInfoPayload
          return parseInfoRows(payload)
        } catch (err) {
          throw wrapDiscovery(err)
        }
      })()
    }
    return infoPromise
  }

  return {
    async listModels() {
      try {
        const listed = await openai.models.list()
        const rows = await loadInfo()
        const byName = new Map<string, ModelInfoRow>()
        for (const row of rows ?? []) {
          if (typeof row.model_name === 'string') byName.set(row.model_name, row)
        }
        return listed.data.map((model) => {
          const row = byName.get(model.id)
          const mode = row ? infoMode(row) : undefined
          const provider = row ? infoProvider(row) : undefined
          const voices = row ? infoVoices(row) : []
          return {
            id: model.id,
            ...(mode ? { mode } : {}),
            ...(provider ? { provider } : {}),
            ...(voices.length > 0 ? { voices } : {}),
          }
        })
      } catch (err) {
        throw wrapDiscovery(err)
      }
    },

    async listRates() {
      const rows = await loadInfo()
      if (!rows) return {}
      const rates: Record<string, GatewayRate> = {}
      for (const row of rows) {
        if (typeof row.model_name !== 'string') continue
        const rate = infoRates(row)
        if (rate) rates[row.model_name] = rate
      }
      return rates
    },
  }
}

/**
 * The Generate catalog: the built-in voices merged with what the Gateway lists; models come only
 * from the Gateway (#240). No address gives NO_BASE_URL, no key NO_KEY, a discovery failure its
 * error code, each with no model. Only an address and a key make a request.
 */
export async function loadSpeechCatalog(
  deps: Omit<SpeechGatewayClientDeps, 'apiKey' | 'baseURL'> & { apiKey?: string; baseURL?: string },
): Promise<SpeechCatalog> {
  const builtins = { builtinVoices: VOICES }
  // #238: without an address nothing is asked; the page disables generating.
  const { apiKey, baseURL } = deps
  if (!baseURL) return { ...mergeSpeechCatalog({ ...builtins, catalogError: 'NO_BASE_URL' }), rates: {} }
  if (!apiKey) return { ...mergeSpeechCatalog({ ...builtins, catalogError: 'NO_KEY' }), rates: {} }
  try {
    const client = createSpeechGatewayClient({ ...deps, apiKey, baseURL })
    const [gatewayModels, rates] = await Promise.all([client.listModels(), client.listRates()])
    return { ...mergeSpeechCatalog({ ...builtins, gatewayModels }), rates }
  } catch (err) {
    const catalogError = err instanceof GatewayDiscoveryError ? err.code : 'UNKNOWN'
    return { ...mergeSpeechCatalog({ ...builtins, catalogError }), rates: {} }
  }
}
