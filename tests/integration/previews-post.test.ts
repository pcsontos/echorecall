import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PreviewStore } from '../../src/core/previews/preview-store'
import type { TtsProvider } from '../../src/core/tts/provider'

// pcsontos/issue-tracker#261, #276: POST /api/previews. Runs the real route handler over a real store;
// only what Nitro auto-imports and the Gateway behind the container are replaced.

let asked: Parameters<TtsProvider['synthesize']>[0][]
let refusal: string | undefined
let audio = Buffer.from('the-audio')
/** The saved limits of the stored Previews, if any. */
let limits: string | undefined
let dir: string
let store: PreviewStore
vi.mock('../../server/utils/container', () => ({
  getPreviewStore: () => store,
  getAppConfigRepository: () => ({ get: (key: string) => (key === 'preview_limits' ? limits : undefined) }),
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
  return { status: event.node.res.statusCode, type: event.headers['Content-Type'], id: event.headers['X-Preview-Id'], answer }
}
const request = { text: 'Jó napot!', voiceId: 'nova', model: 'gpt-4o-mini-tts', format: 'flac', instructions: 'Speak clearly' }

beforeEach(async () => {
  asked = []
  refusal = undefined
  limits = undefined
  audio = Buffer.from('the-audio')
  dir = await mkdtemp(join(tmpdir(), 'echorecall-previews-'))
  store = new PreviewStore(dir)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('POST /api/previews', () => {
  it('answers with the audio in the asked format', async () => {
    expect(await post(request)).toMatchObject({ status: 200, type: 'audio/flac', answer: audio })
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

  const itemId = '11111111-2222-4333-8444-555555555555'

  it('stores each Preview of the same request separately, with what it was made from and for', async () => {
    const first = await post({ ...request, itemId })
    const second = await post({ ...request, itemId })
    expect(first.id).not.toBe(second.id)
    // A restart deletes nothing.
    const found = new PreviewStore(dir).find([first.id!, second.id!])
    expect(found).toEqual([first, second].map(({ id }) => ({ id, itemId, createdAt: expect.any(String), ...request })))
    expect(await store.readAudio(second.id)).toEqual({ format: 'flac', bytes: audio })
    expect(await readdir(join(dir, 'previews'))).toHaveLength(2)
  })

  // pcsontos/issue-tracker#284
  it('stores a take that is byte for byte the current Preview no second time, and answers with its id', async () => {
    const { id } = await post({ ...request, itemId })
    expect(await post({ ...request, itemId, currentId: id })).toEqual({ status: 200, type: 'audio/flac', id, answer: audio })
    expect(asked.at(-1)).not.toHaveProperty('currentId')
    expect(await readdir(join(dir, 'previews'))).toHaveLength(1)
  })

  it('keeps the current Preview it answers with, even if it is over the age limit by now', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T08:00:00Z') })
    try {
      const { id } = await post(request)
      limits = JSON.stringify({ maxDays: 1, maxMb: 0 })
      vi.setSystemTime(new Date('2027-01-03T08:00:00Z'))
      expect((await post({ ...request, currentId: id })).id).toBe(id)
      expect(store.find([id])).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['differs from the current Preview', (id: string) => id, 'another-audio'],
    ['has no current Preview left to be compared with', () => itemId, 'the-audio'],
    ['comes with a malformed current id', () => ({ evil: true }), 'the-audio'],
  ])('stores a take that %s', async (_name, currentId, made) => {
    const first = await post(request)
    audio = Buffer.from(made)
    const second = await post({ ...request, currentId: currentId(first.id!) })
    expect(second.id).not.toBe(first.id)
    expect((await store.readAudio(second.id)).bytes).toEqual(audio)
    expect(await readdir(join(dir, 'previews'))).toHaveLength(2)
  })

  it('stores no id of a Queue item that is not one', async () => {
    const { id } = await post({ ...request, itemId: { evil: true } })
    expect(store.find([id])[0]).not.toHaveProperty('itemId')
  })

  it('stores nothing when the Gateway failed', async () => {
    refusal = 'rate limit'
    expect((await post(request)).id).toBeUndefined()
    await expect(readdir(join(dir, 'previews'))).rejects.toThrow()
  })

  it('still answers with the audio, without an id, when it cannot be stored', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await writeFile(join(dir, 'previews'), 'a file where the folder should be')
    expect(await post(request)).toEqual({ status: 200, type: 'audio/flac', id: undefined, answer: audio })
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})
