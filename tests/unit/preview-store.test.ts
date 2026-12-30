import { mkdtemp, readdir, rm } from 'node:fs/promises'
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
