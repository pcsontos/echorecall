import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileAudioStore } from '../../src/core/library/audio-store'
import { LibraryService } from '../../src/core/library/library-service'
import { PreviewStore } from '../../src/core/previews/preview-store'
import { SqliteGenerationRepository } from '../../src/core/library/sqlite-repository'
import type { TtsProvider } from '../../src/core/tts/provider'

// pcsontos/issue-tracker#262: POST /api/generations with the audio of a Preview. Runs the real route
// handler over a real Library; only what Nitro auto-imports and the Gateway are replaced.

let asked: number
let library: LibraryService
let previews: PreviewStore
vi.mock('../../server/utils/container', () => ({
  getTtsProvider: (): TtsProvider => ({
    async synthesize() {
      asked++
      return Buffer.from('from-the-gateway')
    },
  }),
  getLibraryService: async () => library,
  getPreviewStore: () => previews,
}))

interface FakeEvent { body: unknown; headers: Record<string, string>; node: { res: { statusCode: number } } }
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('readBody', async (event: FakeEvent) => event.body)
vi.stubGlobal('readFormData', async (event: FakeEvent) => event.body)
vi.stubGlobal('getRequestHeader', (event: FakeEvent, name: string) => event.headers[name])
vi.stubGlobal('setResponseStatus', (event: FakeEvent, status: number) => {
  event.node.res.statusCode = status
})
afterAll(() => vi.unstubAllGlobals())

let dir: string
beforeEach(async () => {
  asked = 0
  dir = await mkdtemp(join(tmpdir(), 'echorecall-post-audio-'))
  library = new LibraryService(new SqliteGenerationRepository(join(dir, 'echorecall.db')), new FileAudioStore(dir))
  previews = new PreviewStore(dir)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

async function send(body: unknown, headers: Record<string, string>) {
  const { default: route } = await import('../../server/api/generations.post')
  const event: FakeEvent = { body, headers, node: { res: { statusCode: 200 } } }
  const answer = await (route as unknown as (event: FakeEvent) => Promise<Record<string, unknown>>)(event)
  return { status: event.node.res.statusCode, answer }
}
const request = { text: 'Jó napot!', voiceId: 'nova', model: 'tts-1', format: 'mp3', metadata: { title: 'Köszönés', artist: 'Me' } }
function post(fields: object, audio?: Blob | string, headers: Record<string, string> = {}) {
  const form = new FormData()
  form.set('request', JSON.stringify(fields))
  if (audio !== undefined) form.set('audio', audio)
  return send(form, { 'content-type': 'multipart/form-data; boundary=x', ...headers })
}
const MIB = 1024 * 1024

describe('POST /api/generations with audio', () => {
  it.each(['mp3', 'pcm'])('saves %s audio as it was sent, with its Tags and Source text, without the Gateway', async (format) => {
    const audio = new Uint8Array([0, 255, 13, 10, 45, 45, 0, 128])
    const { status, answer } = await post({ ...request, format, speed: 1.25 }, new Blob([audio]))
    expect(status).toBe(201)
    expect(asked).toBe(0)
    const id = answer.id as string
    expect(library.get(id)).toMatchObject({
      text: 'Jó napot!', voiceId: 'nova', model: 'tts-1', format, speed: 1.25, metadata: { title: 'Köszönés', artist: 'Me' },
    })
    expect([...await library.readAudio(id)]).toEqual([...audio])
  })

  it.each<[string, object, Blob | string | undefined, number, string]>([
    ['empty audio', {}, new Blob([]), 400, 'EMPTY_INPUT'],
    ['no audio', {}, undefined, 400, 'EMPTY_INPUT'],
    ['text in place of the audio', {}, 'not a file', 400, 'EMPTY_INPUT'],
    ['oversized audio', {}, new Blob([new Uint8Array(256 * MIB + 1)]), 413, 'UPLOAD_TOO_LARGE'],
    ['an empty text', { text: ' ' }, new Blob(['a']), 400, 'EMPTY_INPUT'],
    ['an illegal Voice', { voiceId: '@@@' }, new Blob(['a']), 400, 'INVALID_VOICE'],
    ['no Model', { model: undefined }, new Blob(['a']), 400, 'INVALID_MODEL'],
    ['an unknown Format', { format: 'm4b' }, new Blob(['a']), 400, 'INVALID_FORMAT'],
    ['Markup the Format does not allow', { text: 'a [pause 1s] b', format: 'flac' }, new Blob(['a']), 400, 'INVALID_FORMAT'],
  ])('refuses %s, saves nothing and does not ask the Gateway', async (_name, fields, audio, status, code) => {
    expect(await post({ ...request, ...fields }, audio)).toMatchObject({ status, answer: { error: { code } } })
    expect(library.list().rows).toHaveLength(0)
    expect(asked).toBe(0)
  })

  it('refuses a request announced as oversized before reading it', async () => {
    const { status } = await send(undefined, { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(300 * MIB) })
    expect(status).toBe(413)
  })

  it('still generates a request without audio through the Gateway', async () => {
    const { status, answer } = await send(request, { 'content-type': 'application/json' })
    expect(status).toBe(201)
    expect(asked).toBe(1)
    expect((await library.readAudio(answer.id as string)).toString()).toBe('from-the-gateway')
  })
})

describe('POST /api/generations with a stored Preview (pcsontos/issue-tracker#276)', () => {
  const json = { 'content-type': 'application/json' }

  it('saves the stored bytes, PCM without a WAV header, without the Gateway, and keeps the Preview', async () => {
    const audio = Buffer.from([0, 255, 13, 10, 0, 128])
    const pcm = { ...request, format: 'pcm' }
    const previewId = await previews.save(pcm, audio)
    const { status, answer } = await send({ ...pcm, previewId }, json)
    expect(status).toBe(201)
    expect(asked).toBe(0)
    expect(await library.readAudio(answer.id as string)).toEqual(audio)
    expect(previews.find([previewId])).toHaveLength(1)
  })

  it.each<[string, unknown]>([
    ['unknown', '11111111-2222-4333-8444-555555555555'],
    ['outside previews/', '../audio/secret'],
    ['empty', ''],
    ['not a text', { $gt: '' }],
    ['null', null],
  ])('refuses an id that is %s, saves nothing and does not ask the Gateway', async (_name, previewId) => {
    expect(await send({ ...request, previewId }, json)).toMatchObject({ status: 404, answer: { error: { code: 'PREVIEW_NOT_FOUND' } } })
    expect(library.list().rows).toHaveLength(0)
    expect(asked).toBe(0)
  })

  it('refuses a Preview whose file is gone', async () => {
    const previewId = await previews.save(request, Buffer.from('a'))
    await rm(join(dir, 'previews'), { recursive: true })
    expect(await send({ ...request, previewId }, json)).toMatchObject({ status: 404, answer: { error: { code: 'PREVIEW_NOT_FOUND' } } })
    expect(asked).toBe(0)
  })
})
