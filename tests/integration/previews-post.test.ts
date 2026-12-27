import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TtsProvider } from '../../src/core/tts/provider'

// pcsontos/issue-tracker#261: POST /api/previews. Runs the real route handler; only what Nitro
// auto-imports and the Gateway behind the container are replaced. The container offers no Library,
// so a Preview that tried to store something would fail here.

let asked: Parameters<TtsProvider['synthesize']>[0][]
let refusal: string | undefined
const audio = Buffer.from('the-audio')
vi.mock('../../server/utils/container', () => ({
  getTtsProvider: (): TtsProvider => ({
    async synthesize(input) {
      asked.push(input)
      if (refusal) throw new Error(refusal)
      return audio
    },
  }),
}))

interface FakeEvent { body: unknown; headers: Record<string, string>; node: { res: { statusCode: number } } }
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('readBody', async (event: FakeEvent) => event.body)
vi.stubGlobal('setResponseHeader', (event: FakeEvent, name: string, value: string) => {
  event.headers[name] = value
})
afterAll(() => vi.unstubAllGlobals())

async function post(body: unknown) {
  const { default: route } = await import('../../server/api/previews.post')
  const event: FakeEvent = { body, headers: {}, node: { res: { statusCode: 200 } } }
  const answer = await (route as unknown as (event: FakeEvent) => Promise<unknown>)(event)
  return { status: event.node.res.statusCode, type: event.headers['Content-Type'], answer }
}
const request = { text: 'Jó napot!', voiceId: 'nova', model: 'gpt-4o-mini-tts', format: 'flac', instructions: 'Speak clearly' }

beforeEach(() => {
  asked = []
  refusal = undefined
})

describe('POST /api/previews', () => {
  it('answers with the audio in the asked format', async () => {
    expect(await post(request)).toEqual({ status: 200, type: 'audio/flac', answer: audio })
    expect(asked).toEqual([expect.objectContaining(request)])
  })

  it('takes MP3 as the format when none is given', async () => {
    expect(await post({ ...request, format: undefined })).toMatchObject({ status: 200, type: 'audio/mpeg' })
  })

  it.each([
    ['no body', undefined, 'EMPTY_INPUT'],
    ['an empty text', { ...request, text: ' ' }, 'EMPTY_INPUT'],
    ['Markup the format does not allow', { ...request, text: 'a [pause 1s] b' }, 'INVALID_FORMAT'],
  ])('refuses %s without asking the Gateway', async (_name, body, code) => {
    expect(await post(body)).toMatchObject({ status: 400, answer: { error: { code } } })
    expect(asked).toHaveLength(0)
  })

  it('passes on why the Gateway failed', async () => {
    refusal = 'rate limit'
    expect(await post(request)).toMatchObject({
      status: 502, answer: { error: { code: 'PROVIDER_UNAVAILABLE', message: expect.stringContaining('rate limit') } },
    })
  })
})
