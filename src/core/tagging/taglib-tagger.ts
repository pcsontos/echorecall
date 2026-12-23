import { TagLib } from 'taglib-wasm'
import type { AudioFile } from 'taglib-wasm'
import type { AudioProperties, Format, Metadata } from '../shared/types'
import { formatInfo } from '../tts/provider'
import { TaggingFailedError } from '../shared/errors'
import type { AudioTagger, TagResult } from './tagger'
import { customEntries, customFieldKey, skippedFields } from './tagger'
import { readAudioProperties } from '../library/audio-properties'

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
 * row keeps the full, re-editable value regardless (FR-030/033).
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
   * frame, such as a tag another tool added, is left alone.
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
    if (formatInfo(format)?.taggable === 'none') {
      return { bytes: audio, skipped }
    }

    let file: AudioFile | undefined
    try {
      file = await this.taglib.open(new Uint8Array(audio))
      const props = buildPropertyMap(format, metadata)
      // taglib-wasm leaves a frame whose key is missing from the map untouched, so a
      // cleared field needs an explicit empty list (`GENRE: []`).
      const cleared = Object.keys(buildPropertyMap(format, previous ?? {})).filter(
        (key) => !(key in props),
      )
      for (const key of cleared) props[key] = []
      for (const key of garbledKeys(Object.keys(file.properties()), Object.keys(props))) props[key] = []
      file.setProperties(props)
      if (!file.save()) throw new TaggingFailedError()
      // Copy out of the WASM heap before dispose() frees it.
      return { bytes: Buffer.from(file.getFileBuffer()), skipped }
    } catch (err) {
      if (err instanceof TaggingFailedError) throw err
      throw new TaggingFailedError(err instanceof Error ? err.message : undefined)
    } finally {
      file?.dispose()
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
 * comments (Vorbis) keyed by {@link customFieldKey}; custom URLs are emitted only for
 * ID3 formats (Vorbis omits them — already reflected in `skipped`). Empty values get no key; that alone does not
 * remove a frame already in the file, see {@link TagLibAudioTagger.tag} (FR-023).
 */
function buildPropertyMap(format: Format, metadata: Metadata): Record<string, string[]> {
  const props: Record<string, string[]> = {}
  // `metadata` originates from an untrusted request body; only embed well-typed
  // values (and guard the array fields below) so a malformed payload can't crash
  // generation with a TypeError.
  const set = (key: string, value?: unknown) => {
    if (typeof value === 'string' && value !== '') props[key] = [value]
  }

  set('TITLE', metadata.title)
  set('ARTIST', metadata.artist)
  set('ALBUM', metadata.album)
  set('GENRE', metadata.genre)
  set('COMMENT', metadata.comment)
  set('DATE', metadata.recordedAt)
  set('TRACKNUMBER', metadata.track)

  // 006 · R-TAGS — extra editable fields → their native ID3 frames (TagLib maps the
  // canonical property keys to TENC/TPE2/TCOM/TBPM). `notes` becomes a TXXX entry;
  // `rating` (POPM) is not represented in TagLib's PropertyMap, so it persists only
  // in the SQLite `tags_extra` mirror (the UI source of truth) — no fidelity loss.
  set('ENCODEDBY', metadata.encodedBy)
  set('ALBUMARTIST', metadata.albumArtist)
  set('COMPOSER', metadata.composer)
  if (typeof metadata.bpm === 'number' && Number.isFinite(metadata.bpm)) {
    props.BPM = [String(Math.round(metadata.bpm))]
  }
  set('NOTES', metadata.notes)

  if (Array.isArray(metadata.languages)) {
    const languages = (metadata.languages as unknown[]).filter(
      (l): l is string => typeof l === 'string' && l !== '',
    )
    if (languages.length > 0) props.LANGUAGE = languages
  }

  const taggable = formatInfo(format)?.taggable ?? 'none'
  const custom = customEntries(metadata.customText, 'value')
  // Custom URLs are ID3-only; Vorbis omits them (and reports them as skipped).
  if (taggable === 'id3') custom.push(...customEntries(metadata.customUrl, 'url'))
  for (const { name, value } of custom) {
    const key = customFieldKey(taggable, name)
    if (key === null) continue // reported by `skippedFields`
    // Repeats of one name are merged under one key.
    const existing = props[key]
    if (existing) existing.push(value)
    else props[key] = [value]
  }

  return props
}

/**
 * The keys in the file that are garbled forms of one of `keys`. Up to v2.1.0 every save
 * re-read non-ASCII names as Latin-1, so a frame may be garbled several times over
 * (pcsontos/issue-tracker#244). Undoes one round at a time until a known key appears.
 */
function garbledKeys(inFile: string[], keys: string[]): string[] {
  return inFile.filter((key) => {
    if (keys.includes(key)) return false // a real field that only looks garbled
    let name = key
    // Each round shortens the name, so this ends; U+FFFD means it was not garbled.
    while (/[\u0080-\u00ff]/.test(name) && !/[^\0-\u00ff]/.test(name)) {
      name = Buffer.from(name, 'latin1').toString('utf8')
      if (keys.includes(name)) return true
    }
    return false
  })
}
