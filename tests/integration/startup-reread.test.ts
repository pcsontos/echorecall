import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteAppConfigRepository } from '../../src/core/settings/sqlite-app-config-repository'
import { getStartupReread, rereadAtStartup, setStartupReread } from '../../src/core/settings/startup-reread'

// pcsontos/issue-tracker#250: the "Re-read tags at startup" switch, over a real SQLite file.

let dir: string
let config: SqliteAppConfigRepository
const reopen = () => new SqliteAppConfigRepository(join(dir, 'echorecall.db'))

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'echorecall-startup-reread-'))
  config = reopen()
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('the "Re-read tags at startup" setting', () => {
  it('is on until it is turned off, and keeps its state across a restart', () => {
    expect(getStartupReread({ config })).toEqual({ enabled: true })

    expect(setStartupReread({ config }, { enabled: false })).toEqual({ enabled: false })
    expect(getStartupReread({ config: reopen() })).toEqual({ enabled: false })

    expect(setStartupReread({ config }, { enabled: true })).toEqual({ enabled: true })
    expect(getStartupReread({ config: reopen() })).toEqual({ enabled: true })
  })

  it.each([undefined, null, {}, { enabled: 'false' }])('leaves the setting as it is for %j', (input) => {
    setStartupReread({ config }, { enabled: false })
    expect(setStartupReread({ config }, input)).toEqual({ enabled: false })
  })
})

describe('the Re-read at startup', () => {
  const counts = { updated: 1, unchanged: 2, unreadable: 0 }

  it('goes over the whole Library while the setting is on', async () => {
    const rereadAll = vi.fn(async () => counts)
    expect(await rereadAtStartup({ config }, async () => ({ rereadAll }))).toEqual(counts)
  })

  it('does not even open the Library while the setting is off', async () => {
    setStartupReread({ config }, { enabled: false })
    const library = vi.fn(async () => ({ rereadAll: async () => counts }))
    expect(await rereadAtStartup({ config }, library)).toEqual({ updated: 0, unchanged: 0, unreadable: 0 })
    expect(library).not.toHaveBeenCalled()
  })
})
