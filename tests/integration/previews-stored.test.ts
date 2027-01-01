import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PreviewStore } from '../../src/core/previews/preview-store'

// pcsontos/issue-tracker#276: which stored Previews there are, and playing one. Runs the real route
// handlers over a real store; only what Nitro auto-imports is replaced.

let dir: string
let store: PreviewStore
vi.mock('../../server/utils/container', () => ({ getPreviewStore: () => store }))

interface FakeEvent { body?: unknown; id?: string; query?: Record<string, unknown>; headers: Record<string, string>; node: { res: { statusCode: number } } }
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('readBody', async (event: FakeEvent) => event.body)
vi.stubGlobal('getQuery', (event: FakeEvent) => event.query)
vi.stubGlobal('getRouterParam', (event: FakeEvent) => event.id)
vi.stubGlobal('setResponseHeader', (event: FakeEvent, name: string, value: string) => {
  event.headers[name] = value
})
afterAll(() => vi.unstubAllGlobals())

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'echorecall-previews-'))
  store = new PreviewStore(dir)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

async function call(route: unknown, given: Partial<FakeEvent>) {
  const event: FakeEvent = { headers: {}, node: { res: { statusCode: 200 } }, ...given }
  const answer = await (route as (event: FakeEvent) => Promise<unknown>)(event)
  return { status: event.node.res.statusCode, type: event.headers['Content-Type'], answer }
}
const lookup = async (body: unknown) => call((await import('../../server/api/previews/lookup.post')).default, { body })
const play = async (id: string) => call((await import('../../server/api/previews/[id]/audio.get')).default, { id })
const request = { text: 'Jó napot!', voiceId: 'nova', model: 'tts-1', format: 'mp3', speed: 1.25 }

describe('POST /api/previews/lookup', () => {
  it('answers with what the Previews it has were made from, and skips every other id', async () => {
    const kept = await store.save(request, Buffer.from('a'))
    const { status, answer } = await lookup({ ids: ['11111111-2222-4333-8444-555555555555', kept, '../echorecall.db', 5, null] })
    expect(status).toBe(200)
    expect(answer).toEqual({ previews: [expect.objectContaining({ id: kept, ...request })] })
  })

  it('does not count a Preview whose file is gone', async () => {
    const id = await store.save(request, Buffer.from('a'))
    await rm(join(dir, 'previews', `${id}.mp3`))
    expect((await lookup({ ids: [id] })).answer).toEqual({ previews: [] })
  })

  it('says whether there is a Preview of a `request` too, only when asked (pcsontos/issue-tracker#281)', async () => {
    await store.save(request, Buffer.from('a'))
    expect((await lookup({ ids: [], request })).answer).toEqual({ previews: [], requestStored: true })
    expect((await lookup({ ids: [], request: { ...request, text: 'Más' } })).answer).toEqual({ previews: [], requestStored: false })
  })

  it.each([[undefined], [{}], [{ ids: 'x' }]])('answers %j with none', async (body) => {
    expect(await lookup(body)).toMatchObject({ status: 200, answer: { previews: [] } })
  })
})

describe('GET /api/previews/:id/audio', () => {
  it('answers with the stored audio', async () => {
    const id = await store.save(request, Buffer.from('the-audio'))
    expect(await play(id)).toEqual({ status: 200, type: 'audio/mpeg', answer: Buffer.from('the-audio') })
  })

  it('makes PCM playable as WAV', async () => {
    const id = await store.save({ ...request, format: 'pcm' }, Buffer.from('the-audio'))
    const { type, answer } = await play(id)
    expect(type).toBe('audio/wav')
    expect((answer as Buffer).toString('latin1')).toMatch(/^RIFF.*the-audio$/s)
  })

  it.each(['11111111-2222-4333-8444-555555555555', '../../echorecall.db', ''])('refuses the id "%s"', async (id) => {
    expect(await play(id)).toMatchObject({ status: 404, answer: { error: { code: 'PREVIEW_NOT_FOUND' } } })
  })
})

// pcsontos/issue-tracker#280
describe('GET /api/previews', () => {
  const itemId = '11111111-2222-4333-8444-555555555555'
  const list = async (query: Record<string, unknown>) => {
    const { status, answer } = await call((await import('../../server/api/previews.get')).default, { query })
    expect(status).toBe(200)
    return answer as { previews: { id: string; createdAt: string }[]; total: number; more: boolean }
  }

  it('answers with those of one item, and how many there are in all', async () => {
    const own = await store.save(request, Buffer.from('a'), itemId)
    const carried = await store.save(request, Buffer.from('a'))
    await store.save(request, Buffer.from('a'))
    const { previews, total, more } = await list({ itemId, carriedId: carried })
    expect(previews.map(({ id }) => id).sort()).toEqual([own, carried].sort())
    expect(previews.find(({ id }) => id === own)).toEqual({ id: own, itemId, ...request, createdAt: expect.any(String) })
    expect({ total, more }).toEqual({ total: 3, more: false })

    const before = await store.save(request, Buffer.from('a'))
    expect((await list({ itemId, carriedId: [carried, before] })).previews).toHaveLength(3)
  })

  it('answers with 50 of all, then with the rest, also after a restart', async () => {
    const made = []
    for (let i = 0; i < 52; i++) made.push(await store.save(request, Buffer.from('a')))
    const first = await list({})
    expect(first).toMatchObject({ total: 52, more: true })
    expect(first.previews).toHaveLength(50)
    store = new PreviewStore(dir)
    expect(await list({})).toEqual(first)
    const { id, createdAt } = first.previews.at(-1)!
    const rest = await list({ beforeId: id, beforeTime: createdAt })
    expect(rest.more).toBe(false)
    expect([...first.previews, ...rest.previews].map((p) => p.id).sort()).toEqual(made.sort())
  })

  it.each([[{ itemId: ['x', 'y'] }], [{ itemId: '../x' }], [{ beforeId: ['x'], beforeTime: ['y'] }]])('takes %j without an error', async (query) => {
    expect(await list(query)).toEqual({ previews: [], total: 0, more: false })
  })
})
