import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TagLib } from 'taglib-wasm'
import { TagLibAudioTagger } from '../../src/core/tagging/taglib-tagger'
import { tagAudio } from '../../src/core/tagging/tag-audio'
import type { Format, Metadata } from '../../src/core/shared/types'

// GATED adapter test for the real taglib-wasm backend (research §1 spike). It is
// excluded from the default suite (vitest.config.ts only globs unit/integration)
// and runs via `pnpm test:adapters`. The WASM module runs in-process, so there is
// no system binary and no network — it is deterministic in CI.
//
// taglib-wasm cannot synthesise FLAC/Opus/MP3 containers from nothing, so we build
// a minimal valid WAV in-code. WAV shares TagLib's ID3v2 writer with MP3, so this
// confirms the ID3v2.4.0 path (the riskiest spike item, FR-019): multi-value TLAN,
// custom TXXX, and the custom-URL round-trip/fallback. The Vorbis skip-set is
// covered by the format-agnostic use-case test (tests/unit/tag-audio.test.ts).

/** Minimal valid 16-bit PCM mono WAV (a few silent samples). */
function minimalWav(): Buffer {
  const sampleRate = 8000
  const channels = 1
  const bits = 16
  const nSamples = 32
  const dataSize = nSamples * channels * (bits / 8)
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * (bits / 8), 28)
  buf.writeUInt16LE(channels * (bits / 8), 32)
  buf.writeUInt16LE(bits, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

/**
 * Untagged real containers, one per format taglib-wasm cannot build itself
 * (only WAV is assembled in code above). Generated once with ffmpeg 8.1 and
 * committed so the suite needs no system binary:
 *   ffmpeg -f lavfi -i sine=frequency=440:duration=0.3 <encoder> -map_metadata -1 sine.<ext>
 * with `<encoder>` = `-c:a libmp3lame -b:a 64k -write_id3v2 0 -write_xing 0` (mp3),
 * `-c:a flac` (flac) or `-c:a libopus -b:a 48k` (opus).
 */
function fixture(name: 'mp3' | 'flac' | 'opus'): Buffer {
  return readFileSync(join(import.meta.dirname, '..', 'fixtures', 'audio', `sine.${name}`))
}

const full: Metadata = {
  title: 'My Title',
  artist: 'My Artist',
  album: 'My Album',
  genre: 'Speech',
  comment: 'A spoken clip',
  recordedAt: '2026',
  track: '1/3',
  languages: ['eng', 'hun'],
  customText: [{ description: 'mood', value: 'calm' }],
  // 'homepage' is a non-reserved description: TagLib round-trips it. Descriptions
  // colliding with TagLib's reserved property keys (e.g. 'source') may be dropped
  // at the file-tag level — the library row keeps the value regardless (FR-030).
  customUrl: [{ description: 'homepage', url: 'https://example.com/clip' }],
}

let tagger: TagLibAudioTagger
let taglib: TagLib

beforeAll(async () => {
  tagger = await TagLibAudioTagger.create()
  taglib = await TagLib.initialize()
})

/** Read every property value back out of tagged bytes (case-insensitive search helper). */
async function readback(bytes: Buffer): Promise<Record<string, string[]>> {
  const file = await taglib.open(new Uint8Array(bytes))
  try {
    return file.properties() as Record<string, string[]>
  } finally {
    file.dispose()
  }
}

function findValue(props: Record<string, string[]>, value: string): boolean {
  return Object.values(props).some((arr) => arr?.includes(value))
}

describe('TagLibAudioTagger (real taglib-wasm)', () => {
  it('writes an ID3v2.4.0 tag into WAV with the full metadata set', async () => {
    const { bytes, skipped } = await tagger.tag('wav', minimalWav(), full)
    expect(skipped).toEqual([]) // WAV/ID3 carries everything

    // WAV stores the ID3v2 tag in a RIFF "ID3 " chunk; the inner header must be 2.4.0.
    const idx = bytes.indexOf(Buffer.from('ID3'))
    expect(idx).toBeGreaterThanOrEqual(0)
    // Scan for the real ID3v2 header (version byte 4 = 2.4) — the first "ID3"
    // match may be the RIFF chunk id, so find the one followed by a 2.x version.
    let major = -1
    for (let i = 0; i < bytes.length - 4; i++) {
      if (bytes.toString('latin1', i, i + 3) === 'ID3' && (bytes[i + 3] === 3 || bytes[i + 3] === 4)) {
        major = bytes[i + 3]!
        break
      }
    }
    expect(major).toBe(4) // ID3v2.4.0

    const props = await readback(bytes)
    expect(props.title).toEqual(['My Title'])
    expect(props.artist).toEqual(['My Artist'])
    expect(props.album).toEqual(['My Album'])
    expect(props.genre).toEqual(['Speech'])
    expect(props.comment).toEqual(['A spoken clip'])
    expect(props.date).toEqual(['2026'])
    expect(props.trackNumber?.[0]).toMatch(/^1/) // "1" or "1/3" depending on normalisation
    expect(props.language).toEqual(['eng', 'hun']) // multi-value TLAN
    expect(findValue(props, 'calm')).toBe(true) // custom TXXX
    expect(findValue(props, 'https://example.com/clip')).toBe(true) // custom URL (WXXX or TXXX fallback)
  })

  it('round-trips the 006 · R-TAGS extra editable fields into ID3 frames', async () => {
    // encodedBy→TENC, albumArtist→TPE2, composer→TCOM, bpm→TBPM, notes→TXXX.
    // (rating/POPM is intentionally tags_extra-only; see taglib-tagger.ts.)
    const { bytes } = await tagger.tag('wav', minimalWav(), {
      encodedBy: 'kid3',
      albumArtist: 'The Album Artist',
      composer: 'A Composer',
      bpm: 128,
      notes: 'a free-form note',
    })
    const props = await readback(bytes)
    expect(findValue(props, 'kid3')).toBe(true)
    expect(findValue(props, 'The Album Artist')).toBe(true)
    expect(findValue(props, 'A Composer')).toBe(true)
    expect(findValue(props, '128')).toBe(true)
    expect(findValue(props, 'a free-form note')).toBe(true)
  })

  it('reads real audio properties (codec/sampleRate/bitrate) from a WAV', async () => {
    const props = await tagger.readAudioProperties(minimalWav())
    // The minimal WAV is 8 kHz PCM — codec + sample rate are always present.
    expect(props.sampleRate).toBe(8000)
    expect(typeof props.codec).toBe('string')
    expect(props.codec!.length).toBeGreaterThan(0)
  })

  it('accepts a full timestamp for recordedAt', async () => {
    const { bytes } = await tagger.tag('wav', minimalWav(), {
      recordedAt: '2026-06-17T10:00:00Z',
    })
    const props = await readback(bytes)
    expect(props.date?.[0]).toContain('2026')
  })

  it('leaves AAC/PCM bytes untouched and skips the whole set', async () => {
    for (const format of ['aac', 'pcm'] as Format[]) {
      const input = Buffer.from('not-real-audio-but-untouched')
      const { bytes, skipped } = await tagger.tag(format, input, full)
      expect(skipped).toEqual(['*'])
      expect(Buffer.compare(bytes, input)).toBe(0) // pass-through, never opened
    }
  })
})

/**
 * A field the previous tag set carried and the new one no longer does must lose its
 * frame in the file (pcsontos/issue-tracker#243); any other frame stays.
 */
describe('TagLibAudioTagger removes cleared fields from the file', () => {
  const containers: [Format, Buffer][] = [
    ['mp3', fixture('mp3')],
    ['wav', minimalWav()],
    ['flac', fixture('flac')],
    ['opus', fixture('opus')],
  ]

  it('removes the frame of a cleared single-value field in every taggable format', async () => {
    for (const [format, audio] of containers) {
      const previous: Metadata = { title: 'Kept Title', genre: 'Stale Genre' }
      const written = await tagger.tag(format, audio, previous)
      const cleared = await tagger.tag(format, written.bytes, { title: 'Kept Title' }, previous)
      const props = await readback(cleared.bytes)

      expect(valuesOf(props, 'genre') ?? [], format).toEqual([])
      expect(findValue(props, 'Stale Genre'), format).toBe(false)
      expect(valuesOf(props, 'title'), format).toEqual(['Kept Title']) // the retag still writes
    }
  })

  /** Every field with a fixed key, as [metadata field, key taglib-wasm reports on read-back]. */
  const fixedFields = [
    ['title', 'title'],
    ['artist', 'artist'],
    ['album', 'album'],
    ['genre', 'genre'],
    ['comment', 'comment'],
    ['recordedAt', 'date'],
    ['track', 'trackNumber'],
    ['encodedBy', 'encodedBy'],
    ['albumArtist', 'albumArtist'],
    ['composer', 'composer'],
    ['bpm', 'bpm'],
    ['notes', 'NOTES'],
    ['languages', 'language'],
  ] as const

  const staleSet: Metadata = {
    title: 'stale-title',
    artist: 'stale-artist',
    album: 'stale-album',
    genre: 'stale-genre',
    comment: 'stale-comment',
    recordedAt: '1999',
    track: '7/9',
    encodedBy: 'stale-encoder',
    albumArtist: 'stale-album-artist',
    composer: 'stale-composer',
    bpm: 150,
    notes: 'stale-note',
    languages: ['stale-language'],
  }

  it('removes only the frame of the field that was cleared, for every fixed-key field', async () => {
    for (const [format, audio] of containers) {
      const written = await tagger.tag(format, audio, staleSet)
      for (const [field, key] of fixedFields) {
        const { [field]: _cleared, ...kept } = staleSet
        const cleared = await tagger.tag(format, written.bytes, kept, staleSet)
        const props = await readback(cleared.bytes)

        expect(valuesOf(props, key) ?? [], `${format}.${field}`).toEqual([])
        for (const [other, otherKey] of fixedFields) {
          if (other !== field) {
            expect(valuesOf(props, otherKey) ?? [], `${format}.${other}`).not.toEqual([])
          }
        }
      }
    }
  })

  it('removes custom text and custom URL fields that are gone from the new tag set', async () => {
    for (const [format, audio] of containers) {
      const previous: Metadata = {
        title: 'T',
        customText: [
          { description: 'Series', value: 'series-one' },
          { description: 'Guest', value: 'guest-name' },
        ],
        // Custom URLs are ID3-only: on FLAC/Opus this frame never existed.
        customUrl: [{ description: 'homepage', url: 'https://example.com/old' }],
      }
      const written = await tagger.tag(format, audio, previous)
      // 'Guest' and 'homepage' are deleted; 'Series' is kept.
      const next: Metadata = { title: 'T', customText: [{ description: 'Series', value: 'series-one' }] }
      const cleared = await tagger.tag(format, written.bytes, next, previous)
      const props = await readback(cleared.bytes)

      expect(findValue(props, 'series-one'), format).toBe(true)
      expect(findValue(props, 'guest-name'), format).toBe(false)
      expect(findValue(props, 'https://example.com/old'), format).toBe(false)
      if (format !== 'wav') {
        // A frame EchoRecall never wrote (the encoder name) is left alone.
        const encoder = Object.values(props).some((values) => values.some((v) => v.startsWith('Lav')))
        expect(encoder, format).toBe(true)
      }
    }
  })

  it('keeps a built-in field when a deleted custom field had the same name', async () => {
    for (const [format, audio] of containers) {
      const previous: Metadata = {
        title: 'T',
        genre: 'Rock',
        customText: [{ description: 'Genre', value: 'custom-genre' }],
      }
      const written = await tagger.tag(format, audio, previous)
      const cleared = await tagger.tag(format, written.bytes, { title: 'T', genre: 'Rock' }, previous)

      expect(valuesOf(await readback(cleared.bytes), 'genre'), format).toEqual(['Rock'])
    }
  })

  it('removes a custom field whose value was emptied', async () => {
    for (const [format, audio] of containers) {
      const previous: Metadata = { title: 'T', customText: [{ description: 'Guest', value: 'guest-name' }] }
      const written = await tagger.tag(format, audio, previous)
      const next: Metadata = { title: 'T', customText: [{ description: 'Guest', value: '' }] }
      const cleared = await tagger.tag(format, written.bytes, next, previous)

      expect(findValue(await readback(cleared.bytes), 'guest-name'), format).toBe(false)
    }
  })

  it('keeps built-in tags another tool added that the previous tag set never had', async () => {
    for (const [format, audio] of containers) {
      // Stands in for an outside edit: the Library row only knows the title.
      const outside = await tagger.tag(format, audio, {
        title: 'Old',
        composer: 'outside-composer',
        recordedAt: '1999',
        track: '7',
      })
      const retagged = await tagger.tag(format, outside.bytes, { title: 'New' }, { title: 'Old' })
      const props = await readback(retagged.bytes)

      expect(valuesOf(props, 'title'), format).toEqual(['New'])
      expect(valuesOf(props, 'composer'), format).toEqual(['outside-composer'])
      expect(valuesOf(props, 'date'), format).toEqual(['1999'])
      expect(valuesOf(props, 'trackNumber'), format).toEqual(['7'])
    }
  })

  it('removes the last remaining fields of a recording when they are cleared', async () => {
    // Through the use case, because an empty new tag set on its own skips the tagger.
    for (const [format, audio] of containers) {
      const previous: Metadata = { languages: ['eng'], notes: 'last-note' }
      const written = await tagAudio(tagger, format, audio, previous)
      const cleared = await tagAudio(tagger, format, written.bytes, {}, previous)
      const props = await readback(cleared.bytes)

      expect(valuesOf(props, 'language') ?? [], format).toEqual([])
      expect(findValue(props, 'last-note'), format).toBe(false)
    }
  })
})

/** taglib-wasm stores some names under one key, `ALBUM ARTIST` as ALBUMARTIST (pcsontos/issue-tracker#251). */
describe('TagLibAudioTagger fields that share a key in the file', () => {
  const containers: [Format, Buffer][] = [
    ['mp3', fixture('mp3')],
    ['wav', minimalWav()],
    ['flac', fixture('flac')],
    ['opus', fixture('opus')],
  ]
  const text = (...entries: [string, string][]) => entries.map(([description, value]) => ({ description, value }))

  it.each(containers)('keeps the built-in album artist in %s when the custom Album Artist is deleted', async (format, audio) => {
    const previous: Metadata = { albumArtist: 'X', customText: text(['Album Artist', 'Y']) }
    const written = await tagger.tag(format, audio, previous)
    const { bytes } = await tagger.tag(format, written.bytes, { albumArtist: 'X' }, previous)
    expect(valuesOf(await readback(bytes), 'albumArtist')).toEqual(['X'])
  })

  it.each(containers)('keeps the value in %s when a field is renamed to another name of its key', async (format, audio) => {
    const previous: Metadata = { customText: text(['UPC', '1']) }
    const written = await tagger.tag(format, audio, previous)
    const { bytes } = await tagger.tag(format, written.bytes, { customText: text(['Barcode', '1']) }, previous)
    expect(valuesOf(await readback(bytes), 'barcode')).toEqual(['1'])
  })

  it.each(containers)('writes every value to %s, the built-in one first', async (format, audio) => {
    const metadata: Metadata = {
      albumArtist: 'X',
      customText: text(['Album Artist', 'Y'], ['UPC', '1'], ['EAN', '2'], ['Barcode', '3']),
    }
    const { bytes, skipped } = await tagger.tag(format, audio, metadata)
    const props = await readback(bytes)
    expect(valuesOf(props, 'albumArtist')).toEqual(['X', 'Y'])
    expect(valuesOf(props, 'barcode')).toEqual(['1', '2', '3'])
    expect(skipped).toEqual([])
  })

  it.each(containers)('removes the key from %s once no field uses it', async (format, audio) => {
    const previous: Metadata = { title: 'T', customText: text(['UPC', '1'], ['EAN', '2']) }
    const written = await tagger.tag(format, audio, previous)
    const { bytes } = await tagger.tag(format, written.bytes, { title: 'T' }, previous)
    expect(valuesOf(await readback(bytes), 'barcode') ?? []).toEqual([])
  })
})

/**
 * Custom field names with non-ASCII letters (pcsontos/issue-tracker#244). ID3 stores
 * the name as it is; Vorbis comment names are ASCII only.
 */
describe('TagLibAudioTagger custom fields with accented names', () => {
  const id3: [Format, Buffer][] = [
    ['mp3', fixture('mp3')],
    ['wav', minimalWav()],
  ]
  // É is a Latin-1 letter, Ő is not: the two take different paths when garbled.
  const guest = { description: 'Vendég', value: 'guest-name' }
  const lead = { description: 'Fő szereplő', value: 'lead-name' }
  const accented: Metadata = { title: 'T', customText: [guest, lead] }

  it('reads the field back from MP3 and WAV under the same name', async () => {
    for (const [format, audio] of id3) {
      const { bytes } = await tagger.tag(format, audio, accented)
      const props = await readback(bytes)

      expect(valuesOf(props, 'Vendég'), format).toEqual(['guest-name'])
      expect(valuesOf(props, 'Fő szereplő'), format).toEqual(['lead-name'])
    }
  })

  it('does not duplicate the field in MP3 and WAV on an unrelated edit', async () => {
    for (const [format, audio] of id3) {
      const written = await tagger.tag(format, audio, accented)
      const edited = await tagger.tag(format, written.bytes, { ...accented, title: 'T2' }, accented)

      expect(keysHolding(await readback(edited.bytes), 'guest-name'), format).toEqual(['VENDÉG'])
    }
  })

  it('removes the old frame from MP3 and WAV when the field is deleted or renamed', async () => {
    for (const [format, audio] of id3) {
      const written = await tagger.tag(format, audio, accented)
      const next: Metadata = { title: 'T', customText: [{ description: 'Hős', value: 'lead-name' }] }
      const props = await readback((await tagger.tag(format, written.bytes, next, accented)).bytes)

      expect(findValue(props, 'guest-name'), format).toBe(false)
      expect(keysHolding(props, 'lead-name'), format).toEqual(['HŐS'])
    }
  })

  it('stores the field in FLAC and Opus under its name without accents', async () => {
    for (const format of ['flac', 'opus'] as const) {
      const written = await tagger.tag(format, fixture(format), accented)
      const props = await readback(written.bytes)
      expect(written.skipped, format).toEqual([])
      expect(keysHolding(props, 'guest-name'), format).toEqual(['VENDEG'])
      expect(keysHolding(props, 'lead-name'), format).toEqual(['FO SZEREPLO'])

      const next: Metadata = { title: 'T', customText: [lead] }
      const cleared = await readback((await tagger.tag(format, written.bytes, next, accented)).bytes)
      expect(findValue(cleared, 'guest-name'), format).toBe(false)
      expect(findValue(cleared, 'lead-name'), format).toBe(true)
    }
  })

  it('leaves out of FLAC and Opus, and reports, a name with no ASCII form', async () => {
    const guestInCyrillic: Metadata = { title: 'T', customText: [{ description: 'Гость', value: 'guest-name' }] }
    for (const format of ['flac', 'opus'] as const) {
      const { bytes, skipped } = await tagger.tag(format, fixture(format), guestInCyrillic)
      expect(skipped, format).toEqual(['customText.Гость'])
      expect(findValue(await readback(bytes), 'guest-name'), format).toBe(false)
    }
    for (const [format, audio] of id3) {
      const { bytes, skipped } = await tagger.tag(format, audio, guestInCyrillic)
      expect(skipped, format).toEqual([])
      expect(valuesOf(await readback(bytes), 'Гость'), format).toEqual(['guest-name'])
    }
  })

  it('removes the garbled frames that earlier versions left in MP3 and WAV', async () => {
    // The names v2.1.0 wrote for "Vendég" and "Fő szereplő": garbled once by the first
    // save, and once more by every later one.
    const garbled: Metadata = {
      title: 'T',
      customText: [
        { description: 'VEND\u00c3\u0089G', value: 'stale-once' },
        { description: 'VEND\u00c3\u0083\u00c2\u0089G', value: 'stale-twice' },
        { description: 'F\u00c5\u0090 SZEREPL\u00c5\u0090', value: 'stale-lead' },
        { description: '\u00c3\u0089V', value: 'other-tool' }, // garbled "Év", not a field of this row
      ],
    }
    for (const [format, audio] of id3) {
      const old = await tagger.tag(format, audio, garbled)
      const next: Metadata = { title: 'T', customText: [guest] }
      const props = await readback((await tagger.tag(format, old.bytes, next, accented)).bytes)

      expect(keysHolding(props, 'guest-name'), format).toEqual(['VENDÉG'])
      for (const stale of ['stale-once', 'stale-twice', 'stale-lead']) {
        expect(findValue(props, stale), `${format}.${stale}`).toBe(false)
      }
      expect(findValue(props, 'other-tool'), format).toBe(true)
    }
  })
})

/** The keys, as read back, that carry `value`. */
function keysHolding(props: Record<string, string[]>, value: string): string[] {
  return Object.keys(props).filter((key) => props[key]?.includes(value))
}

/** Values stored under `key`, whatever the case taglib-wasm reports the key in. */
function valuesOf(props: Record<string, string[]>, key: string): string[] | undefined {
  return Object.entries(props).find(([k]) => k.toUpperCase() === key.toUpperCase())?.[1]
}

describe('TagLibAudioTagger reads the built-in Tags back (Re-read)', () => {
  const formats: [Format, () => Buffer][] = [
    ['mp3', () => fixture('mp3')],
    ['wav', minimalWav],
    ['flac', () => fixture('flac')],
    ['opus', () => fixture('opus')],
  ]

  /** What another tool leaves behind: frames written without going through our tagger. */
  async function writtenOutside(audio: Buffer, props: Record<string, string[]>): Promise<Buffer> {
    const file = await taglib.open(new Uint8Array(audio))
    try {
      file.setProperties(props)
      file.save()
      return Buffer.from(file.getFileBuffer())
    } finally {
      file.dispose()
    }
  }

  it.each(formats)('returns every built-in Tag EchoRecall wrote to %s', async (format, audio) => {
    const builtIn: Metadata = {
      title: 'Árvíztűrő', artist: 'A', album: 'Al', genre: 'Speech', comment: 'C', recordedAt: '2026-06-17T10:00:00Z',
      track: '2/5', languages: ['eng', 'hun'], notes: 'N', encodedBy: 'E', albumArtist: 'AA', composer: 'Co', bpm: 128,
    }
    const { bytes } = await tagger.tag(format, audio(), {
      ...builtIn,
      rating: 4,
      customText: [{ description: 'Mood', value: 'calm' }],
      customUrl: [{ description: 'Home', url: 'https://example.com' }],
    })
    expect(await tagger.readTags(format, bytes, {})).toMatchObject(builtIn)
  })

  it.each(formats)('returns the Tags another tool wrote to %s as found, and none for the rest', async (format, audio) => {
    const bytes = await writtenOutside(audio(), {
      TITLE: ['Outside'], LANGUAGE: ['English'], DATE: ['2026-06'], TRACKNUMBER: ['07'], MOOD: ['calm'], CONTACT: ['me'],
    })
    expect(await tagger.readTags(format, bytes, {})).toEqual({
      title: 'Outside', languages: ['English'], recordedAt: '2026-06', track: '07',
    })
  })

  it.each(formats)('returns no Tags for an untagged %s', async (format, audio) => {
    expect(await tagger.readTags(format, audio(), {})).toEqual({})
  })

  it.each([
    ['2026-06-17 10:00:00', '2026-06-17T10:00:00Z'],
    ['2026-06-17T10:00:00.250Z', '2026-06-17T10:00:00.250Z'],
    ['2026-06-17T10:00:00+02:00', '2026-06-17T08:00:00Z'],
    ['2026-06-17', '2026-06-17'],
    ['2026', '2026'],
    ['2026-13-45 10:00:00', '2026-13-45 10:00:00'],
    ['last summer', 'last summer'],
  ])('reads the recording date %s as %s', async (inFile, expected) => {
    const bytes = await writtenOutside(fixture('flac'), { DATE: [inFile] })
    expect(await tagger.readTags('flac', bytes, {})).toEqual({ recordedAt: expected })
  })

  it.each([
    ['120.5', { bpm: 121 }],
    ['fast', {}],
  ])('reads the BPM %s as %o', async (inFile, expected) => {
    const bytes = await writtenOutside(fixture('mp3'), { BPM: [inFile] })
    expect(await tagger.readTags('mp3', bytes, {})).toEqual(expected)
  })

  it('throws for a file that is not audio', async () => {
    await expect(tagger.readTags('mp3', Buffer.from('not audio'), {})).rejects.toThrow()
  })

  // TagLib opens these without an error and finds no (or only some) Tags in them.
  it.each(['mp3', 'opus'] as const)('throws for a %s cut off before its audio', async (format) => {
    const { bytes } = await tagger.tag(format, fixture(format), { title: 'T', artist: 'A' })
    await expect(tagger.readTags(format, bytes.subarray(0, 100), {})).rejects.toThrow()
  })

  // ffmpeg renames COMMENT to DESCRIPTION whenever it rewrites a FLAC or Opus file.
  it.each(['flac', 'opus'] as const)('reads a %s comment stored as DESCRIPTION', async (format) => {
    const renamed = await writtenOutside(fixture(format), { DESCRIPTION: ['From ffmpeg'] })
    expect(await tagger.readTags(format, renamed, {})).toEqual({ comment: 'From ffmpeg' })
    const both = await writtenOutside(fixture(format), { DESCRIPTION: ['Other'], COMMENT: ['Mine'] })
    expect(await tagger.readTags(format, both, {})).toEqual({ comment: 'Mine' })
  })

  describe.each(['flac', 'opus'] as const)('changing a %s comment stored as DESCRIPTION', (format) => {
    const row: Metadata = { title: 'T', comment: 'Old' }
    const edit = async (descriptions: string[], metadata: Metadata, previous = row) => {
      const renamed = await writtenOutside(fixture(format), { TITLE: ['T'], DESCRIPTION: descriptions })
      return (await tagger.tag(format, renamed, metadata, previous)).bytes
    }

    it('does not bring a cleared comment back', async () => {
      const bytes = await edit(['Old'], { title: 'T' })
      expect(await tagger.readTags(format, bytes, { title: 'T' })).toEqual({ title: 'T' })
    })

    it('leaves no old copy behind a changed comment', async () => {
      const changed = { title: 'T', comment: 'New' }
      const bytes = await edit(['Old'], changed)
      expect(await tagger.readTags(format, bytes, changed)).toEqual(changed)
      const cleared = await tagger.tag(format, bytes, { title: 'T' }, changed)
      expect(await tagger.readTags(format, cleared.bytes, { title: 'T' })).toEqual({ title: 'T' })
    })

    it('does not bring it back when another Tag was edited in between', async () => {
      const retitled = { title: 'T2', comment: 'Old' }
      const bytes = await edit(['Old'], retitled)
      const cleared = await tagger.tag(format, bytes, { title: 'T2' }, retitled)
      expect(await tagger.readTags(format, cleared.bytes, { title: 'T2' })).toEqual({ title: 'T2' })
    })

    it('keeps the custom field called Description, also with the same value', async () => {
      const customText = [{ description: 'Description', value: 'Old' }]
      const bytes = await edit(['Old', 'Old'], { title: 'T', customText }, { ...row, customText })
      expect(await tagger.readTags(format, bytes, { title: 'T', customText })).toEqual({ title: 'T', customText })
    })

    it('keeps a description of another tool that differs from the comment', async () => {
      const bytes = await edit(['Old', 'About the episode'], { title: 'T' })
      // With no COMMENT in the file, what is left there is read as the comment.
      expect(await tagger.readTags(format, bytes, { title: 'T' })).toEqual({ title: 'T', comment: 'About the episode' })
    })
  })

  it('does not take a custom field called Description for the comment in MP3 and WAV', async () => {
    for (const [format, audio] of formats.slice(0, 2)) {
      const { bytes } = await tagger.tag(format, audio(), { customText: [{ description: 'Description', value: 'Mine' }] })
      expect(await tagger.readTags(format, bytes, {})).toEqual({
        customText: [{ description: 'DESCRIPTION', value: 'Mine' }],
      })
    }
  })
})
