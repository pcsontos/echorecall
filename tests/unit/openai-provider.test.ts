import { beforeEach, describe, expect, it, vi } from 'vitest'

const { OpenAIMock } = vi.hoisted(() => ({ OpenAIMock: vi.fn() }))

vi.mock('openai', () => ({ default: OpenAIMock }))

// Unit coverage for the OpenAI SDK constructor options (009 · US1): the Gateway
// `baseURL` is always passed through, so the SDK never falls back to its public
// OpenAI default or to OPENAI_BASE_URL (#238). No network calls.

beforeEach(() => {
  OpenAIMock.mockReset()
})

async function provider() {
  const { OpenAiTtsProvider } = await import('../../src/core/tts/openai-provider')
  return OpenAiTtsProvider
}

describe('OpenAiTtsProvider SDK construction', () => {
  it('passes the baseURL through to the SDK constructor', async () => {
    const OpenAiTtsProvider = await provider()
    new OpenAiTtsProvider({ apiKey: 'sk-test', baseURL: 'http://localhost:4000/v1' })
    expect(OpenAIMock).toHaveBeenCalledTimes(1)
    expect(OpenAIMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        apiKey: 'sk-test',
        baseURL: 'http://localhost:4000/v1',
      }),
    )
  })
})
