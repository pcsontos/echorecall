import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LibraryService } from '../../src/core/library/library-service'
import { SqliteGenerationRepository } from '../../src/core/library/sqlite-repository'
import { FileAudioStore } from '../../src/core/library/audio-store'
import { NotFoundError } from '../../src/core/shared/errors'
import type { GenerationRepository } from '../../src/core/library/repository'

let dir: string
let service: LibraryService
let repo: SqliteGenerationRepository
let audio: FileAudioStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'echorecall-lib-'))
  repo = new SqliteGenerationRepository(':memory:')
  audio = new FileAudioStore(dir)
  service = new LibraryService(repo, audio)
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('LibraryService', () => {
  it('saves a generation: persists metadata + audio and returns the entry', async () => {
    const mp3 = Buffer.from('fake-mp3')
    const entry = await service.save({ text: 'hi', voiceId: 'alloy' }, mp3)

    expect(entry.id).toBeTruthy()
    expect(entry.text).toBe('hi')
    expect(entry.voiceId).toBe('alloy')
    expect(entry.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    expect(repo.get(entry.id)).toBeTruthy()
    expect(Buffer.compare(await service.readAudio(entry.id), mp3)).toBe(0)
  })

  it('lists saved generations newest-first', async () => {
    await service.save({ text: 'one', voiceId: 'alloy' }, Buffer.from('a'))
    await new Promise((r) => setTimeout(r, 5))
    await service.save({ text: 'two', voiceId: 'nova' }, Buffer.from('b'))
    const texts = service.list().rows.map((g) => g.text)
    expect(texts[0]).toBe('two')
    expect(texts).toContain('one')
  })

  it('caches audio properties per id so the file is decoded only once (R-AUDIOPROPS)', async () => {
    // The list route calls audioPropertiesFor for every row on every request; decoding
    // the file via WASM each time is heavy. Audio content is immutable per id, so the
    // result is memoized and the decoder runs once.
    const decode = vi.fn(async () => ({ codec: 'MP3', bitrate: 320, sampleRate: 44100, duration: 5 }))
    const svc = new LibraryService(repo, audio, undefined, undefined, undefined, decode)
    const entry = await svc.save({ text: 'x', voiceId: 'alloy' }, Buffer.from('fake-mp3'))

    const first = await svc.audioPropertiesFor(entry)
    const second = await svc.audioPropertiesFor(entry)

    expect(first).toMatchObject({ codec: 'MP3', bitrate: 320, sampleRate: 44100 })
    expect(second).toEqual(first)
    expect(decode).toHaveBeenCalledTimes(1)
  })

  it('readAudio throws NotFound for unknown id', async () => {
    await expect(service.readAudio('missing')).rejects.toBeInstanceOf(NotFoundError)
  })

  it('delete removes row + audio; deleting unknown id throws NotFound', async () => {
    const entry = await service.save({ text: 'bye', voiceId: 'echo' }, Buffer.from('x'))
    await service.delete(entry.id)
    expect(repo.get(entry.id)).toBeUndefined()
    expect(await audio.existsAt(entry.path)).toBe(false)
    await expect(service.delete(entry.id)).rejects.toBeInstanceOf(NotFoundError)
  })

  it('cleans up the orphan audio file if the metadata insert fails (atomic save)', async () => {
    const failingRepo: GenerationRepository = {
      insert() {
        throw new Error('db down')
      },
      list: () => ({ rows: [], total: 0 }),
      filterValues: () => ({ genres: [], languages: [] }),
      ids: () => [],
      get: () => undefined,
      fileStamp: () => undefined,
      hasPath: () => false,
      update: () => false,
      delete: () => false,
      bulkDelete: () => [],
    }
    // Fixed clock + id make the dated, UUID-fallback path deterministic.
    const svc = new LibraryService(
      failingRepo,
      audio,
      () => new Date('2026-06-17T12:00:00.000Z'),
      () => 'fixed-id',
    )
    await expect(svc.save({ text: 'x', voiceId: 'alloy' }, Buffer.from('y'))).rejects.toThrow(
      'db down',
    )
    // The audio written before the failed insert (dated, slug-named path) must be
    // cleaned up so no orphan is left behind.
    expect(await audio.existsAt('audio/2026/06/17/fixed-id.mp3')).toBe(false)
  })
})
