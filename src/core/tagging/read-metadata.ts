import { PROPERTIES } from 'taglib-wasm'
import type { Format, FormatInfo, Metadata } from '../shared/types'
import { formatInfo } from '../tts/provider'
import type { CustomEntry } from './tagger'
import { NUMBERS_WITH_TOTAL, TEXT_FIELDS, TEXT_KEYS, UNSUPPORTED_FIELDS, customFieldKey, customFields, ungarble } from './tagger'

/** Standard fields and native ID3 frames that taglib-wasm's `PROPERTIES` does not list. */
const OTHER_STANDARD_KEYS = new Set([
  'ENCODER', 'ENCODERSETTINGS', 'ENCODINGTIME', 'TAGGINGDATE', 'CONTACT', 'UNSYNCEDLYRICS', 'PLAYLISTDELAY',
  'RELEASEDATE', 'FILETYPE', 'INITIALKEY', 'LENGTH', 'MUSICIANCREDITS', 'ORIGINALFILENAME', 'ORIGINALLYRICIST',
  'OWNER', 'PRODUCEDNOTICE', 'RADIOSTATION', 'DISCSUBTITLE', 'MOVEMENTNAME', 'MOVEMENTNUMBER', 'PODCASTCATEGORY',
  'PODCASTDESC', 'PODCASTKEYWORDS', 'COPYRIGHTURL', 'FILEWEBPAGE', 'ARTISTWEBPAGE', 'AUDIOSOURCEWEBPAGE',
  'RADIOSTATIONWEBPAGE', 'PAYMENTWEBPAGE', 'PUBLISHERWEBPAGE',
  // The people credits (TIPL); PRODUCER is in `PROPERTIES`.
  'ARRANGER', 'ENGINEER', 'MIXER', 'DJMIXER',
])
const STANDARD_KEYS = new Set<string>(Object.values(PROPERTIES).map(({ key }) => key))

/** The upper-case name of a key as `properties()` returns it: standard ones come in camelCase. */
export function wireKey(key: string): string {
  return (PROPERTIES as Record<string, { key: string } | undefined>)[key]?.key ?? key.toUpperCase()
}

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

/** A field of the row that takes one of the values under a key; `found` is the one it got. */
interface Slot {
  value: string
  /** The key made from its name, before taglib-wasm maps it to a standard one (`UPC`, not BARCODE). */
  written: string | null
  found?: string
}
interface CustomField extends Slot {
  kind: 'customText' | 'customUrl'
  description: string
  /**
   * The key it is read back under. `null` when the file cannot tell what became of it, so the
   * row's value stays, and for a field that is new in the file.
   */
  key: string | null
  /** The number in an MP3 that holds the value of this field, a total. */
  inNumber?: CustomEntry['totalOf']
}

/**
 * The Tags of a file as {@link Metadata}, given the properties taglib-wasm read from it and
 * the Tags `current` the row holds. taglib-wasm returns its standard keys in camelCase and
 * others upper-cased, so names cannot come from the file alone: a custom field is matched to
 * the row by the key it is read back under, and keeps the row's spelling. `readBackKey` gives
 * that key for a stored one, or `null` when its value does not come back. Values are kept as
 * found, except that a full recording timestamp is normalised and BPM is rounded.
 *
 * Fields that share a key are paired with its values by value first, then in order
 * (pcsontos/issue-tracker#202); see {@link claim} and {@link fill}. A total that is part of the
 * number in an MP3 is taken from there, see {@link takeTotals}.
 */
export function toMetadata(
  props: Record<string, string[] | undefined>,
  format: Format,
  current: Metadata,
  readBackKey: (written: string) => string | null,
): Metadata {
  const taggable = formatInfo(format)?.taggable ?? 'none'
  const row = customFields(format, current)
  const rowFields = matchableFields(row, taggable, readBackKey)
  const { texts, urls, garbled } = groupByKey(props, taggable, rowFields)
  const fields = takeTotals(texts, row, rowFields)
  for (const field of fields) {
    // Only a garbled copy is left: the file does not say what became of the field.
    if (field.key !== null && garbled.has(field.key) && !texts.has(field.key) && !urls.has(field.key)) field.key = null
  }

  const metadata: Metadata = {}
  const added: CustomField[] = []
  const add = (kind: CustomField['kind'], description: string, values: string[]) => {
    for (const value of values) added.push({ kind, description, written: null, key: null, value })
  }

  /** Share out the values under `key` between the custom fields there; what is left is new. */
  const readCustom = (key: string) => {
    const custom = fields.filter((f) => f.key === key)
    const { newTexts, newUrls } = pair(custom, custom, key, texts.get(key) ?? [], urls.get(key) ?? [])
    const [first] = custom
    const isUrl = first ? first.kind === 'customUrl' : taggable === 'id3' && key === 'URL'
    if (first || !isStandard(key, taggable)) add(isUrl ? 'customUrl' : 'customText', first?.description ?? key, newTexts)
    add('customUrl', custom.find((f) => f.kind === 'customUrl')?.description ?? key, newUrls)
  }

  /** The same for the key of a built-in Tag; returns the value that falls to that Tag. */
  const readBuiltIn = (key: string, value: string | undefined): string | undefined => {
    const custom = fields.filter((f) => f.key === key)
    const values = texts.get(key) ?? []
    const urlValues = urls.get(key) ?? []
    texts.delete(key)
    urls.delete(key)
    if (custom.length === 0) {
      add('customUrl', key, urlValues)
      return values[0]
    }
    const tag: Slot | undefined = value === undefined ? undefined : { value, written: key }
    const { newTexts, newUrls } = pair(tag ? [tag, ...custom] : custom, custom, key, values, urlValues)
    // A Tag the row has no value for comes first among what is new.
    const found = tag ? tag.found : newTexts[0]
    add('customText', key, newTexts.filter((v) => v !== found))
    add('customUrl', custom.find((f) => f.kind === 'customUrl')?.description ?? key, newUrls)
    return found
  }

  for (const field of TEXT_FIELDS) {
    // ffmpeg renames COMMENT to DESCRIPTION when it rewrites a FLAC or Opus file. In MP3 and
    // WAV that name is a custom field.
    const renamed = field === 'comment' && taggable === 'vorbis' && !texts.has('COMMENT') && texts.has('DESCRIPTION')
    const value = readBuiltIn(renamed ? 'DESCRIPTION' : TEXT_KEYS[field], current[field])
    if (value) metadata[field] = field === 'recordedAt' ? normaliseTimestamp(value) : value
  }
  const bpm = Math.round(Number(readBuiltIn('BPM', current.bpm?.toString()) ?? NaN))
  if (Number.isFinite(bpm)) metadata.bpm = bpm
  const languages = readLanguages(texts.get('LANGUAGE') ?? [], current.languages ?? [], fields)
  if (languages.length) metadata.languages = languages
  texts.delete('LANGUAGE')
  for (const key of new Set([...texts.keys(), ...urls.keys()])) readCustom(key)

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
function matchableFields(
  { texts, urls }: ReturnType<typeof customFields>,
  taggable: FormatInfo['taggable'],
  readBackKey: (written: string) => string | null,
): CustomField[] {
  const field = (kind: CustomField['kind'], { name, value, totalOf, total }: CustomEntry): CustomField => {
    if (totalOf) {
      const inNumber = total === 'left out' ? undefined : totalOf
      return { kind, description: name, value, written: null, key: null, inNumber }
    }
    const written = UNSUPPORTED_FIELDS[taggable].includes(kind) ? null : customFieldKey(taggable, name)
    return { kind, description: name, value, written, key: written === null ? null : readBackKey(written) }
  }
  return [...texts.map((entry) => field('customText', entry)), ...urls.map((entry) => field('customUrl', entry))]
}

/** Whether a track or disc number is only a total (`0/5`), as EchoRecall wrote it up to v2.2.0. */
export function isTotalOnly(value: string): boolean {
  return /^0+\//.test(value)
}

/**
 * Give the `fields` whose value is part of a number in an MP3 the total found there, and return
 * those that are still in the file. A total the tagger joined to its number (`2/5`) is cut from
 * the number in `texts`, and so is a number that is only a total when the row has none.
 */
function takeTotals(
  texts: Map<string, string[]>,
  row: ReturnType<typeof customFields>,
  fields: CustomField[],
): CustomField[] {
  const gone = new Set<CustomField>()
  for (const { number, total } of NUMBERS_WITH_TOTAL) {
    let values = texts.get(number) ?? []
    if (row.numberless.includes(number)) values = values.filter((v) => !isTotalOnly(v))
    const [first = '', ...others] = values
    const slash = first.indexOf('/')
    // Another tool may keep the total in a frame of its own.
    const found = (slash < 0 ? '' : first.slice(slash + 1)) || texts.get(total)?.[0]
    for (const field of fields.filter((f) => f.inNumber === number)) {
      if (found === undefined) gone.add(field)
      else if (Number(found) !== Number(field.value)) field.value = found
    }
    if (slash >= 0 && row.texts.some((e) => e.totalOf === number && e.total === 'joined')) {
      values = [first.slice(0, slash), ...others].filter((v) => v !== '')
    }
    if (values.length > 0) texts.set(number, values)
    else texts.delete(number)
  }
  return fields.filter((f) => !gone.has(f))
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
    const name = wireKey(raw)
    const isUrl = taggable === 'id3' && /^URL:./.test(name)
    const group = isUrl ? urls : texts
    const key = isUrl ? name.slice('URL:'.length) : name
    group.set(key, [...(group.get(key) ?? []), ...values])
  }
  return { texts, urls, garbled }
}

/**
 * Give the values under `key` to `slots`, those of URL frames only to the custom URLs in
 * `custom`. Returns what no slot is left for, unless it repeats a value already placed: TagLib
 * writes an ID3 comment twice, and a URL can be in the file both as text and as a URL frame.
 */
function pair(slots: Slot[], custom: CustomField[], key: string, values: string[], urlValues: string[]) {
  const same = key === 'DATE' ? (a: string, b: string) => normaliseTimestamp(a) === normaliseTimestamp(b) : undefined
  const urlSlots = custom.filter((f) => f.kind === 'customUrl')
  const urlRest = claim(urlSlots, urlValues)
  const written = keepUnwritten(slots, values, urlRest.length)
  const rest = claim(written, values, same)
  const newUrls = fill(urlSlots, urlRest)
  const newTexts = fill(written, rest)
  const isNew = (v: string) => !slots.some((s) => s.found === v)
  return { newTexts: newTexts.filter(isNew), newUrls: newUrls.filter(isNew) }
}

/**
 * taglib-wasm stores some names under one standard key (`UPC` and `EAN` as BARCODE), and up to
 * v2.1.1 only the one written last got into the file (pcsontos/issue-tracker#251). When there are
 * too few values for the slots, those of the other names keep their value; returns the rest.
 * `urlCount` is the number of URL frames still to be given to a slot. A value another tool removed
 * looks the same, so it stays in the row too: an exception to "the file wins" (ADR 0003).
 */
function keepUnwritten(slots: Slot[], values: string[], urlCount: number): Slot[] {
  if (values.length === 0) return slots // the key was cleared, and with it all of them
  if (values.length + urlCount >= slots.filter((s) => s.found === undefined).length) return slots
  // Which one the file holds is known by its value; a changed one goes to the first.
  const names = [...new Set(slots.map((s) => s.written))]
  const inFile = names.find((n) => slots.some((s) => s.written === n && values.includes(s.value))) ?? names[0]
  for (const s of slots) if (s.written !== inFile) s.found ??= s.value
  return slots.filter((s) => s.written === inFile)
}

/** Give every slot whose value is still among `values` that value; returns the rest. */
function claim(slots: Slot[], values: string[], same = (a: string, b: string) => a === b): string[] {
  const rest = [...values]
  for (const slot of slots) {
    if (slot.found !== undefined) continue
    const i = rest.findIndex((v) => same(v, slot.value))
    if (i < 0) continue
    slot.found = slot.value
    rest.splice(i, 1)
  }
  return rest
}

/** Give the slots still without a value the remaining `values`, in order; returns the rest. */
function fill(slots: Slot[], values: string[]): string[] {
  const rest = [...values]
  for (const slot of slots) if (slot.found === undefined) slot.found = rest.shift()
  return rest
}

/**
 * The languages among the values under LANGUAGE. The Tag takes any number of values, so a
 * custom field of that name gets one only by its own value, or when the row has no languages.
 */
function readLanguages(values: string[], current: string[], fields: CustomField[]): string[] {
  const custom = fields.filter((f) => f.key === 'LANGUAGE')
  const rest = claim(custom, claim(current.map((value) => ({ value, written: 'LANGUAGE' })), values))
  if (current.length === 0) fill(custom, rest)
  const languages = [...values]
  for (const { found } of custom) {
    // The tagger writes custom fields after the languages, so theirs is the last such value.
    if (found !== undefined) languages.splice(languages.lastIndexOf(found), 1)
  }
  return languages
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
