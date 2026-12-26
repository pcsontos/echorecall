import type { Format, FormatInfo, Metadata } from '../shared/types'
import { formatInfo } from '../tts/provider'

/**
 * The result of embedding metadata into audio bytes: the (possibly unchanged)
 * bytes plus the list of fields/paths that could not be written for the format.
 * `skipped` drives the "skipped with a notice" UX (FR-021) — `['*']` means the
 * whole tag set was skipped (an untaggable container).
 */
export interface TagResult {
  bytes: Buffer
  skipped: string[]
}

/**
 * Port: embeds a {@link Metadata} set into audio bytes for a given format.
 * Implemented by {@link import('./taglib-tagger').TagLibAudioTagger} (taglib-wasm)
 * and faked at this boundary in tests so the core stays network-/binary-free.
 *
 * A retag passes `previous`, the tag set the file was last saved with: fields it
 * carried and `metadata` no longer does are removed from the file. Tags outside
 * both sets (added by another tool) are kept, except a copy of the old comment that ffmpeg
 * left under DESCRIPTION in FLAC and Opus, and an MP3 track or disc number that is only a total
 * (`0/5`). A new generation has no `previous`.
 *
 * Untaggable formats (AAC/PCM) MUST return the input bytes unchanged with
 * `skipped=['*']`; Vorbis formats (FLAC/Opus) drop ID3-only fields (customUrl) and
 * custom text whose name has no ASCII form (see {@link customFieldKey}); MP3 drops a track or
 * disc total that does not fit in the number (see {@link customFields}).
 */
export interface AudioTagger {
  tag(
    format: Format,
    audio: Buffer,
    metadata: Metadata,
    previous?: Metadata,
  ): Promise<TagResult>
}

/**
 * Port: reads the Tags a file carries, for a Re-read. `current` is the tag set the row holds:
 * custom fields are matched to it, and those the format cannot store or give back are returned
 * from it unchanged. Any other field the file does not have is absent from the result, and so
 * is `rating`, which is never in a file. Throws when the file cannot be read as audio.
 */
export type TagReader = (format: Format, audio: Buffer, current: Metadata) => Promise<Metadata>

/**
 * Per tagging-path applicability map: which {@link Metadata} fields can never be
 * embedded for each tag path. `id3` (MP3/WAV) carries the full set; `vorbis`
 * (FLAC/Opus) cannot carry custom URLs (WXXX is ID3-only, spec); `none`
 * (AAC/PCM) carries nothing.
 */
export const UNSUPPORTED_FIELDS: Record<FormatInfo['taggable'], readonly string[]> = {
  id3: [],
  vorbis: ['customUrl'],
  none: ['*'],
}

/**
 * Compute the fields/paths skipped for `format` given the metadata actually
 * present. Untaggable formats always report `['*']`; for Vorbis, `customUrl` is
 * reported only when the user supplied at least one custom URL entry, and a custom
 * text entry whose name Vorbis cannot store as `customText.<name>`. MP3 reports a track or
 * disc total that is not in the file in the same way. This is a
 * pure function so the use-case (not the concrete tagger) is the single source of
 * the skipped set.
 */
export function skippedFields(format: Format, metadata: Metadata): string[] {
  const taggable = formatInfo(format)?.taggable ?? 'none'
  if (taggable === 'none') return ['*']
  const unnamed = customEntries(metadata.customText, 'value')
    .filter(({ name }) => customFieldKey(taggable, name) === null)
    .map(({ name }) => `customText.${name}`)
  const { texts, urls } = customFields(format, metadata)
  const totals = [
    ...texts.filter((e) => e.total === 'left out').map((e) => `customText.${e.name}`),
    ...urls.filter((e) => e.total === 'left out').map((e) => `customUrl.${e.name}`),
  ]
  return [...UNSUPPORTED_FIELDS[taggable].filter((field) => isPresent(field, metadata)), ...unnamed, ...totals]
}

/** The numbers an MP3 keeps together with their total (`2/5`), and the names of a custom field for that total. */
export const NUMBERS_WITH_TOTAL = [
  { number: 'TRACKNUMBER', total: 'TRACKTOTAL', totalNames: ['TRACKTOTAL', 'TOTALTRACKS'] },
  { number: 'DISCNUMBER', total: 'DISCTOTAL', totalNames: ['DISCTOTAL', 'TOTALDISCS'] },
] as const

/** A custom field with a name and a value. */
export interface CustomEntry {
  name: string
  value: string
  /** The number a field for a track or disc total belongs to. Set in MP3 only, like `total`. */
  totalOf?: (typeof NUMBERS_WITH_TOTAL)[number]['number']
  /** Whether that total is written into the number, is in the file anyway, or is not in it. */
  total?: 'joined' | 'repeated' | 'left out'
}

/**
 * The custom fields of `metadata` as they apply to `format`. An MP3 has no field for a track or
 * disc total: it is the second half of the number. There a custom text field for a total is
 * joined to the number when both are whole numbers and the number has no total yet; the first
 * such field wins (pcsontos/issue-tracker#253). `numberless` lists the numbers without a value.
 */
export function customFields(format: Format, metadata: Metadata) {
  const texts: CustomEntry[] = customEntries(metadata.customText, 'value')
  const urls: CustomEntry[] = customEntries(metadata.customUrl, 'url')
  const numberless: string[] = []
  const whole = /^\d+$/
  for (const { number, totalNames } of format === 'mp3' ? NUMBERS_WITH_TOTAL : []) {
    const numbers = [...texts, ...urls].filter((e) => e.name.toUpperCase() === number).map((e) => e.value)
    if (number === 'TRACKNUMBER' && typeof metadata.track === 'string' && metadata.track !== '') numbers.push(metadata.track)
    if (numbers.length === 0) numberless.push(number)
    // taglib-wasm drops every number but the first when it adds a total, so there must be only one.
    const only = numbers.length === 1 ? numbers[0]! : ''
    let inFile = /^\d+\/(\d+)$/.exec(only)?.[1]
    for (const entry of [...texts, ...urls]) {
      if (!(totalNames as readonly string[]).includes(entry.name.toUpperCase())) continue
      entry.totalOf = number
      entry.total = 'left out'
      if (urls.includes(entry) || !whole.test(entry.value)) continue
      if (inFile === undefined && whole.test(only)) {
        inFile = entry.value
        entry.total = 'joined'
      } else if (Number(entry.value) === Number(inFile)) {
        entry.total = 'repeated'
      }
    }
  }
  return { texts, urls, numberless }
}

/** The single-value text Tags and the property key each is stored under. */
export const TEXT_KEYS = {
  title: 'TITLE',
  artist: 'ARTIST',
  album: 'ALBUM',
  genre: 'GENRE',
  comment: 'COMMENT',
  recordedAt: 'DATE',
  track: 'TRACKNUMBER',
  // 006 · R-TAGS — extra editable fields → their native ID3 frames (TagLib maps the
  // canonical property keys to TENC/TPE2/TCOM); `notes` becomes a TXXX entry.
  encodedBy: 'ENCODEDBY',
  albumArtist: 'ALBUMARTIST',
  composer: 'COMPOSER',
  notes: 'NOTES',
} as const satisfies Partial<Record<keyof Metadata, string>>
export const TEXT_FIELDS = Object.keys(TEXT_KEYS) as (keyof typeof TEXT_KEYS)[]

/**
 * The key a custom field called `name` is written with, or `null` when the tagging path has
 * no key for it. taglib-wasm may store it under a standard one instead (`UPC` as BARCODE).
 * Upper-cased, because TagLib stores it that way. ID3 keeps accents; a
 * Vorbis comment name is limited to ASCII 0x20–0x7D without `=`, so there the accents
 * are dropped (`Vendég` → `VENDEG`) and a name that still does not fit has no key.
 */
export function customFieldKey(taggable: FormatInfo['taggable'], name: string): string | null {
  const key = name.toUpperCase()
  if (taggable !== 'vorbis') return key
  const ascii = key.normalize('NFD').replace(/\p{M}/gu, '')
  return /^[\x20-\x7d]+$/.test(ascii) && !ascii.includes('=') ? ascii : null
}

/**
 * The one of `keys` that `key`, as found in the file, is a garbled form of. Up to v2.1.0 every
 * save re-read non-ASCII names as Latin-1, so a frame may be garbled several times over
 * (pcsontos/issue-tracker#244). Undoes one round at a time until a known key appears.
 */
export function ungarble(key: string, keys: string[]): string | undefined {
  if (keys.includes(key)) return undefined // a real field that only looks garbled
  let name = key
  // Each round shortens the name, so this ends; U+FFFD means it was not garbled.
  while (/[\u0080-\u00ff]/.test(name) && !/[^\0-\u00ff]/.test(name)) {
    name = Buffer.from(name, 'latin1').toString('utf8')
    if (keys.includes(name)) return name
  }
  return undefined
}

/**
 * The custom entries that have both a name and a value; names are trimmed.
 * `entries` comes from an untrusted request body, so anything malformed is dropped.
 */
export function customEntries(
  entries: unknown,
  valueKey: 'value' | 'url',
): { name: string; value: string }[] {
  if (!Array.isArray(entries)) return []
  return entries
    .filter((e): e is Record<string, unknown> => e != null && typeof e === 'object')
    .map((e) => ({ name: String(e.description ?? '').trim(), value: String(e[valueKey] ?? '') }))
    .filter(({ name, value }) => name !== '' && value !== '')
}

/** Whether a named metadata field carries a value worth reporting as skipped. */
function isPresent(field: string, metadata: Metadata): boolean {
  if (field === '*') return true
  const value = (metadata as Record<string, unknown>)[field]
  return Array.isArray(value) ? value.length > 0 : value != null && value !== ''
}

/**
 * Every Metadata field a tagger can embed on at least one tagging path. Includes the
 * 006 · R-TAGS extras that map to native frames (encodedBy/albumArtist/composer/bpm
 * → TENC/TPE2/TCOM/TBPM, notes → a TXXX entry) so a recording whose ONLY metadata is
 * one of them still gets written to the audio file. `rating` (POPM) is intentionally
 * absent — it persists only in the SQLite `tags_extra` mirror, never in the file.
 */
const EMBEDDABLE_FIELDS = [
  'title',
  'artist',
  'album',
  'genre',
  'comment',
  'recordedAt',
  'track',
  'languages',
  'customText',
  'customUrl',
  'encodedBy',
  'albumArtist',
  'composer',
  'bpm',
  'notes',
] as const

/**
 * Whether `metadata` has at least one field that would actually be embedded for
 * `format`. False for an untaggable container, an empty set, or a set whose only
 * present fields are unsupported by the format (e.g. just `customUrl` on Vorbis, or
 * custom text whose name has no Vorbis key).
 * Lets {@link import('./tag-audio').tagAudio} skip opening the tagger entirely and
 * return the original bytes — so a no-metadata generation is neither rewritten nor
 * exposed to a spurious tagging failure.
 */
export function hasEmbeddableTags(format: Format, metadata: Metadata): boolean {
  const taggable = formatInfo(format)?.taggable ?? 'none'
  if (taggable === 'none') return false
  const unsupported = UNSUPPORTED_FIELDS[taggable]
  return EMBEDDABLE_FIELDS.some((field) => {
    if (field === 'customText') {
      return customEntries(metadata.customText, 'value').some(({ name }) => customFieldKey(taggable, name) !== null)
    }
    return !unsupported.includes(field) && isPresent(field, metadata)
  })
}
