import { mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileAudioStore } from '../../src/core/library/audio-store'
import { PreviewStore } from '../../src/core/previews/preview-store'

// pcsontos/issue-tracker#276: the stored Previews, over a real folder and database.

let dir: string
let store: PreviewStore
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'echorecall-preview-store-'))
  store = new PreviewStore(dir)
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})
const input = { text: 'Jó napot!', voiceId: 'nova', model: 'tts-1' }
const itemId = '11111111-2222-4333-8444-555555555555'
const gone = expect.objectContaining({ code: 'PREVIEW_NOT_FOUND' })

describe('PreviewStore', () => {
  it('gives back what a Preview was made from and for, without the values it had none of', async () => {
    const id = await store.save(input, Buffer.from('a'), itemId)
    expect(store.find([id])).toStrictEqual([{ id, itemId, ...input, format: 'mp3', createdAt: expect.any(String) }])
    expect(await store.readAudio(id)).toEqual({ format: 'mp3', bytes: Buffer.from('a') })
  })

  it('leaves no audio behind when its row cannot be written', async () => {
    await expect(store.save({ ...input, text: null as unknown as string }, Buffer.from('a'))).rejects.toThrow()
    expect(await readdir(join(dir, 'previews'))).toEqual([])
  })

  it.each([[itemId], ['../echorecall.db'], [undefined]])('has no audio for %s', async (id) => {
    await expect(store.readAudio(id)).rejects.toEqual(gone)
  })

  it('says the same of a file deleted while it is being read', async () => {
    const id = await store.save(input, Buffer.from('a'))
    await rm(join(dir, 'previews', `${id}.mp3`))
    vi.spyOn(FileAudioStore.prototype, 'existsAtSync').mockReturnValue(true)
    await expect(store.readAudio(id)).rejects.toEqual(gone)
  })
})

// pcsontos/issue-tracker#277
describe('PreviewStore.save with a current Preview (pcsontos/issue-tracker#284)', () => {
  const audio = Buffer.from('a')

  it('stores the same audio no second time, and gives back the current id', async () => {
    const id = await store.save(input, audio)
    expect(await store.save(input, Buffer.from('a'), itemId, id)).toBe(id)
    expect(store.usage().count).toBe(1)
  })

  it('stores another audio', async () => {
    const id = await store.save(input, audio)
    const other = await store.save(input, Buffer.from('b'), undefined, id)
    expect(other).not.toBe(id)
    expect((await store.readAudio(other)).bytes).toEqual(Buffer.from('b'))
  })

  it.each([['unknown', itemId], ['malformed', '../echorecall.db']])('stores the audio when the current id is %s', async (_name, currentId) => {
    expect(store.find([await store.save(input, audio, undefined, currentId)])).toHaveLength(1)
  })

  it('stores the audio when that of the current Preview cannot be read', async () => {
    const id = await store.save(input, audio)
    vi.spyOn(FileAudioStore.prototype, 'readAt').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
    expect(await store.save(input, audio, undefined, id)).not.toBe(id)
    expect(store.usage().count).toBe(2)
  })
})

describe('PreviewStore.hasFor (pcsontos/issue-tracker#281)', () => {
  const request = { ...input, format: 'mp3' as const, speed: 1.25, instructions: 'Suttogva' }

  it('knows a Preview made from exactly these values, for whichever item', async () => {
    await store.save(request, Buffer.from('a'), itemId)
    expect(store.hasFor(request)).toBe(true)
  })

  it.each([
    [{ text: 'Jó estét!' }], [{ voiceId: 'coral' }], [{ model: 'tts-1-hd' }], [{ format: 'wav' }], [{ speed: 1.5 }],
    [{ speed: undefined }], [{ instructions: undefined }], [{ text: { any: 'thing' } }],
  ])('does not take it for one with %j', async (other) => {
    await store.save(request, Buffer.from('a'))
    expect(store.hasFor({ ...request, ...other })).toBe(false)
  })

  it('takes no speed for 1×, and a value left out for none', async () => {
    await store.save({ ...input, speed: 1 }, Buffer.from('a'))
    expect(store.hasFor({ ...input, format: 'mp3' })).toBe(true)
  })

  it('does not count one whose audio is gone, but another one of the same values', async () => {
    const id = await store.save(request, Buffer.from('a'))
    await rm(join(dir, 'previews', `${id}.mp3`))
    expect(store.hasFor(request)).toBe(false)
    await store.save(request, Buffer.from('b'))
    expect(store.hasFor(request)).toBe(true)
  })

  it.each([[undefined], [null], ['x'], [{}]])('has none for %j', (given) => {
    expect(store.hasFor(given)).toBe(false)
  })
})

describe('the limits of the PreviewStore', () => {
  const none = { maxDays: 0, maxMb: 0 }
  const now = new Date('2026-12-30T12:00:00.000Z')
  /** Store a Preview of this many bytes, made this many days ago. */
  async function saved(daysAgo: number, bytes = 1) {
    vi.useFakeTimers({ toFake: ['Date'], now: now.getTime() - daysAgo * 86_400_000 })
    const id = await store.save(input, Buffer.alloc(bytes))
    vi.setSystemTime(now)
    return id
  }
  const kept = (ids: string[]) => store.find(ids).map(({ id }) => id)

  it('delete nothing while both are 0', async () => {
    const ids = [await saved(5000, 3_000_000), await saved(0)]
    expect(store.countOver(none)).toBe(0)
    await store.cleanUp(none)
    expect(kept(ids)).toEqual(ids)
  })

  it('delete what is older than the age limit, audio and row', async () => {
    const [older, limit, newer] = [await saved(15.01), await saved(15), await saved(1)]
    expect(store.countOver({ ...none, maxDays: 15 })).toBe(1)
    await store.cleanUp({ ...none, maxDays: 15 })
    expect(kept([older, limit, newer])).toEqual([limit, newer])
    expect((await readdir(join(dir, 'previews'))).sort()).toEqual([`${limit}.mp3`, `${newer}.mp3`].sort())
  })

  it('delete the oldest until the rest fits in the size limit', async () => {
    // Stored in another order than made: the time decides.
    const newest = await saved(1, 1_000_000)
    const oldest = await saved(3, 1_000_000)
    const middle = await saved(2, 1_000_000)
    expect(store.countOver({ ...none, maxMb: 3 })).toBe(0)
    expect(store.countOver({ ...none, maxMb: 2 })).toBe(1)
    await store.cleanUp({ ...none, maxMb: 2 })
    expect(kept([oldest, middle, newest])).toEqual([middle, newest])
  })

  it('keep the newest Preview even when it is larger than the size limit alone', async () => {
    const [older, newest] = [await saved(1), await saved(0, 1_000_001)]
    await store.cleanUp({ ...none, maxMb: 1 })
    expect(kept([older, newest])).toEqual([newest])
  })

  it('each delete on their own', async () => {
    const ids = [await saved(20, 1), await saved(3, 1_000_000), await saved(2, 1_000_000)]
    expect(store.countOver({ maxDays: 15, maxMb: 1 })).toBe(2)
    await store.cleanUp({ maxDays: 15, maxMb: 1 })
    expect(kept(ids)).toEqual([ids[2]])
  })

  it('count only the Previews with their audio in place', async () => {
    const gone = await saved(20, 5)
    await saved(20, 7)
    expect(store.usage()).toEqual({ count: 2, bytes: 12 })
    await rm(join(dir, 'previews', `${gone}.mp3`))
    expect(store.usage()).toEqual({ count: 1, bytes: 7 })
    expect(store.countOver({ ...none, maxDays: 1 })).toBe(1)
  })

  it('drop the row of a Preview whose audio is missing, even without a limit', async () => {
    const [lost, id] = [await saved(1), await saved(1)]
    const file = join(dir, 'previews', `${lost}.mp3`)
    await rm(file)
    await store.cleanUp(none)
    // Only a row that is still there would find the audio again.
    await writeFile(file, 'a')
    expect(kept([lost, id])).toEqual([id])
  })

  it('keep the rows while the whole folder is missing: it may come back', async () => {
    const id = await saved(1)
    const folder = join(dir, 'previews')
    await rename(folder, `${folder}-away`)
    await store.cleanUp(none)
    await rename(`${folder}-away`, folder)
    expect(kept([id])).toEqual([id])
  })
})

// pcsontos/issue-tracker#278
describe('PreviewStore.delete', () => {
  it('deletes the named Previews only, audio and row; an unknown or malformed id is skipped', async () => {
    const [a, b, c] = [await store.save(input, Buffer.from('a')), await store.save(input, Buffer.from('b')), await store.save(input, Buffer.from('c'))]
    await store.delete([a, '../echorecall.db', itemId, undefined, c, a])
    expect(store.find([a, b, c]).map(({ id }) => id)).toEqual([b])
    expect(await readdir(join(dir, 'previews'))).toEqual([`${b}.mp3`])
  })
})

// pcsontos/issue-tracker#280
describe('listing the Previews', () => {
  const other = '99999999-2222-4333-8444-555555555555'
  /** Store a Preview made at this second. */
  async function savedAt(second: number, forItem?: string) {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 31, 10, 0, second) })
    return store.save(input, Buffer.from('a'), forItem)
  }
  const ids = (previews: { id: string }[]) => previews.map(({ id }) => id)

  it('of an item: those made for it and those it has carried, newest first, each once', async () => {
    const carried = await savedAt(2, other)
    const first = await savedAt(1, itemId)
    const last = await savedAt(3, itemId)
    await savedAt(4, other)
    await savedAt(5)
    expect(ids(store.ofItem(itemId, [carried]))).toEqual([last, carried, first])
    expect(ids(store.ofItem(itemId, [carried, first, 'x', undefined]))).toEqual([last, carried, first])
    expect(ids(store.ofItem(itemId, []))).toEqual([last, first])
  })

  it('page by page gives each one once, also of the same moment, and while others come and go', async () => {
    const made: string[] = []
    for (const second of [1, 2, 2, 2, 3, 4]) made.push(await savedAt(second))
    const first = store.page(3)
    expect(first.more).toBe(true)
    expect(ids(first.previews).slice(0, 2)).toEqual([made[5], made[4]])
    const last = first.previews.at(-1)!
    await savedAt(5)
    await store.delete([last.id])
    const second = store.page(3, last)
    expect(second.more).toBe(false)
    expect(ids([...first.previews, ...second.previews]).sort()).toEqual([...made].sort())
  })

  it('leaves out those whose audio is gone, and still fills the page', async () => {
    const [a, b, c] = [await savedAt(1), await savedAt(2), await savedAt(3)]
    await rm(join(dir, 'previews', `${b}.mp3`))
    expect(store.page(2)).toMatchObject({ previews: [{ id: c }, { id: a }], more: false })
  })
})
