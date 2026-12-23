import { TagLib } from 'taglib-wasm'
import type { AudioFile, PropertyMap } from 'taglib-wasm'
import type { AudioProperties, Format, Metadata } from '../shared/types'
import { formatInfo } from '../tts/provider'
import { TaggingFailedError } from '../shared/errors'
import type { AudioTagger, TagResult } from './tagger'
import { skippedFields } from './tagger'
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

  /** Load and initialise the WASM module once, returning a ready tagger. */
  static async create(): Promise<TagLibAudioTagger> {
    return new TagLibAudioTagger(await TagLib.initialize())
  }

  /**
   * Replace the tags in `audio` with `metadata`. With `previous` (the tag set the
   * file was last saved with), custom fields that it carried and `metadata` no
   * longer does are removed as well; they are absent from `metadata`, so nothing
   * else could name their frames.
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
      // `??=`: a deleted custom field may share its name with a built-in one (a custom
      // "Genre"), whose current value must survive.
      for (const key of removedCustomKeys(format, metadata, previous)) props[key] ??= []
      file.setProperties(props)
      // taglib-wasm (1.3.1) keeps numeric mirrors of these two fields that an empty
      // list cannot clear: `DATE: []` leaves the old year behind and `TRACKNUMBER: []`
      // is dropped as unparseable, so the old frames survive. Clear them through the
      // tag accessors, which remove date+year / the track number together.
      if (isCleared(props, 'DATE')) file.tag().setDate('')
      if (isCleared(props, 'TRACKNUMBER')) file.tag().setTrack(0)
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
 * is multi-value (`TLAN`); custom text entries become `TXXX` frames keyed by
 * description; custom URLs are emitted only for ID3 formats (Vorbis omits them —
 * already reflected in `skipped`). A field with no value is written as an
 * explicit empty list (`GENRE: []`): taglib-wasm leaves every frame whose key
 * is missing from the map untouched, so omitting the key would keep the old
 * frame. Clearing a field therefore removes it from the file (FR-023).
 */
function buildPropertyMap(format: Format, metadata: Metadata): PropertyMap {
  const props: Record<string, string[]> = {}
  // `metadata` originates from an untrusted request body; only embed well-typed
  // values (and guard the array fields below) so a malformed payload can't crash
  // generation with a TypeError.
  const set = (key: string, value?: unknown) => {
    props[key] = typeof value === 'string' && value !== '' ? [value] : []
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
  props.BPM =
    typeof metadata.bpm === 'number' && Number.isFinite(metadata.bpm)
      ? [String(Math.round(metadata.bpm))]
      : []
  // `notes` is a fixed-key custom entry.
  props.NOTES = typeof metadata.notes === 'string' && metadata.notes !== '' ? [metadata.notes] : []

  if (Array.isArray(metadata.languages)) {
    props.LANGUAGE = (metadata.languages as unknown[]).filter(
      (l): l is string => typeof l === 'string' && l !== '',
    )
  } else {
    props.LANGUAGE = []
  }

  // Custom URLs are ID3-only; Vorbis omits them (and reports them as skipped).
  for (const [key, value] of customEntries(format, metadata)) addCustom(props, key, value)

  return props
}

/** Whether the property map asks for `key` to hold no value at all (an explicit clear). */
function isCleared(props: PropertyMap, key: string): boolean {
  return props[key]?.length === 0
}

/** The property-map key of a custom text/URL entry: its upper-cased description. */
function customKey(description: unknown): string {
  return String(description ?? '').trim().toUpperCase()
}

/**
 * Every custom entry of `metadata` as a `[key, value]` pair: all custom text
 * entries, plus the custom URL entries on ID3 formats (Vorbis cannot carry them).
 */
function customEntries(format: Format, metadata: Metadata): [string, string][] {
  const entries: [string, string][] = objectEntries(metadata.customText).map((entry) => [
    customKey(entry.description),
    String(entry.value ?? ''),
  ])
  if (formatInfo(format)?.taggable === 'id3') {
    for (const entry of objectEntries(metadata.customUrl)) {
      entries.push([customKey(entry.description), String(entry.url ?? '')])
    }
  }
  return entries
}

/**
 * Keys of the custom fields `previous` carried and `metadata` no longer does.
 * Only keys EchoRecall wrote itself are ever named here, so frames written by
 * other tools are never removed.
 */
function removedCustomKeys(
  format: Format,
  metadata: Metadata,
  previous?: Metadata,
): string[] {
  if (!previous) return []
  const kept = new Set(customEntries(format, metadata).map(([key]) => key))
  const before = new Set(customEntries(format, previous).map(([key]) => key))
  return [...before].filter((key) => key !== '' && !kept.has(key))
}

/** Coerce a possibly-malformed field into an array of plain objects (empty otherwise). */
function objectEntries(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is Record<string, unknown> => v != null && typeof v === 'object')
}

/**
 * Append a description-keyed custom value, merging repeats under one key. The key
 * is upper-cased (see {@link customKey}) because TagLib's PropertyMap silently
 * drops unknown lower-case keys and only persists upper-case ones as `TXXX` frames
 * (verified against taglib-wasm 1.3.1 / TagLib 2.3.0). The original-case
 * description is retained in the library row for re-editing.
 */
function addCustom(props: Record<string, string[]>, key: string, value: string): void {
  if (key === '' || value === '') return
  const existing = props[key]
  if (existing) existing.push(value)
  else props[key] = [value]
}
