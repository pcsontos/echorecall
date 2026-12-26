import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TagLib } from 'taglib-wasm'
import { encodeWav } from '../../src/core/audio/pcm'
import { TagLibAudioTagger } from '../../src/core/tagging/taglib-tagger'
import type { Format, Metadata } from '../../src/core/shared/types'

// pcsontos/issue-tracker#253: an MP3 keeps the track and disc total inside the number (`2/5`).

const fixture = (ext: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', 'audio', `sine.${ext}`))

const audio = (format: Format) => (format === 'wav' ? encodeWav(Buffer.alloc(1600)) : fixture(format))

let tagger: TagLibAudioTagger
let taglib: TagLib
beforeAll(async () => {
  tagger = await TagLibAudioTagger.create()
  taglib = await TagLib.initialize({ forceWasmType: 'emscripten' })
})

/** The track and disc properties in the file, as another tool would see them. */
async function numbers(bytes: Buffer) {
  const file = await taglib.open(new Uint8Array(bytes))
  try {
    const { trackNumber, totalTracks, discNumber, totalDiscs } = file.properties() as Record<string, string[] | undefined>
    return { trackNumber, totalTracks, discNumber, totalDiscs }
  } finally {
    file.dispose()
  }
}

async function outside(bytes: Buffer, props: Record<string, string[]>): Promise<Buffer> {
  const file = await taglib.open(new Uint8Array(bytes))
  try {
    file.setProperties(props)
    file.save()
    return Buffer.from(file.getFileBuffer())
  } finally {
    file.dispose()
  }
}

/** An MP3 whose only Tag is a TXXX frame, which taglib-wasm cannot write for a total. */
function withTextFrame(name: string, value: string): Buffer {
  const mp3 = fixture('mp3')
  const size = (at: number) => mp3.subarray(at, at + 4).reduce((n, byte) => n * 128 + byte, 0)
  const body = Buffer.from(`\x03${name}\0${value}`)
  const frame = Buffer.concat([Buffer.from('TXXX'), Buffer.from([0, 0, 0, body.length, 0, 0]), body])
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, frame.length]), frame, mp3.subarray(10 + size(6))])
}

/** A row with the built-in track (or none) and custom text fields. */
const row = (track: string | undefined, ...fields: [string, string][]): Metadata => ({
  title: 'T',
  ...(track === undefined ? {} : { track }),
  ...(fields.length ? { customText: fields.map(([description, value]) => ({ description, value })) } : {}),
})

const cases: { name: string; tags: Metadata; track?: string[]; disc?: string[]; skipped: string[] }[] = [
  { name: 'a track and a total', tags: row('2', ['TotalTracks', '5']), track: ['2/5'], skipped: [] },
  { name: 'the other name of the total', tags: row('2', ['tracktotal', '5']), track: ['2/5'], skipped: [] },
  { name: 'a total only', tags: row(undefined, ['TotalTracks', '5']), skipped: ['customText.TotalTracks'] },
  { name: 'a track that holds another total', tags: row('2/5', ['TotalTracks', '6']), track: ['2/5'], skipped: ['customText.TotalTracks'] },
  { name: 'a track that holds the same total', tags: row('2/5', ['TotalTracks', '05']), track: ['2/5'], skipped: [] },
  { name: 'two different totals', tags: row('2', ['TotalTracks', '5'], ['TrackTotal', '6']), track: ['2/5'], skipped: ['customText.TrackTotal'] },
  { name: 'the same total twice', tags: row('2', ['TotalTracks', '5'], ['TotalTracks', '5']), track: ['2/5'], skipped: [] },
  { name: 'a track that is not a number', tags: row('A2', ['TotalTracks', '5']), track: ['A2'], skipped: ['customText.TotalTracks'] },
  { name: 'a total that is not a number', tags: row('2', ['TotalTracks', 'abc']), track: ['2'], skipped: ['customText.TotalTracks'] },
  // taglib-wasm would drop the second number to make room for the total.
  { name: 'two track numbers', tags: row('2', ['TrackNumber', '7'], ['TotalTracks', '5']), track: ['2', '7'], skipped: ['customText.TotalTracks'] },
  { name: 'a disc and a total', tags: row('4', ['DiscNumber', '1'], ['TotalDiscs', '3']), track: ['4'], disc: ['1/3'], skipped: [] },
  { name: 'the other name of the disc total', tags: row(undefined, ['DiscTotal', '3'], ['DiscNumber', '1']), disc: ['1/3'], skipped: [] },
  { name: 'a disc that holds another total', tags: row(undefined, ['DiscNumber', '1/2'], ['TotalDiscs', '3']), disc: ['1/2'], skipped: ['customText.TotalDiscs'] },
  { name: 'a disc total only', tags: row(undefined, ['TotalDiscs', '3']), skipped: ['customText.TotalDiscs'] },
  {
    name: 'a URL named like a total',
    tags: { ...row('2'), customUrl: [{ description: 'TotalTracks', url: '5' }] },
    track: ['2'],
    skipped: ['customUrl.TotalTracks'],
  },
]

describe('totals in an MP3', () => {
  it.each(cases)('writes $name, reports what is left out and reads the row back', async ({ tags, track, disc, skipped }) => {
    const result = await tagger.tag('mp3', audio('mp3'), tags)
    expect(await numbers(result.bytes)).toEqual({ trackNumber: track, discNumber: disc })
    expect(result.skipped).toEqual(skipped)
    expect(await tagger.readTags('mp3', result.bytes, tags)).toEqual(tags)
  })

  it('keeps 2/5 as the track when the row has no totals field', async () => {
    const { bytes } = await tagger.tag('mp3', audio('mp3'), row('2/5'))
    expect(await tagger.readTags('mp3', bytes, {})).toEqual(row('2/5'))
    expect(await tagger.readTags('mp3', bytes, row('2'))).toEqual(row('2/5'))
  })

  it.each([
    { name: 'the total', before: row('2', ['TotalTracks', '5']), after: row('2'), left: { trackNumber: ['2'] } },
    { name: 'the track', before: row('2', ['TotalTracks', '5']), after: row(undefined, ['TotalTracks', '5']), left: {} },
    { name: 'both', before: row('2', ['TotalTracks', '5']), after: row(undefined), left: {} },
    {
      name: 'the disc total',
      before: row(undefined, ['DiscNumber', '1'], ['TotalDiscs', '3']),
      after: row(undefined, ['DiscNumber', '1']),
      left: { discNumber: ['1'] },
    },
  ])('removes $name from the file', async ({ before, after, left }) => {
    const { bytes } = await tagger.tag('mp3', audio('mp3'), before)
    const edited = (await tagger.tag('mp3', bytes, after, before)).bytes
    expect(await numbers(edited)).toEqual(left)
    expect(await tagger.readTags('mp3', edited, after)).toEqual(after)
  })

  it('moves the total from its field into the track', async () => {
    const before = row('2', ['TotalTracks', '5'])
    const { bytes } = await tagger.tag('mp3', audio('mp3'), before)
    expect(await numbers((await tagger.tag('mp3', bytes, row('2/5'), before)).bytes)).toEqual({ trackNumber: ['2/5'] })
  })

  it.each([
    { file: '2/6', track: '2', total: '6' },
    { file: '3/6', track: '3', total: '6' },
    { file: '2', track: '2', total: undefined },
  ])('takes over $file written by another tool', async ({ file, track, total }) => {
    const tags = row('2', ['TotalTracks', '5'])
    const { bytes } = await tagger.tag('mp3', audio('mp3'), tags)
    const edited = await outside(bytes, { TRACKNUMBER: [file], TRACKTOTAL: [] })
    expect(await numbers(edited)).toEqual({ trackNumber: [file] })
    expect(await tagger.readTags('mp3', edited, tags)).toEqual(total ? row(track, ['TotalTracks', total]) : row(track))
  })

  // A v2.2.0 Re-read left rows like the first one behind.
  it.each([
    { tags: row('2/5', ['TotalTracks', '5']), edit: '2/6', after: row('2/6', ['TotalTracks', '6']) },
    { tags: row('2/5', ['TotalTracks', '5']), edit: '2', after: row('2') },
    { tags: row('2', ['TotalTracks', '5'], ['TrackTotal', '5']), edit: '3/6', after: row('3', ['TotalTracks', '6'], ['TrackTotal', '6']) },
    { tags: row('2', ['TotalTracks', '5'], ['TrackTotal', '5']), edit: '2', after: row('2') },
  ])('lets every field that holds the total in the file follow it to $edit (%#)', async ({ tags, edit, after }) => {
    const { bytes } = await tagger.tag('mp3', audio('mp3'), tags)
    const edited = await outside(bytes, { TRACKNUMBER: [edit], TRACKTOTAL: [] })
    expect(await tagger.readTags('mp3', edited, tags)).toEqual(after)
    expect(await tagger.readTags('mp3', edited, after)).toEqual(after)
  })

  it.each(['TRACKTOTAL', 'TotalTracks'])('replaces a separate %s frame from another tool', async (name) => {
    const file = withTextFrame(name, '9')
    expect(await numbers(file)).toEqual({ totalTracks: ['9'] })
    const total = row(undefined, ['TotalTracks', '9'])
    expect(await numbers((await tagger.tag('mp3', file, total, total)).bytes)).toEqual({})
    expect(await numbers((await tagger.tag('mp3', file, row(undefined), total)).bytes)).toEqual({})
    const both = row('2', ['TotalTracks', '9'])
    expect(await tagger.readTags('mp3', file, both)).toEqual({ customText: both.customText })
    expect(await numbers((await tagger.tag('mp3', file, both, total)).bytes)).toEqual({ trackNumber: ['2/9'] })
  })

  it('takes over a disc number written by another tool', async () => {
    const tags = row(undefined, ['DiscNumber', '1'], ['TotalDiscs', '3'])
    const { bytes } = await tagger.tag('mp3', audio('mp3'), tags)
    const edited = await outside(bytes, { DISCNUMBER: ['2/4'], DISCTOTAL: [] })
    expect(await tagger.readTags('mp3', edited, tags)).toEqual(row(undefined, ['DiscNumber', '2'], ['TotalDiscs', '4']))
  })

  it('keeps a total that never got into the file when another tool changes the track', async () => {
    const tags = row('2/5', ['TotalTracks', '6'])
    const { bytes } = await tagger.tag('mp3', audio('mp3'), tags)
    const edited = await outside(bytes, { TRACKNUMBER: ['3/7'] })
    expect(await tagger.readTags('mp3', edited, tags)).toEqual(row('3/7', ['TotalTracks', '6']))
  })

  // Up to v2.2.0 a total without a number was written as 0/5.
  it.each([row(undefined, ['TotalTracks', '5'], ['TotalDiscs', '3']), row(undefined)])(
    'ignores 0/5 from an earlier version and removes it on the next save (%j)',
    async (tags) => {
      const old = await outside((await tagger.tag('mp3', audio('mp3'), tags)).bytes, { TRACKNUMBER: ['0/5'], DISCNUMBER: ['0/3'] })
      expect(await numbers(old)).toEqual({ trackNumber: ['0/5'], discNumber: ['0/3'] })
      expect(await tagger.readTags('mp3', old, tags)).toEqual(tags)
      expect(await numbers((await tagger.tag('mp3', old, tags, tags)).bytes)).toEqual({})
    },
  )
})

describe('totals in the other formats', () => {
  it.each(['wav', 'flac', 'opus'] as const)('stay separate in %s', async (format) => {
    const tags = row('2/5', ['TotalTracks', '6'], ['DiscNumber', '1'], ['TotalDiscs', '3'])
    const { bytes, skipped } = await tagger.tag(format, audio(format), tags)
    expect(await numbers(bytes)).toEqual({ trackNumber: ['2/5'], totalTracks: ['6'], discNumber: ['1'], totalDiscs: ['3'] })
    expect(skipped).toEqual([])
    expect(await tagger.readTags(format, bytes, tags)).toEqual(tags)

    const totalOnly = row(undefined, ['TotalTracks', '5'])
    const only = await tagger.tag(format, audio(format), totalOnly)
    expect(await numbers(only.bytes)).toEqual({ totalTracks: ['5'] })
    expect(await numbers((await tagger.tag(format, only.bytes, row(undefined), totalOnly)).bytes)).toEqual({})
  })
})
