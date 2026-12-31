import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PreviewStore } from '../../src/core/previews/preview-store'
import { SqliteAppConfigRepository } from '../../src/core/settings/sqlite-app-config-repository'

// pcsontos/issue-tracker#277: the limits of the stored Previews and the cleanup; #278: deleting them
// after generating. Runs the real route
// handlers and the real Nitro plugin over a real store and database; only what Nitro auto-imports and
// the Gateway are replaced.

let dir: string
let store: PreviewStore
let config: SqliteAppConfigRepository
let storeFails = false
vi.mock('../../server/utils/container', () => ({
  getPreviewStore: () => {
    if (storeFails) throw new Error('no disk')
    return store
  },
  getAppConfigRepository: () => config,
  getTtsProvider: () => ({ synthesize: async () => Buffer.alloc(1_000_000) }),
}))

interface FakeEvent { body?: unknown; headers: Record<string, string>; node: { res: { statusCode: number } } }
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('defineNitroPlugin', (plugin: unknown) => plugin)
vi.stubGlobal('readBody', async (event: FakeEvent) => event.body)
vi.stubGlobal('setResponseHeader', (event: FakeEvent, name: string, value: string) => {
  event.headers[name] = value
})
afterAll(() => vi.unstubAllGlobals())

const DAY = 86_400_000
const now = new Date('2026-12-30T12:00:00.000Z').getTime()

/** Open the store and the settings again, as a restarted server does. */
function restart() {
  store = new PreviewStore(dir)
  config = new SqliteAppConfigRepository(join(dir, 'echorecall.db'))
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now })
  storeFails = false
  dir = await mkdtemp(join(tmpdir(), 'echorecall-preview-limits-'))
  restart()
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

async function call(route: unknown, body?: unknown) {
  const event: FakeEvent = { body, headers: {}, node: { res: { statusCode: 200 } } }
  const answer = await (route as (event: FakeEvent) => Promise<unknown>)(event)
  return { status: event.node.res.statusCode, id: event.headers['X-Preview-Id'], answer }
}
const read = async () => (await call((await import('../../server/api/settings/previews.get')).default)).answer
const change = async (body: unknown) => call((await import('../../server/api/settings/previews.put')).default, body)
const preview = async () => call((await import('../../server/api/previews.post')).default, { text: 'Jó napot!', voiceId: 'nova', model: 'tts-1' })
const generatedFrom = async (body: unknown) => call((await import('../../server/api/previews/generated.post')).default, body)
const startServer = async () => ((await import('../../server/plugins/preview-cleanup')).default as unknown as () => void)()

async function saved(daysAgo: number, bytes = 1) {
  vi.setSystemTime(now - daysAgo * DAY)
  const id = await store.save({ text: 'Jó napot!', voiceId: 'nova' }, Buffer.alloc(bytes))
  vi.setSystemTime(now)
  return id
}
const files = async () => (await readdir(join(dir, 'previews'))).map((name) => name.replace('.mp3', '')).sort()

describe('the limits in /api/settings/previews', () => {
  it('are 0 until changed, one at a time, and survive a restart', async () => {
    await saved(3, 5)
    expect(await read()).toEqual({ maxDays: 0, maxMb: 0, deleteGenerated: false, count: 1, bytes: 5 })
    expect(await change({ maxDays: 15 })).toMatchObject({ status: 200, answer: { maxDays: 15, maxMb: 0, toDelete: 0 } })
    await change({ maxMb: 500 })
    restart()
    expect(await read()).toEqual({ maxDays: 15, maxMb: 500, deleteGenerated: false, count: 1, bytes: 5 })
    await change({ maxDays: 0 })
    expect(await read()).toMatchObject({ maxDays: 0, maxMb: 500 })
  })

  it.each([[null], [''], ['5'], [-1], [1.5], [true]])('refuse %j', async (value) => {
    await change({ maxDays: 15, maxMb: 500 })
    for (const body of [{ maxDays: value }, { maxMb: value }]) {
      expect(await change(body)).toMatchObject({ status: 400, answer: { error: { code: 'INVALID_PREVIEW_LIMIT' } } })
    }
    expect(await read()).toMatchObject({ maxDays: 15, maxMb: 500 })
  })

  it('change and delete nothing before the user agrees to the number of Previews to delete', async () => {
    const old = [await saved(40), await saved(30)]
    const recent = await saved(1)
    const state = { maxDays: 0, maxMb: 0, deleteGenerated: false, count: 3, bytes: 3 }
    expect(await change({ maxDays: 15 })).toMatchObject({ status: 200, answer: { ...state, toDelete: 2 } })
    expect(await read()).toEqual(state)
    expect(await files()).toEqual([...old, recent].sort())

    expect((await change({ maxDays: 15, confirmed: true })).answer).toEqual({ maxDays: 15, maxMb: 0, deleteGenerated: false, count: 1, bytes: 1, toDelete: 0 })
    expect(await files()).toEqual([recent])
  })

  it('ask only about what the change itself deletes, not about what is already due', async () => {
    await change({ maxDays: 30, maxMb: 500 })
    await saved(31)
    const [older, recent] = [await saved(20), await saved(1)]
    expect((await change({ maxMb: 0 })).answer).toMatchObject({ maxDays: 30, maxMb: 0, toDelete: 0 })
    expect(await files()).toEqual([older, recent].sort())

    await saved(31)
    expect((await change({ maxDays: 15 })).answer).toMatchObject({ maxDays: 30, toDelete: 1 })
  })

  it('keep both when they are changed at the same time', async () => {
    await Promise.all([change({ maxDays: 15 }), change({ maxMb: 500 })])
    expect(await read()).toMatchObject({ maxDays: 15, maxMb: 500 })
  })

  it.each(['{broken', 'null', '5', '{"maxDays":-1,"maxMb":"1"}'])('are 0 when the saved ones read %s, so nothing is deleted', async (row) => {
    const id = await saved(5000, 2_000_000)
    config.set('preview_limits', row)
    await startServer()
    await preview()
    expect(await read()).toMatchObject({ maxDays: 0, maxMb: 0, count: 2 })
    expect(store.find([id])).toHaveLength(1)
  })
})

describe('the silent cleanup', () => {
  it('goes by age at server start and once a day', async () => {
    await change({ maxDays: 15 })
    const old = await saved(16)
    const almost = await saved(14.5)
    const recent = await saved(1)
    await startServer()
    await vi.waitFor(async () => expect(await files()).toEqual([almost, recent].sort()))
    expect(store.find([old])).toEqual([])

    await vi.advanceTimersByTimeAsync(DAY)
    await vi.waitFor(async () => expect(await files()).toEqual([recent]))
  })

  it('makes the oldest go when a new Preview exceeds the size limit', async () => {
    const [oldest, middle] = [await saved(2, 1_000_000), await saved(1, 1_000_000)]
    await change({ maxMb: 2 })
    const { status, id } = await preview()
    expect(status).toBe(200)
    expect(await files()).toEqual([middle, id].sort())
    expect(store.find([oldest])).toEqual([])
  })

  it('does not stop the server or lose the new Preview when it fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    storeFails = true
    await startServer()
    await vi.waitFor(() => expect(log).toHaveBeenCalledOnce())

    storeFails = false
    vi.spyOn(store, 'cleanUp').mockRejectedValue(new Error('no disk'))
    const { status, id } = await preview()
    expect(status).toBe(200)
    expect(await files()).toEqual([id])
  })
})

describe('deleting after generating', () => {
  it('is off until switched on, and survives a restart', async () => {
    await change({ maxDays: 15 })
    expect(await change({ deleteGenerated: true })).toMatchObject({ status: 200, answer: { maxDays: 15, deleteGenerated: true } })
    restart()
    expect(await read()).toMatchObject({ maxDays: 15, deleteGenerated: true })
    await change({ deleteGenerated: false })
    expect(await read()).toMatchObject({ deleteGenerated: false })
  })

  it.each([['true'], [1], [null]])('is not switched by %j', async (value) => {
    await change({ deleteGenerated: value })
    expect(await read()).toMatchObject({ deleteGenerated: false })
  })

  it('deletes nothing while it is off', async () => {
    const id = await saved(1)
    expect(await generatedFrom({ ids: [id] })).toMatchObject({ status: 200, answer: { deleted: false } })
    expect(await files()).toEqual([id])
  })

  it('deletes the named Previews only while it is on', async () => {
    const [made, other] = [await saved(1), await saved(1)]
    await change({ deleteGenerated: true })
    expect(await generatedFrom({ ids: [made] })).toMatchObject({ status: 200, answer: { deleted: true } })
    expect(await files()).toEqual([other])
    for (const body of [undefined, {}, { ids: other }]) await generatedFrom(body)
    expect(await files()).toEqual([other])
  })
})
