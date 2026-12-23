import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TagLib } from 'taglib-wasm'
import { TagLibAudioTagger } from '../../src/core/tagging/taglib-tagger'
import type { CustomTextEntry, CustomUrlEntry, Format, Metadata } from '../../src/core/shared/types'

// pcsontos/issue-tracker#246: custom fields and custom URLs in a Re-read, on real files.
// "Outside" edits go through taglib-wasm directly, the way another tool would write them.

const fixture = (ext: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', 'audio', `sine.${ext}`))

/** A 16-bit mono PCM WAV with a few silent samples; there is no WAV fixture file. */
function wav(): Buffer {
  const buf = Buffer.alloc(44 + 1600)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + 1600, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(8000, 24)
  buf.writeUInt32LE(16000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(1600, 40)
  return buf
}
const audio = (format: Format) => (format === 'wav' ? wav() : fixture(format))

const all = ['mp3', 'wav', 'flac', 'opus'] as const
const id3 = ['mp3', 'wav'] as const
const vorbis = ['flac', 'opus'] as const

let tagger: TagLibAudioTagger
let taglib: TagLib
beforeAll(async () => {
  tagger = await TagLibAudioTagger.create()
  taglib = await TagLib.initialize({ forceWasmType: 'emscripten' })
})

const text = (...entries: [string, string][]): CustomTextEntry[] =>
  entries.map(([description, value]) => ({ description, value }))
const url = (...entries: [string, string][]): CustomUrlEntry[] =>
  entries.map(([description, u]) => ({ description, url: u }))

/** The file as EchoRecall writes it for `row`. */
const written = async (format: Format, row: Metadata, previous?: Metadata, bytes = audio(format)) =>
  (await tagger.tag(format, bytes, row, previous)).bytes

/** The same file after another tool set `props` (an empty list removes the key). */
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

describe('Re-read: custom text fields', () => {
  it.each(all)('changes, adds and clears a field as the %s file does', async (format) => {
    const row: Metadata = { title: 'T', customText: text(['Guest', 'Anna'], ['Series', 'One'], ['Mood', 'calm']) }
    const edited = await outside(await written(format, row), { GUEST: ['Béla'], SERIES: [], EPISODE: ['7'] })
    expect(await tagger.readTags(format, edited, row)).toEqual({
      title: 'T',
      customText: text(['Guest', 'Béla'], ['Mood', 'calm'], ['EPISODE', '7']),
    })
  })

  it.each(all)('keeps the spelling of an accented name in %s', async (format) => {
    const row: Metadata = { customText: text(['Vendég', 'Anna'], ['Fő szereplő', 'Béla']) }
    const bytes = await written(format, row)
    expect(await tagger.readTags(format, bytes, row)).toEqual(row)
  })

  it.each(vorbis)('keeps in %s the fields the format cannot store', async (format) => {
    const row: Metadata = {
      title: 'T',
      customText: text(['Гость', 'Anna'], ['Guest', 'Béla']),
      customUrl: url(['Home', 'https://example.com']),
    }
    const edited = await outside(await written(format, row), { GUEST: [] })
    expect(await tagger.readTags(format, edited, row)).toEqual({
      title: 'T',
      customText: text(['Гость', 'Anna']),
      customUrl: url(['Home', 'https://example.com']),
    })
  })

  it.each(all)('finds in %s a field that taglib-wasm reads back under another name', async (format) => {
    const row: Metadata = { customText: text(['Organization', 'Acme']) }
    const bytes = await written(format, row)
    expect(await tagger.readTags(format, bytes, row)).toEqual(row)
    const edited = await outside(bytes, { ORGANIZATION: ['Other'] })
    expect(await tagger.readTags(format, edited, row)).toEqual({ customText: text(['Organization', 'Other']) })
  })

  it.each(all)('finds in %s the spaced names other tools use for standard fields', async (format) => {
    const row: Metadata = {
      customText: text(
        ['MusicBrainz Album Id', 'a'], ['MusicBrainz Artist Id', 'b'], ['Acoustid Fingerprint', 'c'], ['MusicIP PUID', 'd'],
      ),
    }
    const bytes = await written(format, row)
    expect(await tagger.readTags(format, bytes, row)).toEqual(row)
    const edited = await outside(bytes, { 'MUSICBRAINZ ALBUM ID': ['new'] })
    expect(await tagger.readTags(format, edited, row)).toEqual({
      customText: text(
        ['MusicBrainz Album Id', 'new'], ['MusicBrainz Artist Id', 'b'], ['Acoustid Fingerprint', 'c'], ['MusicIP PUID', 'd'],
      ),
    })
  })

  it.each(all)('keeps in %s a field whose value cannot be read back', async (format) => {
    const row: Metadata = { title: 'T', track: '2', customText: text(['Lyrics', 'la la'], ['TrackTotal', '5']) }
    expect(await tagger.readTags(format, await written(format, row), row)).toMatchObject({ customText: row.customText })
  })
})

// The PATCH body is not validated entry by entry, so a row may hold such an entry.
describe('Re-read: a malformed custom field in the row', () => {
  it('does not make the file unreadable', async () => {
    const row = { title: 'T', customText: [{ value: 'no name' }, null] } as unknown as Metadata
    expect(await tagger.readTags('mp3', await written('mp3', row), row)).toMatchObject({ title: 'T' })
  })
})

describe('Re-read: several fields under one name in the file', () => {
  // The table decided on pcsontos/issue-tracker#202, with the row `first = Anna, second = Béla`.
  const cases = [
    { file: ['Anna', 'Béla'], first: 'Anna', second: 'Béla', added: undefined },
    { file: ['Béla'], first: undefined, second: 'Béla', added: undefined },
    { file: ['Anna', 'Cili'], first: 'Anna', second: 'Cili', added: undefined },
    { file: ['Anna', 'Béla', 'Cili'], first: 'Anna', second: 'Béla', added: 'Cili' },
  ]
  const entries = (...list: [string, string | undefined][]) =>
    text(...list.filter((e): e is [string, string] => e[1] !== undefined))

  describe.each(cases)('$file', ({ file, first, second, added }) => {
    it.each(vorbis)('pairs names that differ in accents in %s', async (format) => {
      const row: Metadata = { customText: text(['Vendég', 'Anna'], ['Vendeg', 'Béla']) }
      const edited = await outside(await written(format, row), { VENDEG: file })
      expect(await tagger.readTags(format, edited, row)).toEqual({
        customText: entries(['Vendég', first], ['Vendeg', second], ['Vendég', added]),
      })
    })

    it.each(all)('pairs names that differ in case in %s', async (format) => {
      const row: Metadata = { customText: text(['Guest', 'Anna'], ['guest', 'Béla']) }
      const edited = await outside(await written(format, row), { GUEST: file })
      expect(await tagger.readTags(format, edited, row)).toEqual({
        customText: entries(['Guest', first], ['guest', second], ['Guest', added]),
      })
    })

    it.each(vorbis)('pairs a custom field with the built-in Tag it shares a name with in %s', async (format) => {
      const row: Metadata = { artist: 'Anna', customText: text(['Ártist', 'Béla']) }
      const edited = await outside(await written(format, row), { ARTIST: file })
      expect(await tagger.readTags(format, edited, row)).toEqual({
        ...(first && { artist: first }),
        customText: entries(['Ártist', second], ['ARTIST', added]),
      })
    })
  })

  it.each(vorbis)('reads a changed %s value as the custom field when the row has no such built-in Tag', async (format) => {
    const row: Metadata = { customText: text(['Description', 'Mine'], ['Ártist', 'Anna']) }
    const bytes = await written(format, row)
    expect(await tagger.readTags(format, bytes, row)).toEqual(row)
    const edited = await outside(bytes, { DESCRIPTION: ['Changed'], ARTIST: ['Anna', 'Béla'] })
    expect(await tagger.readTags(format, edited, row)).toEqual({
      artist: 'Béla',
      customText: text(['Description', 'Changed'], ['Ártist', 'Anna']),
    })
  })

  it.each(all)('keeps in %s a custom field called Language apart from the languages', async (format) => {
    const row: Metadata = { languages: ['eng', 'hun'], customText: text(['Language', 'mixed']) }
    const bytes = await written(format, row)
    expect(await tagger.readTags(format, bytes, row)).toEqual(row)
    const edited = await outside(bytes, { LANGUAGE: ['ger', 'mixed'] })
    expect(await tagger.readTags(format, edited, row)).toEqual({ ...row, languages: ['ger'] })
  })
})

// taglib-wasm stores both under one key. Up to v2.1.1 only the one written last got into the file.
describe('Re-read: two names taglib-wasm stores as one', () => {
  const pairs: { key: string; row: Metadata; changed: Metadata }[] = [
    {
      key: 'ALBUMARTIST',
      row: { albumArtist: 'X', customText: text(['Album Artist', 'Y']) },
      changed: { albumArtist: 'X', customText: text(['Album Artist', 'new']) },
    },
    ...[['UPC', 'EAN'], ['UPC', 'Barcode'], ['Barcode', 'UPC']].map(([a, b]) => ({
      key: 'BARCODE',
      row: { customText: text([a!, 'X'], [b!, 'Y']) },
      changed: { customText: text([a!, 'X'], [b!, 'new']) },
    })),
    {
      key: 'LABEL',
      row: { customText: text(['Organization', 'X'], ['Label', 'Y']) },
      changed: { customText: text(['Organization', 'X'], ['Label', 'new']) },
    },
  ]
  describe.each(pairs)('$row', ({ key, row, changed }) => {
    // [the value of the first field, the value of the second]
    const values = [row.albumArtist, ...row.customText!.map((f) => f.value)].filter((v) => v !== undefined)

    it.each(all)('follows an outside edit of either value in %s', async (format) => {
      const bytes = await written(format, row)
      expect(await tagger.readTags(format, bytes, row)).toEqual(row)
      expect(await tagger.readTags(format, await outside(bytes, { [key]: [values[0]!, 'new'] }), row)).toEqual(changed)
      expect(await tagger.readTags(format, await outside(bytes, { [key]: [...values, 'third'] }), row)).toMatchObject({
        customText: [...row.customText!, { value: 'third' }],
      })
      expect(await tagger.readTags(format, await outside(bytes, { [key]: [] }), row)).toEqual({})
    })

    it.each(all)('keeps the one an earlier version left out of the %s file', async (format) => {
      const bytes = await outside(audio(format), { [key]: [values[1]!] })
      expect(await tagger.readTags(format, bytes, row)).toEqual(row)
      expect(await tagger.readTags(format, await outside(bytes, { [key]: [] }), row)).toEqual({})
    })

    it.each(all)('gives a single new value in %s to the first field', async (format) => {
      const edited = await outside(await written(format, row), { [key]: ['new'] })
      const [first, ...rest] = row.customText!
      expect(await tagger.readTags(format, edited, row)).toEqual(
        row.albumArtist ? { ...row, albumArtist: 'new' } : { customText: [{ ...first!, value: 'new' }, ...rest] },
      )
    })

    // The file cannot tell this from one an earlier version wrote.
    it.each(all)('keeps both when another tool removed one of them from %s', async (format) => {
      const bytes = await written(format, row)
      for (const value of values) {
        expect(await tagger.readTags(format, await outside(bytes, { [key]: [value!] }), row)).toEqual(row)
      }
    })
  })

  it.each(id3)('reads back from %s a custom URL and a custom text stored as one', async (format) => {
    const row: Metadata = { customText: text(['UPC', '1']), customUrl: url(['EAN', 'https://a.example']) }
    expect(await tagger.readTags(format, await written(format, row), row)).toEqual(row)
  })

  it.each(id3)('follows a changed URL frame in %s beside a custom text stored under its key', async (format) => {
    const imported = await outside(audio(format), { 'URL:BARCODE': ['https://old.example'] })
    const row: Metadata = { customText: text(['UPC', '1']), customUrl: url(['BARCODE', 'https://old.example']) }
    const bytes = await written(format, row, { customUrl: row.customUrl }, imported)
    expect(await tagger.readTags(format, bytes, row)).toEqual(row)
    const edited = await outside(bytes, { 'URL:BARCODE': ['https://new.example'] })
    expect(await tagger.readTags(format, edited, row)).toEqual({
      ...row,
      customUrl: url(['BARCODE', 'https://new.example']),
    })
  })
})

describe('Re-read: custom URLs', () => {
  it.each(id3)('reads a URL EchoRecall wrote to %s as that URL, also when it changed', async (format) => {
    const row: Metadata = { customText: text(['Home', 'a house']), customUrl: url(['Home', 'https://a.example']) }
    const bytes = await written(format, row)
    expect(await tagger.readTags(format, bytes, row)).toEqual(row)
    const edited = await outside(bytes, { HOME: ['a house', 'https://b.example'] })
    expect(await tagger.readTags(format, edited, row)).toEqual({ ...row, customUrl: url(['Home', 'https://b.example']) })
    expect(await tagger.readTags(format, await outside(bytes, { HOME: [] }), row)).toEqual({})
  })

  it.each(id3)('reads a real URL frame in %s as a custom URL', async (format) => {
    const bytes = await outside(audio(format), { 'URL:SHOP': ['https://shop.example'] })
    expect(bytes.includes('WXXX')).toBe(true)
    expect(await tagger.readTags(format, bytes, {})).toEqual({ customUrl: url(['SHOP', 'https://shop.example']) })
    const row: Metadata = { customUrl: url(['Shop', 'https://old.example']) }
    expect(await tagger.readTags(format, bytes, row)).toEqual({ customUrl: url(['Shop', 'https://shop.example']) })
  })

  it.each(id3)('reads a real URL frame in %s that is named like a built-in Tag', async (format) => {
    const bytes = await outside(audio(format), { COMMENT: ['C'], 'URL:COMMENT': ['https://shop.example'] })
    const row: Metadata = { comment: 'C', customUrl: url(['COMMENT', 'https://shop.example']) }
    expect(await tagger.readTags(format, bytes, {})).toEqual(row)
    expect(await tagger.readTags(format, bytes, row)).toEqual(row)
  })

  it.each(id3)('edits and removes a real URL frame in %s without leaving a copy', async (format) => {
    const bytes = await outside(audio(format), { 'URL:SHOP': ['https://shop.example'] })
    const row = await tagger.readTags(format, bytes, {})

    const retitled = await written(format, { ...row, title: 'T' }, row, bytes)
    expect(retitled.includes('WXXX')).toBe(true) // still a URL frame for other tools
    expect(await tagger.readTags(format, retitled, { ...row, title: 'T' })).toEqual({ ...row, title: 'T' })

    const next: Metadata = { customUrl: url(['SHOP', 'https://new.example']) }
    expect(await tagger.readTags(format, await written(format, next, row, bytes), {})).toEqual(next)
    expect(await tagger.readTags(format, await written(format, {}, row, bytes), {})).toEqual({})
  })
})

describe('Re-read: what is not a custom field', () => {
  it.each(all)('ignores cover art, encoder, contact, lyrics and other standard fields in %s', async (format) => {
    const file = await taglib.open(new Uint8Array(audio(format)))
    file.setProperties({
      TITLE: ['T'], ENCODER: ['Lavf'], ENCODING: ['LAME'], CONTACT: ['me'], LYRICS: ['la'], UNSYNCEDLYRICS: ['la'],
      'COMMENT:ID': ['x'], MOOD: ['calm'], LENGTH: ['300'], ARTISTWEBPAGE: ['https://example.com'],
    })
    file.setPictures([{ mimeType: 'image/png', data: new Uint8Array([1, 2, 3]), type: 'FrontCover' }])
    file.save()
    const bytes = Buffer.from(file.getFileBuffer())
    file.dispose()
    // taglib-wasm writes no cover into a WAV, and Opus holds it as base64.
    if (format === 'mp3' || format === 'flac') expect(bytes.includes('image/png')).toBe(true)
    expect(await tagger.readTags(format, bytes, {})).toEqual({ title: 'T' })
  })

  it.each(all)('ignores the people credits (TIPL) in %s, unless the row has the field', async (format) => {
    const bytes = await outside(audio(format), {
      ARRANGER: ['a'], ENGINEER: ['b'], PRODUCER: ['c'], MIXER: ['d'], DJMIXER: ['e'], 'PERFORMER:VIOLIN': ['f'],
    })
    if (format === 'mp3' || format === 'wav') expect(bytes.includes('TIPL')).toBe(true)
    expect(await tagger.readTags(format, bytes, {})).toEqual({})
    const row: Metadata = { customText: text(['Engineer', 'old']) }
    expect(await tagger.readTags(format, bytes, row)).toEqual({ customText: text(['Engineer', 'b']) })
  })

  // "Vendég" as v2.1.0 wrote it: garbled by the first save, and again by every later one.
  it.each(id3)('does not import garbled copies of a known name from %s, nor lose the field', async (format) => {
    const row: Metadata = { customText: text(['Vendég', 'Anna']), customUrl: url(['Főoldal', 'https://example.com']) }
    const garbled = {
      'VEND\u00c3\u0089G': ['Anna'], 'VEND\u00c3\u0083\u00c2\u0089G': ['Anna'], 'F\u00c5\u0090OLDAL': ['https://example.com'],
    }
    // Only garbled copies: the file says nothing about the field, so the row keeps it.
    expect(await tagger.readTags(format, await outside(audio(format), garbled), row)).toEqual(row)
    const both = await outside(audio(format), { ...garbled, VENDÉG: ['Béla'] })
    expect(await tagger.readTags(format, both, row)).toEqual({ ...row, customText: text(['Vendég', 'Béla']) })
  })
})

describe('Re-read after a write', () => {
  const row: Metadata = {
    title: 'Árvíztűrő', artist: 'A', album: 'Al', genre: 'Speech', comment: 'C', recordedAt: '2026-06-17T10:00:00Z',
    track: '2/5', languages: ['eng', 'hun'], notes: 'N', encodedBy: 'E', albumArtist: 'AA', composer: 'Co', bpm: 128,
    customText: text(
      ['Mood', 'calm'], ['Vendég', 'Anna'], ['Comment', 'mine'], ['Description', 'D'], ['Date', '2026-01-01T08:00:00Z'],
      ['Гость', 'G'], ['bpm', 'fast'],
    ),
    customUrl: url(['Home', 'https://example.com'], ['Mood', 'https://mood.example']),
  }
  it.each(all)('gives the same Tags back from %s', async (format) => {
    expect(await tagger.readTags(format, await written(format, row), row)).toEqual(row)
  })

  // TagLib upper-cases ASCII only, so another tool's "Vendég" is VENDéG, not our VENDÉG.
  it.each(id3)('leaves no second copy of an accented field another tool added to %s', async (format) => {
    const bytes = await outside(audio(format), { Vendég: ['Anna'], 'URL:Főoldal': ['https://a.example'] })
    const imported = await tagger.readTags(format, bytes, {})
    expect(imported).toEqual({ customText: text(['VENDÉG', 'Anna']), customUrl: url(['FŐOLDAL', 'https://a.example']) })
    const next: Metadata = { customText: text(['VENDÉG', 'Béla']), customUrl: url(['FŐOLDAL', 'https://b.example']) }
    expect(await tagger.readTags(format, await written(format, next, imported, bytes), {})).toEqual(next)
  })
})
