import { TagLib } from 'taglib-wasm'
import type { AudioFile } from 'taglib-wasm'
import type { AudioProperties, Format, Metadata } from '../shared/types'
import { formatInfo } from '../tts/provider'
import { TaggingFailedError } from '../shared/errors'
import type { AudioTagger, TagResult } from './tagger'
import {
  NUMBERS_WITH_TOTAL, TEXT_FIELDS, TEXT_KEYS, UNSUPPORTED_FIELDS, customFieldKey, customFields, skippedFields, ungarble,
} from './tagger'
import { isTotalOnly, toMetadata, wireKey } from './read-metadata'
import { readAudioProperties } from '../library/audio-properties'

/**
 * A minimal file per tagging path for {@link readBackProbe}: a WAV with one silent sample and a
 * FLAC header. One is not enough, because TagLib renames some keys in ID3 only (`MUSICIP PUID`).
 */
const EMPTY_FILE = {
  id3: Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==', 'base64'),
  vorbis: Buffer.from('ZkxhQ4AAACIQABAAAAAAAAAAAfQA8AAAAAEAAAAAAAAAAAAAAAAAAAAA', 'base64'),
}

/**
 * {@link AudioTagger} backed by **taglib-wasm** (TagLib compiled to WebAssembly —
 * pure WASM, zero native deps, no system binary; research §1). The WASM module is
 * loaded once via {@link TagLibAudioTagger.create} and reused for every call.
 *
 * Embedding is fully in-memory: `open(bytes)` → map {@link Metadata} to a
 * PropertyMap → `save()` → `getFileBuffer()` → `dispose()`. TagLib writes
 * ID3v2.4.0 for MP3/WAV (incl. multi-value `TLAN` and custom `TXXX`) and Vorbis
 * comments for FLAC/Opus automatically. AAC/PCM are untaggable and pass through.
 *
 * Custom text/URL entries are written through the PropertyMap keyed by their
 * description (research §1's accepted "TXXX fallback"). TagLib owns the
 * key→frame mapping, so a description that collides with one of its reserved
 * property keys may be normalised or dropped at the file-tag level; the library
 * row keeps the full, re-editable value (FR-030/033), also through a Re-read when the
 * file cannot give it back.
 */
export class TagLibAudioTagger implements AudioTagger {
  private constructor(private readonly taglib: TagLib) {}

  /**
   * Load and initialise the WASM module once, returning a ready tagger. The Emscripten
   * build is forced because the WASI one, the default in Node, reads property keys as
   * Latin-1 and garbles every non-ASCII name on each save (still so in 2.7.2).
   */
  static async create(): Promise<TagLibAudioTagger> {
    return new TagLibAudioTagger(await TagLib.initialize({ forceWasmType: 'emscripten' }))
  }

  /**
   * Write `metadata` into `audio`. Fields that `previous` (the tag set the file was
   * last saved with) carried and `metadata` no longer does are removed; every other
   * frame, such as a tag another tool added, is left alone. The exceptions are a copy of
   * the old comment under DESCRIPTION, see {@link withoutRenamedComment}, and in an MP3 a number
   * that is only a total.
   */
  async tag(
    format: Format,
    audio: Buffer,
    metadata: Metadata,
    previous?: Metadata,
  ): Promise<TagResult> {
    const skipped = skippedFields(format, metadata)
    // Untaggable containers are never opened — return the bytes verbatim so the
    // generation still completes (US2 scenario 4).
    const taggable = formatInfo(format)?.taggable ?? 'none'
    if (taggable === 'none') {
      return { bytes: audio, skipped }
    }

    let file: AudioFile | undefined
    let scratch: AudioFile | undefined
    try {
      scratch = await this.taglib.open(new Uint8Array(EMPTY_FILE[taggable]))
      const probe = readBackProbe(scratch)
      const storedKey = (key: string) => probe(key) ?? key
      file = await this.taglib.open(new Uint8Array(audio))
      const existing = file.properties()
      const inFile = Object.keys(existing)
      const props = buildPropertyMap(format, metadata, storedKey, inFile)
      // taglib-wasm leaves a frame whose key is missing from the map untouched, so a
      // cleared field needs an explicit empty list (`GENRE: []`).
      const cleared = [
        ...Object.keys(buildPropertyMap(format, previous ?? {}, storedKey, inFile)),
        ...Object.keys(buildPropertyMap(format, previous ?? {}, storedKey)),
      ].filter((key) => !(key in props))
      for (const key of cleared) props[key] = []
      for (const key of staleKeys(inFile, Object.keys(props))) props[key] = []
      // Up to v2.2.0 a total without a number was written to an MP3 as `0/5`.
      for (const { number } of format === 'mp3' ? NUMBERS_WITH_TOTAL : []) {
        const values = Object.entries(existing).find(([key]) => wireKey(key) === number)?.[1]
        if (!(number in props) && values?.some(isTotalOnly)) props[number] = []
      }
      // A custom field called Description, kept or just cleared, already decides that key.
      if (taggable === 'vorbis' && !('DESCRIPTION' in props) && previous?.comment && metadata.comment !== previous.comment) {
        const rest = withoutRenamedComment(existing, previous.comment)
        if (rest) props.DESCRIPTION = rest
      }
      file.setProperties(props)
      if (!file.save()) throw new TaggingFailedError()
      // Copy out of the WASM heap before dispose() frees it.
      return { bytes: Buffer.from(file.getFileBuffer()), skipped }
    } catch (err) {
      if (err instanceof TaggingFailedError) throw err
      throw new TaggingFailedError(err instanceof Error ? err.message : undefined)
    } finally {
      scratch?.dispose()
      file?.dispose()
    }
  }

  /** Read the Tags out of `audio` ({@link import('./tagger').TagReader}). */
  async readTags(format: Format, audio: Buffer, current: Metadata): Promise<Metadata> {
    const file = await this.taglib.open(new Uint8Array(audio))
    try {
      // TagLib also opens a file cut off before its audio, and finds few or no Tags in it.
      if (!file.audioProperties()?.durationMs) throw new Error('The file holds no audio.')
      const props = file.properties()
      return toMetadata(props, format, current, readBackProbe(file))
    } finally {
      file.dispose()
    }
  }

  /**
   * 006 · R-AUDIOPROPS — read-only codec/bitrate/sampleRate/duration computed from
   * the file via TagLib's `audioProperties()`. Reuses this tagger's single WASM
   * instance; an unreadable file yields an empty object (never throws).
   */
  async readAudioProperties(audio: Buffer): Promise<AudioProperties> {
    return readAudioProperties(this.taglib, audio)
  }
}

/**
 * Map our {@link Metadata} to a TagLib PropertyMap. Standard fields use TagLib's
 * canonical uppercase keys (it normalises them per format on save); `languages`
 * is multi-value (`TLAN`); custom text entries become `TXXX` frames (ID3) or
 * comments (Vorbis) keyed by {@link customFieldKey}. `storedKey` gives the key taglib-wasm
 * stores such a name under (`UPC` → `BARCODE`): fields that share one are all written there,
 * the built-in one first, because some tools show only the first value. Custom URLs are
 * emitted only for ID3 formats (Vorbis omits them — already reflected in `skipped`), as text unless `inFile`,
 * the keys already in the file, holds a URL frame of that name. In MP3 taglib-wasm joins a total to its
 * number, so one that must not be is left out (see {@link customFields}). Empty values get no key; that alone does not
 * remove a frame already in the file, see {@link TagLibAudioTagger.tag} (FR-023).
 */
function buildPropertyMap(
  format: Format,
  metadata: Metadata,
  storedKey: (key: string) => string,
  inFile: string[] = [],
): Record<string, string[]> {
  const props: Record<string, string[]> = {}
  // `metadata` originates from an untrusted request body; only embed well-typed
  // values (and guard the array fields below) so a malformed payload can't crash
  // generation with a TypeError.
  const set = (key: string, value?: unknown) => {
    if (typeof value === 'string' && value !== '') props[key] = [value]
  }

  for (const field of TEXT_FIELDS) set(TEXT_KEYS[field], metadata[field])
  // `rating` (POPM) is not represented in TagLib's PropertyMap, so it persists only in the
  // SQLite `tags_extra` mirror (the UI source of truth) — no fidelity loss.
  if (typeof metadata.bpm === 'number' && Number.isFinite(metadata.bpm)) {
    props.BPM = [String(Math.round(metadata.bpm))]
  }

  if (Array.isArray(metadata.languages)) {
    const languages = (metadata.languages as unknown[]).filter(
      (l): l is string => typeof l === 'string' && l !== '',
    )
    if (languages.length > 0) props.LANGUAGE = languages
  }

  const taggable = formatInfo(format)?.taggable ?? 'none'
  const add = (key: string, value: string) => (props[key] ??= []).push(value)
  const { texts, urls } = customFields(format, metadata)
  const isWritten = ({ total }: { total?: string }) => total === undefined || total === 'joined'
  for (const { number, total } of NUMBERS_WITH_TOTAL) {
    // Without the empty list, a total another tool keeps in a frame of its own would be joined.
    const totals = [...texts, ...urls].filter((e) => e.totalOf === number)
    if (totals.length > 0 && !totals.some(isWritten)) props[total] = []
  }
  for (const { name, value } of texts.filter(isWritten)) {
    const key = customFieldKey(taggable, name)
    if (key !== null) add(storedKey(key), value) // otherwise reported by `skippedFields`
  }
  // Custom URLs are ID3-only; Vorbis omits them (and reports them as skipped).
  if (!UNSUPPORTED_FIELDS[taggable].includes('customUrl')) {
    const frames = new Set(inFile.map((key) => key.toUpperCase()))
    for (const { name, value } of urls.filter(isWritten)) {
      const key = customFieldKey(taggable, name)
      if (key !== null) add(frames.has(`URL:${key}`) ? `URL:${key}` : storedKey(key), value)
    }
  }

  return props
}

/**
 * Finds the key taglib-wasm returns a stored key under (`ORGANIZATION` → `LABEL`), or `null`
 * when its value does not come back (`LYRICS`). It does not export its alias table, so this
 * writes a marker into the open `file`, which must never be saved after it.
 */
function readBackProbe(file: AudioFile): (written: string) => string | null {
  let count = 0
  return (written) => {
    const marker = `echorecall-probe-${count++}`
    file.setProperties({ [written]: [marker] })
    const found = Object.entries(file.properties()).find(([, values]) => values?.includes(marker))
    return found ? wireKey(found[0]) : null
  }
}

/**
 * The DESCRIPTION values to keep in a FLAC or Opus file when its comment, until now
 * `oldComment`, is changed or cleared; `undefined` when none of them is a copy of it. ffmpeg
 * renames COMMENT to DESCRIPTION, and a Re-read would bring the old copy back
 * (pcsontos/issue-tracker#252). Any other value may be another tool's own description, so it stays.
 */
function withoutRenamedComment(
  existing: Record<string, string[] | undefined>,
  oldComment: string,
): string[] | undefined {
  const values = Object.entries(existing).find(([key]) => wireKey(key) === 'DESCRIPTION')?.[1]
  return values?.includes(oldComment) ? values.filter((v) => v !== oldComment) : undefined
}

/**
 * The keys in the file that are other forms of one of `keys` and would stay beside it: garbled
 * ones (see {@link ungarble}), and `VENDéG` for `VENDÉG`, because TagLib upper-cases only the
 * ASCII letters of a name another tool wrote.
 */
function staleKeys(inFile: string[], keys: string[]): string[] {
  return inFile.filter(
    (key) =>
      ungarble(key, keys) !== undefined ||
      (/[^\0-\x7f]/.test(key) && !keys.includes(key) && keys.includes(key.toUpperCase())),
  )
}
