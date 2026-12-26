import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LibraryService } from '../../src/core/library/library-service'
import { SqliteGenerationRepository } from '../../src/core/library/sqlite-repository'
import { FileAudioStore } from '../../src/core/library/audio-store'
import { FileChangedError, NotFoundError } from '../../src/core/shared/errors'
import type { Format, Metadata } from '../../src/core/shared/types'

// pcsontos/issue-tracker#254: calls for one Recording that overlap, at the service seam, over
// real SQLite and real files. The tag library is faked: a "file" here is its Tags as JSON.
const write = async (_format: Format, _audio: Buffer, metadata: Metadata) => ({
  bytes: Buffer.from(JSON.stringify(metadata)),
  skipped: [],
})
const tag = vi.fn(write)
const readTags = vi.fn(async (_format: Format, bytes: Buffer): Promise<Metadata> => JSON.parse(bytes.toString()))

let dir: string
let repo: SqliteGenerationRepository
let service: LibraryService

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'echorecall-overlap-'))
  repo = new SqliteGenerationRepository(join(dir, 'echorecall.db'))
  service = new LibraryService(repo, new FileAudioStore(dir), undefined, undefined, { tag }, undefined, readTags)
})
afterEach(async () => {
  vi.restoreAllMocks()
  tag.mockReset().mockImplementation(write)
  await rm(dir, { recursive: true, force: true })
})

const save = (title: string, format: Format = 'mp3') =>
  service.save({ text: 'Source', voiceId: 'nova', format, metadata: { title } }, Buffer.from('{}'))
const fileTags = async (path: string) => JSON.parse((await readFile(join(dir, path))).toString())
const audioFiles = async () =>
  (await readdir(join(dir, 'audio'), { recursive: true })).filter((name) => name.endsWith('.mp3'))

async function writeOutside(path: string, metadata: Metadata) {
  await writeFile(join(dir, path), JSON.stringify(metadata))
  const later = new Date(Date.now() + 60_000)
  await utimes(join(dir, path), later, later)
}

/** Holds the next tagging until `release` is called; `started` resolves once it has begun. */
function holdTagging() {
  const started = Promise.withResolvers<null>()
  const gate = Promise.withResolvers<null>()
  tag.mockImplementationOnce(async (...args) => {
    started.resolve(null)
    await gate.promise
    return write(...args)
  })
  return { started: started.promise, release: () => gate.resolve(null) }
}

/** Long enough for a call that does not wait for the held one to finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

describe('Overlapping calls for one Recording', () => {
  it('keeps both of two edits of different Tags', async () => {
    const { id, path } = await save('T')
    const held = holdTagging()
    const first = service.update(id, { metadata: { artist: 'A' } })
    await held.started
    const second = service.update(id, { metadata: { album: 'B' } })
    await settle()
    held.release()
    await Promise.all([first, second])

    expect(service.get(id).metadata).toEqual({ title: 'T', artist: 'A', album: 'B' })
    expect(await fileTags(path)).toEqual({ title: 'T', artist: 'A', album: 'B' })
  })

  it('does not refuse an edit that starts when the first has written the file but not yet the row', async () => {
    const { id } = await save('T')
    const written = Promise.withResolvers<null>()
    const gate = Promise.withResolvers<null>()
    const saveAt = FileAudioStore.prototype.saveAt
    vi.spyOn(FileAudioStore.prototype, 'saveAt').mockImplementationOnce(async function (this: FileAudioStore, ...args) {
      await saveAt.apply(this, args)
      written.resolve(null)
      await gate.promise
    })
    const first = service.update(id, { metadata: { artist: 'A' } })
    await written.promise
    const second = service.update(id, { metadata: { album: 'B' } })
    second.catch(() => {})
    await settle()
    gate.resolve(null)

    await Promise.all([first, second])
    expect(service.get(id).metadata).toEqual({ title: 'T', artist: 'A', album: 'B' })
  })

  it('still refuses an edit after an outside change, and a refused or failed edit does not block the next', async () => {
    const { id, path } = await save('T')
    await writeOutside(path, { title: 'Outside' })
    const refused = service.update(id, { metadata: { artist: 'A' } })
    const reread = service.reread(id)
    tag.mockRejectedValueOnce(new Error('tagging failed'))
    const failed = service.update(id, { metadata: { artist: 'A' } })
    const last = service.update(id, { metadata: { album: 'B' } })

    const results = await Promise.allSettled([refused, reread, failed, last])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'rejected', 'fulfilled'])
    expect(results[0]).toMatchObject({ reason: expect.any(FileChangedError) })
    expect(service.get(id).metadata).toEqual({ title: 'Outside', album: 'B' })
  })

  it('does not overwrite a file another tool changes during the tagging', async () => {
    const { id, path } = await save('T')
    const held = holdTagging()
    const edit = service.update(id, { metadata: { artist: 'A' } })
    await held.started
    await writeOutside(path, { title: 'Outside' })
    held.release()

    await expect(edit).rejects.toBeInstanceOf(FileChangedError)
    expect(await fileTags(path)).toEqual({ title: 'Outside' })
    expect(service.get(id).metadata).toEqual({ title: 'T' })
  })

  it('makes a Re-read wait for the running edit', async () => {
    const { id, path } = await save('T')
    const held = holdTagging()
    const edit = service.update(id, { metadata: { artist: 'A' } })
    edit.catch(() => {})
    await held.started
    await writeOutside(path, { title: 'Outside' })
    const reread = service.reread(id)
    await settle()
    expect(service.get(id).metadata).toEqual({ title: 'T' })
    held.release()

    await expect(edit).rejects.toBeInstanceOf(FileChangedError)
    expect(await reread).toBe('updated')
    expect(service.get(id).metadata).toEqual({ title: 'Outside' })
    expect(await fileTags(path)).toEqual({ title: 'Outside' })
  })

  it.each(['aac', 'pcm'] as const)('does not write a %s file at all, as it cannot hold Tags', async (format) => {
    const { id } = await save('T', format)
    const saveAt = vi.spyOn(FileAudioStore.prototype, 'saveAt')
    await service.update(id, { metadata: { artist: 'A' } })
    expect(saveAt).not.toHaveBeenCalled()
    expect(service.get(id).metadata).toEqual({ title: 'T', artist: 'A' })
  })

  it('renames after a running edit, without leaving a file under the old name', async () => {
    const { id } = await save('T')
    const held = holdTagging()
    const edit = service.update(id, { metadata: { artist: 'A' } })
    await held.started
    const rename = service.rename(id, 'New name')
    await settle()
    held.release()
    await Promise.all([edit, rename])

    expect(await audioFiles()).toEqual([expect.stringMatching(/new-name\.mp3$/)])
    expect(await fileTags(service.get(id).path)).toEqual({ title: 'T', artist: 'A' })
  })

  it('does not make edits of another Recording wait', async () => {
    const one = await save('One')
    const two = await save('Two')
    const held = holdTagging()
    const first = service.update(one.id, { metadata: { artist: 'A' } })
    await held.started
    await service.update(two.id, { metadata: { artist: 'B' } })
    expect(service.get(one.id).metadata.artist).toBeUndefined()
    held.release()
    await first
  })
})

describe('Deleting a Recording while it is being edited', () => {
  it('lets the edit finish, then deletes the row and the file', async () => {
    const { id } = await save('T')
    const held = holdTagging()
    const edit = service.update(id, { metadata: { artist: 'A' } })
    await held.started
    const removal = service.delete(id)
    await settle()
    held.release()
    await Promise.all([edit, removal])

    expect(() => service.get(id)).toThrow(NotFoundError)
    expect(await audioFiles()).toEqual([])
  })

  it('leaves no file behind when a bulk clean removes the row during the tagging', async () => {
    const { id } = await save('T')
    const held = holdTagging()
    const edit = service.update(id, { metadata: { artist: 'A' } })
    edit.catch(() => {})
    await held.started
    const clean = service.bulkClean({ voiceId: 'nova' })
    await settle()
    held.release()

    expect(await clean).toEqual({ deleted: 1, ids: [id] })
    await expect(edit).rejects.toBeInstanceOf(NotFoundError)
    expect(await audioFiles()).toEqual([])
  })

  it.each([1, 2])('reports the Recording as gone when a bulk clean removes the row during file check %i', async (check) => {
    const { id } = await save('T')
    const stampAt = FileAudioStore.prototype.stampAt
    let calls = 0
    let clean: Promise<unknown> | undefined
    vi.spyOn(FileAudioStore.prototype, 'stampAt').mockImplementation(async function (this: FileAudioStore, ...args) {
      const stamp = await stampAt.apply(this, args)
      if (++calls === check) clean = service.bulkClean({ voiceId: 'nova' })
      return stamp
    })

    await expect(service.update(id, { metadata: { artist: 'A' } })).rejects.toBeInstanceOf(NotFoundError)
    await clean
    expect(await audioFiles()).toEqual([])
  })

  it('leaves no file behind when a bulk clean removes the row during a rename', async () => {
    const { id } = await save('T')
    const move = FileAudioStore.prototype.rename
    let clean: Promise<unknown> | undefined
    vi.spyOn(FileAudioStore.prototype, 'rename').mockImplementationOnce(async function (this: FileAudioStore, ...args) {
      clean = service.bulkClean({ voiceId: 'nova' })
      await settle()
      await move.apply(this, args)
    })

    await expect(service.rename(id, 'New name')).rejects.toBeInstanceOf(NotFoundError)
    await clean
    expect(await audioFiles()).toEqual([])
  })
})

// pcsontos/issue-tracker#256: the queue per Recording does not help here, as two Recordings are involved.
describe('Different Recordings that get the same file name at once', () => {
  const saveBy = (artist: string, title: string) =>
    service.save({ text: 'Source', voiceId: 'nova', format: 'mp3', metadata: { title, artist } }, Buffer.from('{}'))
  const names = (recordings: { path: string }[]) => recordings.map(({ path }) => path.split('/').pop())
  const artists = (recordings: { path: string }[]) =>
    Promise.all(recordings.map(async ({ path }) => (await fileTags(path)).artist))

  it('gives two renames a file each', async () => {
    const one = await saveBy('A', 'One')
    const two = await saveBy('B', 'Two')
    await Promise.all([service.rename(one.id, 'Same'), service.rename(two.id, 'Same')])

    const rows = [service.get(one.id), service.get(two.id)]
    expect(names(rows)).toEqual(['same.mp3', 'same_2.mp3'])
    expect(await artists(rows)).toEqual(['A', 'B'])
    expect(await audioFiles()).toHaveLength(2)
  })

  it('gives two saves a file each', async () => {
    const saved = await Promise.all([saveBy('A', 'Same'), saveBy('B', 'Same')])

    const rows = saved.map(({ id }) => service.get(id))
    expect(names(rows).sort()).toEqual(['same.mp3', 'same_2.mp3'])
    expect(await artists(rows)).toEqual(['A', 'B'])
  })

  it('gives a save and a rename a file each', async () => {
    const one = await saveBy('A', 'One')
    const [, saved] = await Promise.all([service.rename(one.id, 'Same'), saveBy('B', 'Same')])

    const rows = [service.get(one.id), service.get(saved.id)]
    expect(names(rows).sort()).toEqual(['same.mp3', 'same_2.mp3'])
    expect(await artists(rows)).toEqual(['A', 'B'])
  })

  it('keeps the old name taken until the rename is over, as a failed one moves the file back', async () => {
    const one = await saveBy('A', 'Same')
    const move = FileAudioStore.prototype.rename
    let clean: Promise<unknown> | undefined
    let saved: { id: string } | undefined
    vi.spyOn(FileAudioStore.prototype, 'rename').mockImplementationOnce(async function (this: FileAudioStore, ...args) {
      await move.apply(this, args)
      clean = service.bulkClean({ voiceId: 'nova' }) // removes the row, so the rename fails
      saved = await saveBy('B', 'Same')
    })

    await expect(service.rename(one.id, 'Other')).rejects.toBeInstanceOf(NotFoundError)
    await clean
    const row = service.get(saved!.id)
    expect(names([row])).toEqual(['same_2.mp3'])
    expect(await artists([row])).toEqual(['B'])
    expect(await audioFiles()).toHaveLength(1)
  })

  it('frees the name again when a save or a rename fails', async () => {
    const one = await saveBy('A', 'One')
    vi.spyOn(FileAudioStore.prototype, 'saveAt').mockRejectedValueOnce(new Error('disk full'))
    await expect(saveBy('B', 'Same')).rejects.toThrow('disk full')
    vi.spyOn(FileAudioStore.prototype, 'rename').mockRejectedValueOnce(new Error('disk full'))
    await expect(service.rename(one.id, 'Same')).rejects.toThrow('disk full')

    expect(names([await saveBy('C', 'Same')])).toEqual(['same.mp3'])
  })
})

// pcsontos/issue-tracker#258: no overlapping calls are needed here, except in the last test.
describe('A Recording whose file is missing', () => {
  const saveMissing = async (title: string) => {
    const recording = await save(title)
    await rm(join(dir, recording.path))
    return recording
  }

  it('keeps its path, so a save gets another one', async () => {
    const missing = await saveMissing('Same')
    const saved = await save('Same')
    expect(saved.path).toMatch(/\/same_2\.mp3$/)

    await service.delete(missing.id)
    expect(await fileTags(saved.path)).toEqual({ title: 'Same' })
  })

  it('keeps its path, so a rename gets another one', async () => {
    const missing = await saveMissing('Same')
    const { id } = await save('Other')
    const renamed = await service.rename(id, 'Same')
    expect(renamed.path).toMatch(/\/same_2\.mp3$/)

    await service.delete(missing.id)
    expect(await fileTags(renamed.path)).toEqual({ title: 'Other' })
  })

  it.each([
    ['a delete', (id: string) => service.delete(id)],
    ['a bulk clean', () => service.bulkClean({ voiceId: 'nova' })],
  ])('leaves the audio of a Recording that already shares its path on %s', async (_name, remove) => {
    const missing = await saveMissing('Same')
    // An earlier version could store this: the second Recording got the path of the first.
    const other = { ...missing, id: 'other', voiceId: 'echo', metadata: { title: 'Other' } }
    repo.insert(other)
    await writeOutside(other.path, other.metadata)

    await remove(missing.id)
    expect(await fileTags(other.path)).toEqual({ title: 'Other' })

    await service.delete(other.id)
    expect(await audioFiles()).toEqual([])
  })

  it('leaves the audio of a Recording saved during a bulk clean', async () => {
    await saveMissing('Same')
    await save('Other')
    const deleteAt = FileAudioStore.prototype.deleteAt
    let saved: { path: string } | undefined
    // The save comes when both rows are gone, but no file is deleted yet.
    vi.spyOn(FileAudioStore.prototype, 'deleteAt').mockImplementation(async function (this: FileAudioStore, ...args) {
      saved ??= await save('Same')
      await deleteAt.apply(this, args)
    })

    await service.bulkClean({ voiceId: 'nova' })
    expect(await fileTags(saved!.path)).toEqual({ title: 'Same' })
  })

  it('leaves the audio of a Recording whose save is not over when a bulk clean gets to its path', async () => {
    await save('Other')
    const missing = await saveMissing('Same')
    const written = Promise.withResolvers<null>()
    const gate = Promise.withResolvers<null>()
    const { saveAt, deleteAt } = FileAudioStore.prototype
    let saving: ReturnType<typeof save> | undefined
    vi.spyOn(FileAudioStore.prototype, 'saveAt').mockImplementationOnce(async function (this: FileAudioStore, ...args) {
      await saveAt.apply(this, args)
      written.resolve(null)
      await gate.promise
    })
    // The save starts while the file of "Other" is deleted, and has no row yet when "Same" comes.
    vi.spyOn(FileAudioStore.prototype, 'deleteAt').mockImplementationOnce(async function (this: FileAudioStore, ...args) {
      saving = save('Same')
      saving.catch(() => {})
      await written.promise
      await deleteAt.apply(this, args)
    })

    await service.bulkClean({ voiceId: 'nova' })
    gate.resolve(null)
    const saved = await saving!
    expect(saved.path).toBe(missing.path)
    expect(await fileTags(saved.path)).toEqual({ title: 'Same' })
  })
})
