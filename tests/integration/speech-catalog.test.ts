import { describe, expect, it, vi } from 'vitest'
import { loadSpeechCatalog } from '../../src/core/tts/gateway-client'

// GET /api/tts/catalog (#228): the chain the route runs — Gateway models.list +
// /model/info → per-model voices → merged catalog — against a stubbed Gateway that
// lists voices (model_info.voices) for one model and none for another.

const BASE_URL = 'http://localhost:4000/v1'

function stubGateway(info: unknown) {
  return {
    apiKey: 'sk-test',
    baseURL: BASE_URL,
    openai: {
      models: {
        list: vi.fn(async () => ({
          data: [{ id: 'voicestudio-omnivoice' }, { id: 'voicestudio-kittentts' }],
        })),
      },
    },
    fetch: vi.fn(async () => new Response(JSON.stringify(info), { status: 200 })),
  }
}

describe('GET /api/tts/catalog (core chain)', () => {
  it('gives a model its own voices from model_info.voices, and none to a model without a list', async () => {
    const catalog = await loadSpeechCatalog(
      stubGateway({
        data: [
          {
            model_name: 'voicestudio-omnivoice',
            model_info: {
              mode: 'audio_speech',
              voices: [{ id: '9c0d6e10', label: 'Magyar próba' }, { id: 'b7', label: 'Öreg mesélő' }],
            },
          },
          { model_name: 'voicestudio-kittentts', model_info: { mode: 'audio_speech' } },
        ],
      }),
    )

    expect(catalog.catalogError).toBeUndefined()
    expect(catalog.voicesByModel).toEqual({
      'voicestudio-omnivoice': [
        { id: '9c0d6e10', label: 'Magyar próba', source: 'gateway' },
        { id: 'b7', label: 'Öreg mesélő', source: 'gateway' },
      ],
    })
    // #240: exactly the Gateway's speech models, no fixed OpenAI model names.
    expect(catalog.models.map((m) => m.id)).toEqual(['voicestudio-omnivoice', 'voicestudio-kittentts'])
    expect(catalog.voices.filter((v) => v.source === 'builtin')).toHaveLength(13)
  })

  it('offers no model, with the error code, when the Gateway rejects the key', async () => {
    const gateway = stubGateway({})
    gateway.fetch = vi.fn(async () => new Response(null, { status: 401 }))
    const catalog = await loadSpeechCatalog(gateway)

    expect(catalog.catalogError).toBe('UNAUTHORIZED')
    expect(catalog.voicesByModel).toEqual({})
    expect(catalog.voices).toHaveLength(13)
    expect(catalog.models).toEqual([])
  })

  it('refuses with NO_BASE_URL, and asks nothing, when no address is set (#238)', async () => {
    const gateway = stubGateway({})
    const catalog = await loadSpeechCatalog({ ...gateway, baseURL: undefined })

    expect(catalog.catalogError).toBe('NO_BASE_URL')
    expect(catalog).toMatchObject({ voicesByModel: {}, rates: {} })
    expect(gateway.openai.models.list).not.toHaveBeenCalled()
    expect(gateway.fetch).not.toHaveBeenCalled()
  })

  it('refuses with NO_KEY, and asks nothing, when the address has no key (#240)', async () => {
    const gateway = stubGateway({})
    const catalog = await loadSpeechCatalog({ ...gateway, apiKey: undefined })

    expect(catalog.catalogError).toBe('NO_KEY')
    expect(catalog.models).toEqual([])
    expect(gateway.openai.models.list).not.toHaveBeenCalled()
    expect(gateway.fetch).not.toHaveBeenCalled()
  })
})
