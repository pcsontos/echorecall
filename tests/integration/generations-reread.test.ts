import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { LibraryService } from '../../src/core/library/library-service'
import { SqliteGenerationRepository } from '../../src/core/library/sqlite-repository'
import { FileAudioStore } from '../../src/core/library/audio-store'
import { FileChangedError, NotFoundError } from '../../src/core/shared/errors'
import type { AudioTagger } from '../../src/core/tagging/tagger'
import type { Format, Metadata } from '../../src/core/shared/types'

// pcsontos/issue-tracker#245: Re-read at the service seam, over a real SQLite file and real
// audio files. Only the tag library is faked: a "file" here is its Tags as JSON.
const tagger: AudioTagger = {
  tag: async (_format, _audio, metadata) => ({ bytes: Buffer.from(JSON.stringify(metadata)), skipped: [] }),
}
const readTags = vi.fn(async (_format: Format, bytes: Buffer, _current: Metadata): Promise<Metadata> => JSON.parse(bytes.toString()))
const readProps = vi.fn(async (bytes: Buffer) => ({ duration: bytes.length }))

let dir: string
let service: LibraryService

function open(): LibraryService {
  const repo = new SqliteGenerationRepository(join(dir, 'echorecall.db'))
  return new LibraryService(repo, new FileAudioStore(dir), undefined, undefined, tagger, readProps, readTags)
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'echorecall-reread-'))
  service = open()
  readTags.mockClear()
  readProps.mockClear()
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const save = (metadata: Metadata, format: Format = 'mp3') =>
  service.save({ text: 'Source', voiceId: 'nova', format, metadata }, Buffer.from('{}'))

/** Another tool rewrites the file: new content and a later modification time. */
async function editOutside(id: string, content: Metadata | string) {
  const path = service.get(id).path
  const text = typeof content === 'string' ? content : JSON.stringify(content)
  await new FileAudioStore(dir).saveAt(path, Buffer.from(text))
  const later = new Date(Date.now() + 60_000)
  await utimes(join(dir, path), later, later)
}

/** Turns the database into one from before the Re-read: no stored modification time and size. */
function forgetStamps() {
  const db = new Database(join(dir, 'echorecall.db'))
  db.exec('ALTER TABLE generations DROP COLUMN file_mtime; ALTER TABLE generations DROP COLUMN file_size')
  db.close()
  service = open()
}
const fileText = async (id: string) => (await readFile(join(dir, service.get(id).path))).toString()

describe('Re-read: a file changed outside EchoRecall', () => {
  it('brings the new built-in Tags into the Library, which filters and sorts by them', async () => {
    const other = await save({ title: 'M', genre: 'Speech' })
    const { id } = await save({ title: 'Z', genre: 'Speech', languages: ['eng'] })
    const edited = {
      title: 'A', artist: 'New', album: 'Al', genre: 'Podcast', comment: 'C', recordedAt: '2027', track: '2/5',
      languages: ['hun', 'ger'], notes: 'N', encodedBy: 'E', albumArtist: 'AA', composer: 'Co', bpm: 90,
    }
    await editOutside(id, edited)

    expect(await service.reread(id)).toBe('updated')

    expect(service.get(id).metadata).toEqual(edited)
    expect(service.list({ genre: 'Podcast' }).rows.map((r) => r.id)).toEqual([id])
    expect(service.list({ language: 'hun' }).rows.map((r) => r.id)).toEqual([id])
    expect(service.list({ sort: 'title', order: 'asc' }).rows.map((r) => r.id)).toEqual([id, other.id])
  })

  it('clears a Tag missing from the file, but keeps Rating and Source text', async () => {
    const { id } = await save({ title: 'T', artist: 'A', languages: ['eng'], bpm: 90, rating: 4 })
    await editOutside(id, { title: 'T' })

    expect(await service.reread(id)).toBe('updated')

    expect(service.get(id)).toMatchObject({ text: 'Source' })
    expect(service.get(id).metadata).toEqual({ title: 'T', rating: 4 })
  })

  it('brings custom fields in as read, matched against those of the row', async () => {
    const custom = { customText: [{ description: 'Mood', value: 'calm' }] }
    const { id } = await save({ title: 'T', ...custom }, 'flac')
    const edited = {
      customText: [{ description: 'Mood', value: 'tense' }],
      customUrl: [{ description: 'Home', url: 'https://example.com' }],
    }
    await editOutside(id, edited)

    expect(await service.reread(id)).toBe('updated')

    expect(readTags).toHaveBeenCalledWith('flac', expect.any(Buffer), { title: 'T', ...custom })
    expect(service.get(id).metadata).toEqual(edited)
  })

  it('reads a changed file once: the next Re-read finds it unchanged', async () => {
    const { id } = await save({ title: 'T' })
    await editOutside(id, { title: 'New' })
    await service.reread(id)
    expect(await service.reread(id)).toBe('unchanged')
    expect(readTags).toHaveBeenCalledTimes(1)
  })

  it('reports a rewritten file with the same Tags as unchanged', async () => {
    const { id } = await save({ title: 'T' })
    await editOutside(id, { title: 'T' })
    expect(await service.reread(id)).toBe('unchanged')
  })

  it('sees a change of size alone, and of modification time alone', async () => {
    const { id, path } = await save({ title: 'T' })
    const file = join(dir, path)
    const before = await stat(file)
    await new FileAudioStore(dir).saveAt(path, Buffer.from(JSON.stringify({ title: 'Longer' })))
    await utimes(file, before.atime, before.mtime)
    expect(await service.reread(id)).toBe('updated')

    await editOutside(id, { title: 'LONGER' })
    expect(await service.reread(id)).toBe('updated')
  })

  it('never writes the file', async () => {
    const { id, path } = await save({ title: 'T' })
    await editOutside(id, { title: 'New' })
    const before = { bytes: await readFile(join(dir, path)), mtime: (await stat(join(dir, path))).mtimeMs }
    await service.reread(id)
    expect(service.get(id).path).toBe(path)
    expect({ bytes: await readFile(join(dir, path)), mtime: (await stat(join(dir, path))).mtimeMs }).toEqual(before)
  })

  it('drops the cached audio properties of a changed file', async () => {
    const entry = await save({ title: 'T' })
    const before = await service.audioPropertiesFor(entry)
    await editOutside(entry.id, { title: 'A much longer title' })
    await service.reread(entry.id)
    expect(await service.audioPropertiesFor(entry)).not.toEqual(before)
  })
})

describe('Re-read: EchoRecall’s own writes are not outside changes', () => {
  it('finds a Recording unchanged right after generating, editing Tags and renaming it', async () => {
    const { id } = await save({ title: 'T' })
    expect(await service.reread(id)).toBe('unchanged')
    await service.updateMetadata(id, { title: 'Edited' })
    expect(await service.reread(id)).toBe('unchanged')
    // The bytes stay the same, but the file is written again.
    await new Promise((r) => setTimeout(r, 5))
    await service.updateMetadata(id, { title: 'Edited' })
    expect(await service.reread(id)).toBe('unchanged')
    await service.rename(id, 'other name')
    expect(await service.reread(id)).toBe('unchanged')
    expect(readTags).not.toHaveBeenCalled()
  })

  it('still picks up an outside edit made before a rename', async () => {
    const { id } = await save({ title: 'T' })
    await editOutside(id, { title: 'Outside' })
    await service.rename(id, 'other name')
    expect(await service.reread(id)).toBe('updated')
    expect(service.get(id).metadata.title).toBe('Outside')
  })
})

describe('Re-read: files that are not read', () => {
  it.each(['aac', 'pcm'] as const)('skips a %s Recording, whose file cannot hold Tags', async (format) => {
    const { id } = await save({ title: 'T' }, format)
    await editOutside(id, { title: 'New' })
    expect(await service.reread(id)).toBe('unchanged')
    expect(readTags).not.toHaveBeenCalled()
    expect(service.get(id).metadata).toEqual({ title: 'T' })
  })

  it('leaves the row alone when the file is missing or unreadable, and tries again next time', async () => {
    const missing = await save({ title: 'Missing' })
    await rm(join(dir, missing.path))
    expect(await service.reread(missing.id)).toBe('unreadable')
    expect(service.get(missing.id).metadata).toEqual({ title: 'Missing' })

    const broken = await save({ title: 'Broken' })
    await editOutside(broken.id, 'not a tagged file')
    expect(await service.reread(broken.id)).toBe('unreadable')
    expect(await service.reread(broken.id)).toBe('unreadable')
    expect(service.get(broken.id).metadata).toEqual({ title: 'Broken' })
  })

  it('refuses an unknown id', async () => {
    await expect(service.reread('nope')).rejects.toBeInstanceOf(NotFoundError)
  })

  it('does not undo a Tag edit that is asked for while the file is being read', async () => {
    const { id } = await save({ title: 'T' })
    await editOutside(id, { title: 'Outside' })
    let edit: Promise<unknown> | undefined
    readTags.mockImplementationOnce(async (_format, bytes) => {
      edit = service.updateMetadata(id, { title: 'Mine', rating: 5 }) // waits for the Re-read
      return JSON.parse(bytes.toString())
    })
    expect(await service.reread(id)).toBe('updated')
    await edit
    expect(service.get(id).metadata).toEqual({ title: 'Mine', rating: 5 })
  })
})

describe('Re-read: a database from an earlier version', () => {
  it('keeps every row, and reads each file on its first Re-read', async () => {
    const { id } = await save({ title: 'T', artist: 'A', rating: 3 })
    const before = service.get(id)
    forgetStamps()
    expect(service.get(id)).toEqual(before)
    expect(await service.reread(id)).toBe('unchanged')
    expect(readTags).toHaveBeenCalledTimes(1)
    await service.reread(id)
    expect(readTags).toHaveBeenCalledTimes(1)
  })
})

// pcsontos/issue-tracker#247
describe('Tagging a file changed outside EchoRecall', () => {
  it('is refused and writes neither the file nor the row, until the file is Re-read', async () => {
    const { id } = await save({ title: 'T', artist: 'A' })
    await editOutside(id, { title: 'T', artist: 'Outside' })

    await expect(service.update(id, { metadata: { title: 'Mine' } })).rejects.toBeInstanceOf(FileChangedError)
    expect(await fileText(id)).toBe('{"title":"T","artist":"Outside"}')
    expect(service.get(id).metadata).toEqual({ title: 'T', artist: 'A' })

    await service.reread(id)
    await service.update(id, { metadata: { title: 'Mine' } })
    expect(service.get(id).metadata).toEqual({ title: 'Mine', artist: 'Outside' })
    expect(JSON.parse(await fileText(id))).toEqual({ title: 'Mine', artist: 'Outside' })
  })

  it('neither renames nor retags when both are asked for', async () => {
    const { id, path } = await save({ title: 'T' })
    await editOutside(id, { title: 'Outside' })
    await expect(service.update(id, { filename: 'New name', metadata: { title: 'Mine' } })).rejects.toBeInstanceOf(FileChangedError)
    expect(service.get(id)).toMatchObject({ path, metadata: { title: 'T' } })
    expect(await fileText(id)).toBe('{"title":"Outside"}')
  })

  it('is refused for a Recording with no stored values, until it is Re-read', async () => {
    const { id } = await save({ title: 'T' })
    forgetStamps()
    await expect(service.update(id, { metadata: { title: 'Mine' } })).rejects.toBeInstanceOf(FileChangedError)
    await service.reread(id)
    await service.update(id, { metadata: { title: 'Mine' } })
    expect(service.get(id).metadata.title).toBe('Mine')
  })

  // pcsontos/issue-tracker#255: the Re-read has brought the row up to date, the page has not.
  it('is refused when the edit was based on another value than the row holds, and writes nothing', async () => {
    const { id, path } = await save({ title: 'T', artist: 'A' })
    await editOutside(id, { title: 'T', artist: 'Outside' })
    await service.rereadAll()

    const outdated = { filename: 'New name', metadata: { artist: 'Mine' }, base: { artist: 'A' } }
    await expect(service.update(id, outdated)).rejects.toBeInstanceOf(FileChangedError)
    expect(service.get(id)).toMatchObject({ path, metadata: { title: 'T', artist: 'Outside' } })
    expect(await fileText(id)).toBe('{"title":"T","artist":"Outside"}')

    await service.update(id, { metadata: { artist: 'Mine' }, base: { artist: 'Outside' } })
    expect(JSON.parse(await fileText(id))).toEqual({ title: 'T', artist: 'Mine' })
  })

  it('is refused when a Tag that was empty has got a value, or one that had a value was cleared', async () => {
    const { id } = await save({ title: 'T', artist: 'A' })
    await editOutside(id, { title: 'T', genre: 'Outside' })
    await service.rereadAll()
    await expect(service.update(id, { metadata: { genre: 'Mine' }, base: { genre: null } })).rejects.toBeInstanceOf(FileChangedError)
    await expect(service.update(id, { metadata: { artist: 'Mine' }, base: { artist: 'A' } })).rejects.toBeInstanceOf(FileChangedError)
  })

  it('goes through when only another Tag changed', async () => {
    const { id } = await save({ title: 'T', artist: 'A', languages: ['eng', 'hun'] })
    await editOutside(id, { title: 'T', artist: 'Outside', languages: ['eng', 'hun'] })
    await service.rereadAll()
    await service.update(id, {
      metadata: { title: 'Mine', languages: ['ger'], genre: 'G' },
      base: { title: 'T', languages: ['eng', 'hun'], genre: null },
    })
    expect(service.get(id).metadata).toEqual({ title: 'Mine', artist: 'Outside', languages: ['ger'], genre: 'G' })
  })

  it('is never refused after EchoRecall’s own edits and renames', async () => {
    const { id } = await save({ title: 'T' })
    await service.update(id, { metadata: { title: 'One' } })
    await service.update(id, { filename: 'Two', metadata: { title: 'Two' } })
    await service.update(id, { metadata: { title: 'Three' } })
    expect(service.get(id).metadata.title).toBe('Three')
  })

  it('does not write back old Tags when a Re-read is asked for during the check', async () => {
    const { id } = await save({ title: 'T', artist: 'A' })
    await editOutside(id, { title: 'T', artist: 'Outside' })
    let reread: Promise<unknown> | undefined
    const stampAt = vi.spyOn(FileAudioStore.prototype, 'stampAt').mockImplementationOnce(async (path) => {
      reread = service.reread(id) // waits for the edit
      const { mtimeMs, size } = await stat(join(dir, path))
      return { mtime: mtimeMs, size }
    })
    await expect(service.update(id, { metadata: { title: 'Mine' } })).rejects.toBeInstanceOf(FileChangedError)
    stampAt.mockRestore()
    await reread
    expect(service.get(id).metadata).toEqual({ title: 'T', artist: 'Outside' })
  })

  it('does not guard a rename on its own', async () => {
    const { id } = await save({ title: 'T' })
    await editOutside(id, { title: 'Outside' })
    expect((await service.update(id, { filename: 'New name' })).path).toMatch(/new-name\.mp3$/)
  })

  it.each(['aac', 'pcm'] as const)('does not guard a %s Recording, whose file cannot hold Tags', async (format) => {
    const { id } = await save({ title: 'T' }, format)
    await editOutside(id, 'other bytes')
    await service.update(id, { metadata: { title: 'Mine' } })
    expect(service.get(id).metadata.title).toBe('Mine')
  })

  it('fails on a missing file with another error, as a Re-read could not help', async () => {
    const { id, path } = await save({ title: 'T' })
    await rm(join(dir, path))
    const error = await service.update(id, { metadata: { title: 'Mine' } }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(FileChangedError)
    expect(service.get(id).metadata.title).toBe('T')
  })
})

// pcsontos/issue-tracker#250: the run over the whole Library at start-up.
describe('Re-read of the whole Library', () => {
  it('Re-reads every Recording, more than a list page holds, and reads no file the second time', async () => {
    const ids: string[] = []
    for (let n = 0; n < 105; n++) ids.push((await save({ title: `T${n}` })).id)
    await editOutside(ids[0]!, { title: 'First, outside' })
    await editOutside(ids[104]!, { title: 'Last, outside' })

    expect(await service.rereadAll()).toEqual({ updated: 2, unchanged: 103, unreadable: 0 })
    expect(service.get(ids[0]!).metadata.title).toBe('First, outside')
    expect(service.get(ids[104]!).metadata.title).toBe('Last, outside')

    readTags.mockClear()
    expect(await service.rereadAll()).toEqual({ updated: 0, unchanged: 105, unreadable: 0 })
    expect(readTags).not.toHaveBeenCalled()
  })

  it('reads every row once in a database from before the Re-read', async () => {
    await save({ title: 'A' })
    await save({ title: 'B' })
    forgetStamps()
    await service.rereadAll()
    expect(readTags).toHaveBeenCalledTimes(2)
    await service.rereadAll()
    expect(readTags).toHaveBeenCalledTimes(2)
  })

  it('goes on after an unreadable file', async () => {
    const all = [await save({ title: 'A' }), await save({ title: 'B' }), await save({ title: 'C' })]
    await editOutside(all[0]!.id, { title: 'A2' })
    await rm(join(dir, all[1]!.path))
    await editOutside(all[2]!.id, { title: 'C2' })

    expect(await service.rereadAll()).toEqual({ updated: 2, unchanged: 0, unreadable: 1 })
    expect(all.map(({ id }) => service.get(id).metadata.title)).toEqual(['A2', 'B', 'C2'])
  })

  it('goes on when Recordings are deleted meanwhile', async () => {
    const all = [await save({ title: 'A' }), await save({ title: 'B' }), await save({ title: 'C' })]
    for (const { id } of all) await editOutside(id, { title: `Outside ${id}` })
    readTags.mockImplementationOnce(async (_format, bytes) => {
      const tags = JSON.parse(bytes.toString())
      for (const { id } of all) if (tags.title !== `Outside ${id}`) await service.delete(id)
      return tags
    })

    expect(await service.rereadAll()).toEqual({ updated: 1, unchanged: 0, unreadable: 0 })
  })

  it('gives two tabs loading at once the same run and the same outcome', async () => {
    const { id } = await save({ title: 'T' })
    await editOutside(id, { title: 'Outside' })

    const outcomes = await Promise.all([service.rereadAll(), service.rereadAll()])

    expect(outcomes).toEqual([{ updated: 1, unchanged: 0, unreadable: 0 }, { updated: 1, unchanged: 0, unreadable: 0 }])
    expect(readTags).toHaveBeenCalledTimes(1)
    // A later page load starts a run of its own.
    await editOutside(id, { title: 'Outside again' })
    expect(await service.rereadAll()).toMatchObject({ updated: 1 })
  })

  it('leaves the Library usable during the run: listing, Tag edits and renames', async () => {
    const other = await save({ title: 'Other' })
    const changed = await save({ title: 'T' })
    await editOutside(changed.id, { title: 'Outside' })
    readTags.mockImplementationOnce(async (_format, bytes) => {
      expect(service.list().total).toBe(2)
      await service.update(other.id, { filename: 'renamed', metadata: { title: 'Mine' } })
      return JSON.parse(bytes.toString())
    })

    expect(await service.rereadAll()).toEqual({ updated: 1, unchanged: 1, unreadable: 0 })
    expect(service.get(changed.id).metadata.title).toBe('Outside')
    expect(service.get(other.id)).toMatchObject({ metadata: { title: 'Mine' }, path: expect.stringContaining('renamed') })
  })
})
