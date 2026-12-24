import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileAudioStore } from '../../src/core/library/audio-store'
import { LibraryService } from '../../src/core/library/library-service'
import { SqliteGenerationRepository } from '../../src/core/library/sqlite-repository'
import type { Metadata } from '../../src/core/shared/types'

// pcsontos/issue-tracker#205: the Genre and Language filters over HTTP. Runs the real route
// handlers over a real SQLite repository; only what Nitro auto-imports and the service
// container are replaced.

let service: LibraryService
vi.mock('../../server/utils/container', () => ({ getLibraryService: async () => service }))

interface FakeEvent { path: string; node: { res: { statusCode: number } } }
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('getQuery', (event: FakeEvent) => Object.fromEntries(new URL(event.path, 'http://localhost').searchParams))
afterAll(() => vi.unstubAllGlobals())

async function get(route: { default: unknown }, path: string) {
  const event: FakeEvent = { path, node: { res: { statusCode: 200 } } }
  const body = await (route.default as (event: FakeEvent) => Promise<unknown>)(event)
  return { status: event.node.res.statusCode, body }
}
async function listed(query: string) {
  const { body } = await get(await import('../../server/api/generations.get'), `/api/generations?${query}`)
  return (body as { generations: { id: string }[] }).generations.map((g) => g.id).sort()
}

let repo: SqliteGenerationRepository
beforeEach(() => {
  repo = new SqliteGenerationRepository(':memory:')
  service = new LibraryService(repo, new FileAudioStore('/nonexistent'))
  const add = (id: string, metadata: Metadata) => repo.insert({
    id, text: id, voiceId: 'alloy', model: null, format: 'mp3', speed: null,
    createdAt: '2026-06-15T10:00:00.000Z', path: `audio/${id}.mp3`, metadata,
  })
  add('spaced', { genre: 'Podcast ', languages: [' hu'] })
  add('plain', { genre: 'Podcast', languages: ['hu'] })
})

describe('GET /api/generations', () => {
  it('matches the genre and the language exactly, spaces around them included', async () => {
    expect(await listed('genre=Podcast+')).toEqual(['spaced'])
    expect(await listed('genre=Podcast')).toEqual(['plain'])
    expect(await listed('language=%20hu')).toEqual(['spaced'])
    expect(await listed('language=hu')).toEqual(['plain'])
  })

  it('takes a blank genre or language as no filter', async () => {
    expect(await listed('genre=+&language=')).toEqual(['plain', 'spaced'])
  })
})

describe('GET /api/library/filter-values', () => {
  const read = async () => get(await import('../../server/api/library/filter-values.get'), '/api/library/filter-values')

  it('returns the genres and languages of the whole Library as stored', async () => {
    const { status, body } = await read()
    expect(status).toBe(200)
    const { genres, languages } = body as { genres: string[]; languages: string[] }
    expect(genres.sort()).toEqual(['Podcast', 'Podcast '])
    expect(languages.sort()).toEqual([' hu', 'hu'])
  })

  it('answers with an error when the values cannot be read', async () => {
    repo.close()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { status, body } = await read()
    expect(status).toBe(500)
    expect(body).toMatchObject({ error: { code: 'INTERNAL' } })
    log.mockRestore()
  })
})
