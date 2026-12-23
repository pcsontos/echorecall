import { PROPERTIES } from 'taglib-wasm'
import type { FormatInfo, Metadata } from '../shared/types'
import { customEntries, customFieldKey } from './tagger'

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
 * Names taglib-wasm reads back under the key of a standard property (its internal
 * `READ_ALIASES`, not exported).
 * ponytail: a file holding both spellings shows only the standard one, so a row with both
 * `Organization` and `Label` in FLAC loses the first; needs an upstream fix.
 */
const READ_ALIASES: Record<string, string> = {
  'ALBUM ARTIST': 'ALBUMARTIST',
  ALBUM_ARTIST: 'ALBUMARTIST',
  ORGANIZATION: 'LABEL',
  UPC: 'BARCODE',
  EAN: 'BARCODE',
  GTIN: 'BARCODE',
  TOTALTRACKS: 'TRACKTOTAL',
  TOTALDISCS: 'DISCTOTAL',
  MUSICBRAINZ_ALBUMTYPE: 'RELEASETYPE',
  MUSICBRAINZ_ALBUMSTATUS: 'RELEASESTATUS',
  CONTENTADVISORY: 'ITUNESADVISORY',
  EXPLICIT: 'ITUNESADVISORY',
  'ACOUSTID ID': 'ACOUSTID_ID',
}

/** Keys that do not come back as a field of their own: ID3 merges the totals into `n/total`. */
const NOT_READ_BACK: Record<FormatInfo['taggable'], readonly string[]> = {
  id3: ['LYRICS', 'PODCAST', 'TRACKTOTAL', 'DISCTOTAL'],
  vorbis: ['LYRICS'],
  none: [],
}

/** Standard fields and native ID3 frames that taglib-wasm's `PROPERTIES` does not list. */
const OTHER_STANDARD_KEYS = new Set([
  'ENCODER', 'ENCODERSETTINGS', 'ENCODINGTIME', 'TAGGINGDATE', 'CONTACT', 'UNSYNCEDLYRICS', 'PLAYLISTDELAY',
  'RELEASEDATE', 'FILETYPE', 'INITIALKEY', 'LENGTH', 'MUSICIANCREDITS', 'ORIGINALFILENAME', 'ORIGINALLYRICIST',
  'OWNER', 'PRODUCEDNOTICE', 'RADIOSTATION', 'DISCSUBTITLE', 'MOVEMENTNAME', 'MOVEMENTNUMBER', 'PODCASTCATEGORY',
  'PODCASTDESC', 'PODCASTKEYWORDS', 'COPYRIGHTURL', 'FILEWEBPAGE', 'ARTISTWEBPAGE', 'AUDIOSOURCEWEBPAGE',
  'RADIOSTATIONWEBPAGE', 'PAYMENTWEBPAGE', 'PUBLISHERWEBPAGE',
])
const STANDARD_KEYS = new Set<string>(Object.values(PROPERTIES).map(({ key }) => key))

/** Whether a key no field of the row uses is a standard one, so not a custom field. */
function isStandard(key: string, taggable: FormatInfo['taggable']): boolean {
  return (
    STANDARD_KEYS.has(key) ||
    OTHER_STANDARD_KEYS.has(key) ||
    /^(COMMENT|LYRICS|PERFORMER):/.test(key) ||
    // Standard in Vorbis, and where ffmpeg moves the comment to.
    (taggable === 'vorbis' && key === 'DESCRIPTION')
  )
}

/** One field of the row that competes for the values under a key. `found` is its value in the file. */
interface Name {
  value: string
  found?: string
}
interface CustomField extends Name {
  kind: 'customText' | 'customUrl'
  description: string
  /** The key it is read back under; `null` when the file cannot tell, and the row keeps it. */
  key: string | null
}

/**
 * The Tags of a file as {@link Metadata}, given the properties taglib-wasm read from it and
 * the Tags `current` the row holds. taglib-wasm returns its standard keys in camelCase and
 * others upper-cased, so names cannot come from the file alone: a custom field is matched to
 * the row by the key the tagger stores it under, and keeps the row's spelling. Values are
 * kept as found, except a full recording timestamp.
 *
 * Fields that share a key are paired with its values by value first, then in order
 * (pcsontos/issue-tracker#202); see {@link claim} and {@link fill}.
 */
export function toMetadata(
  props: Record<string, string[] | undefined>,
  taggable: FormatInfo['taggable'],
  current: Metadata,
): Metadata {
  const fields = customFields(current, taggable)
  const { texts, urls, garbled } = groupByKey(props, taggable, fields)
  for (const field of fields) {
    // Only a garbled copy is left: the file does not say what became of the field.
    if (field.key !== null && garbled.has(field.key) && !texts.has(field.key) && !urls.has(field.key)) field.key = null
  }

  const metadata: Metadata = {}
  const added: CustomField[] = []
  const add = (kind: CustomField['kind'], description: string, value: string) =>
    added.push({ kind, description, key: null, value })

  /** Share out the values under `key`; returns the one that falls to the built-in Tag there. */
  const readKey = (key: string, builtIn?: { value: string | undefined }): string | undefined => {
    const values = texts.get(key) ?? []
    const urlValues = urls.get(key) ?? []
    texts.delete(key)
    urls.delete(key)
    const custom = fields.filter((f) => f.key === key)
    if (builtIn && custom.length === 0) {
      for (const v of urlValues) add('customUrl', key, v)
      return values[0]
    }

    const same = key === 'DATE' ? (a: string, b: string) => normaliseTimestamp(a) === normaliseTimestamp(b) : undefined
    const own: Name[] = builtIn?.value === undefined ? [] : [{ value: builtIn.value }]
    const names: Name[] = [...own, ...custom]
    const urlNames = custom.filter((f) => f.kind === 'customUrl')
    const urlRest = claim(urlNames, urlValues)
    const rest = claim(names, values, same)
    const newUrls = fill(urlNames, urlRest)
    let newTexts = fill(names, rest)

    // The built-in Tag is the first name of its group, even when the row has no value for it.
    const forBuiltIn = own[0] ? own[0].found : builtIn && newTexts[0]
    if (builtIn && !own[0]) newTexts = newTexts.slice(1)

    // What no name is left for is new, unless it repeats a value already placed: TagLib writes
    // an ID3 comment twice, and a URL can be in the file both as text and as a URL frame.
    const isNew = (v: string) => v !== forBuiltIn && !custom.some((f) => f.found === v)
    const first = builtIn ? undefined : custom[0]
    const isUrl = first ? first.kind === 'customUrl' : taggable === 'id3' && key === 'URL'
    if (first || builtIn || !isStandard(key, taggable)) {
      for (const v of newTexts.filter(isNew)) add(isUrl ? 'customUrl' : 'customText', first?.description ?? key, v)
    }
    for (const v of newUrls.filter(isNew)) add('customUrl', urlNames[0]?.description ?? key, v)
    return forBuiltIn
  }

  for (const field of TEXT_FIELDS) {
    // ffmpeg renames COMMENT to DESCRIPTION when it rewrites a FLAC or Opus file. In MP3 and
    // WAV that name is a custom field.
    const renamed = field === 'comment' && taggable === 'vorbis' && !texts.has('COMMENT') && texts.has('DESCRIPTION')
    const key = renamed ? 'DESCRIPTION' : TEXT_KEYS[field]
    const value = readKey(key, { value: current[field] })
    if (value) metadata[field] = field === 'recordedAt' ? normaliseTimestamp(value) : value
  }
  const bpm = Math.round(Number(readKey('BPM', { value: current.bpm?.toString() }) ?? NaN))
  if (Number.isFinite(bpm)) metadata.bpm = bpm
  const languages = readLanguages(texts.get('LANGUAGE') ?? [], current.languages ?? [], fields)
  if (languages.length) metadata.languages = languages
  texts.delete('LANGUAGE')
  for (const key of new Set([...texts.keys(), ...urls.keys()])) readKey(key)

  const result = [
    ...fields.filter((f) => f.key === null || f.found !== undefined).map((f) => ({ ...f, value: f.found ?? f.value })),
    ...added,
  ]
  const customText = result.filter((f) => f.kind === 'customText')
  const customUrl = result.filter((f) => f.kind === 'customUrl')
  if (customText.length) metadata.customText = customText.map(({ description, value }) => ({ description, value }))
  if (customUrl.length) metadata.customUrl = customUrl.map(({ description, value }) => ({ description, url: value }))
  return metadata
}

/** The row's custom fields, in the order the tagger writes them. */
function customFields(current: Metadata, taggable: FormatInfo['taggable']): CustomField[] {
  const readKey = (name: string): string | null => {
    const written = customFieldKey(taggable, name)
    if (written === null) return null
    const key = READ_ALIASES[written] ?? written
    return NOT_READ_BACK[taggable].includes(key) ? null : key
  }
  return [
    ...customEntries(current.customText, 'value').map(({ name, value }) => ({
      kind: 'customText' as const, description: name, value, key: readKey(name),
    })),
    ...customEntries(current.customUrl, 'url').map(({ name, value }) => ({
      // Custom URLs are never written to a Vorbis file.
      kind: 'customUrl' as const, description: name, value, key: taggable === 'vorbis' ? null : readKey(name),
    })),
  ]
}

/**
 * The file's values by upper-case key, those of URL frames (`URL:<name>`, ID3 only) apart.
 * Keys that are garbled forms of one of the row's names are left out and listed in `garbled`.
 */
function groupByKey(
  props: Record<string, string[] | undefined>,
  taggable: FormatInfo['taggable'],
  fields: CustomField[],
) {
  const texts = new Map<string, string[]>()
  const urls = new Map<string, string[]>()
  const garbled = new Set<string>()
  const known = fields.flatMap((f) => f.key ?? [])
  for (const [raw, all] of Object.entries(props)) {
    const values = (all ?? []).filter((v) => v !== '')
    const original = ungarble(raw, known)
    if (original !== undefined) garbled.add(original)
    if (original !== undefined || values.length === 0) continue
    const wireKey = (PROPERTIES as Record<string, { key: string } | undefined>)[raw]?.key ?? raw.toUpperCase()
    const isUrl = taggable === 'id3' && /^URL:./.test(wireKey)
    const group = isUrl ? urls : texts
    const key = isUrl ? wireKey.slice('URL:'.length) : wireKey
    group.set(key, [...(group.get(key) ?? []), ...values])
  }
  return { texts, urls, garbled }
}

/** Give every name whose value is still among `values` that value; returns the rest. */
function claim(names: Name[], values: string[], same = (a: string, b: string) => a === b): string[] {
  const rest = [...values]
  for (const name of names) {
    if (name.found !== undefined) continue
    const i = rest.findIndex((v) => same(v, name.value))
    if (i < 0) continue
    name.found = name.value
    rest.splice(i, 1)
  }
  return rest
}

/** Give the names still without a value the remaining `values`, in order; returns the rest. */
function fill(names: Name[], values: string[]): string[] {
  const rest = [...values]
  for (const name of names) if (name.found === undefined) name.found = rest.shift()
  return rest
}

/**
 * The languages among the values under LANGUAGE. The Tag takes any number of values, so a
 * custom field of that name gets one only by its own value, or when the row has no languages.
 */
function readLanguages(values: string[], current: string[], fields: CustomField[]): string[] {
  const custom = fields.filter((f) => f.key === 'LANGUAGE')
  const rest = claim(custom, claim(current.map((value) => ({ value })), values))
  if (current.length === 0) fill(custom, rest)
  const languages = [...values]
  for (const { found } of custom) {
    // The tagger writes custom fields after the languages, so theirs is the last such value.
    if (found !== undefined) languages.splice(languages.lastIndexOf(found), 1)
  }
  return languages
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
 * Bring a full timestamp to EchoRecall's form, `YYYY-MM-DDThh:mm:ssZ`: ID3 returns it with a
 * space, and other tools may leave out the zone (ID3v2.4 defines it as UTC) or write an
 * offset. A year, a date or anything that is not a valid timestamp is returned as found.
 */
function normaliseTimestamp(value: string): string {
  const match = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:\d\d)?$/.exec(value)
  if (!match) return value
  const iso = `${match[1]}T${match[2]}${match[3] ?? 'Z'}`
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return value
  return iso.endsWith('Z') ? iso : date.toISOString().replace('.000Z', 'Z')
}
