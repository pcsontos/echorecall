import { describe, it, expect } from 'vitest'
import type { AudioTagger, TagResult } from '../../src/core/tagging/tagger'
import { skippedFields } from '../../src/core/tagging/tagger'
import { tagAudio } from '../../src/core/tagging/tag-audio'
import type { Format, Metadata } from '../../src/core/shared/types'

// Unit coverage for the `tagAudio` use-case with a FAKE AudioTagger injected at
// the port (no taglib-wasm). The fake deliberately does NOT compute `skipped` —
// the use-case owns the per-format applicability — so these assertions prove the
// format logic independently of any concrete backend (research §1; FR-018..021).

class FakeTagger implements AudioTagger {
  calls: { format: Format; metadata: Metadata; previous?: Metadata }[] = []
  async tag(
    format: Format,
    audio: Buffer,
    metadata: Metadata,
    previous?: Metadata,
  ): Promise<TagResult> {
    this.calls.push({ format, metadata, previous })
    // Stamp the bytes so callers can prove the tagger's output is what gets used.
    return { bytes: Buffer.concat([Buffer.from('TAGGED:'), audio]), skipped: [] }
  }
}

const full: Metadata = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  genre: 'Speech',
  comment: 'Hello',
  recordedAt: '2026',
  track: '1/3',
  languages: ['eng', 'hun'],
  customText: [{ description: 'mood', value: 'calm' }],
  customUrl: [{ description: 'source', url: 'https://example.com' }],
}

describe('tagAudio', () => {
  it('mp3/wav (ID3): invokes the tagger with the full set and skips nothing', async () => {
    for (const format of ['mp3', 'wav'] as Format[]) {
      const tagger = new FakeTagger()
      const res = await tagAudio(tagger, format, Buffer.from('audio'), full)

      expect(tagger.calls).toHaveLength(1)
      expect(tagger.calls[0]!.format).toBe(format)
      expect(tagger.calls[0]!.metadata).toEqual(full)
      // The tagger's output bytes are returned (tagging actually applied).
      expect(res.bytes.toString()).toBe('TAGGED:audio')
      expect(res.skipped).toEqual([])
    }
  })

  it('flac/opus (Vorbis): tags the mappable fields but skips customUrl (ID3-only)', async () => {
    for (const format of ['flac', 'opus'] as Format[]) {
      const tagger = new FakeTagger()
      const res = await tagAudio(tagger, format, Buffer.from('audio'), full)

      expect(tagger.calls).toHaveLength(1) // tagging still runs for Vorbis formats
      expect(res.bytes.toString()).toBe('TAGGED:audio')
      expect(res.skipped).toEqual(['customUrl'])
    }
  })

  it('flac/opus with no customUrl skips nothing', async () => {
    const tagger = new FakeTagger()
    const { customUrl: _omit, ...noUrl } = full
    const res = await tagAudio(tagger, 'flac', Buffer.from('audio'), noUrl)
    expect(res.skipped).toEqual([])
  })

  it('flac/opus: reports only the custom text fields whose name has no ASCII form', async () => {
    const customText = ['Vendég', 'Гость', 'a=b', 'mood'].map((description) => ({ description, value: 'x' }))
    for (const format of ['flac', 'opus'] as Format[]) {
      const res = await tagAudio(new FakeTagger(), format, Buffer.from('audio'), { customText })
      expect(res.skipped).toEqual(['customText.Гость', 'customText.a=b'])
    }
    const mp3 = await tagAudio(new FakeTagger(), 'mp3', Buffer.from('audio'), { customText })
    expect(mp3.skipped).toEqual([])
  })

  it('flac/opus: leaves the bytes alone when no custom text name has an ASCII form', async () => {
    const metadata: Metadata = { customText: [{ description: 'Гость', value: 'x' }] }
    for (const format of ['flac', 'opus'] as Format[]) {
      const tagger = new FakeTagger()
      const res = await tagAudio(tagger, format, Buffer.from('audio'), metadata, metadata)
      expect(tagger.calls).toHaveLength(0)
      expect(res.bytes.toString()).toBe('audio')
      expect(res.skipped).toEqual(['customText.Гость'])
    }
    const mp3 = new FakeTagger()
    await tagAudio(mp3, 'mp3', Buffer.from('audio'), metadata)
    expect(mp3.calls).toHaveLength(1)
  })

  it('aac/pcm (untaggable): returns input bytes unchanged, never opens the tagger, skipped=[*]', async () => {
    for (const format of ['aac', 'pcm'] as Format[]) {
      const tagger = new FakeTagger()
      const res = await tagAudio(tagger, format, Buffer.from('audio'), full)

      expect(tagger.calls).toHaveLength(0) // never attempts to tag
      expect(res.bytes.toString()).toBe('audio') // bytes pass through untouched
      expect(res.skipped).toEqual(['*'])
    }
  })

  it('empty metadata on a taggable format never opens the tagger and returns bytes unchanged', async () => {
    // No tags to write → don't rewrite the audio or risk a spurious TAGGING_FAILED.
    const tagger = new FakeTagger()
    const res = await tagAudio(tagger, 'mp3', Buffer.from('audio'), {})
    expect(tagger.calls).toHaveLength(0)
    expect(res.bytes.toString()).toBe('audio')
    expect(res.skipped).toEqual([])
  })

  it('a retag with an empty new tag set still opens the tagger when the previous set had tags', async () => {
    // The file still carries the previous tags; skipping the tagger would leave them.
    const tagger = new FakeTagger()
    const previous: Metadata = { languages: ['eng'] }
    const res = await tagAudio(tagger, 'mp3', Buffer.from('audio'), {}, previous)

    expect(tagger.calls).toHaveLength(1)
    expect(tagger.calls[0]!.previous).toBe(previous)
    expect(res.bytes.toString()).toBe('TAGGED:audio')
    expect(res.skipped).toEqual([])
  })

  it('a retag with nothing to write or remove leaves the bytes untouched', async () => {
    const tagger = new FakeTagger()
    const res = await tagAudio(tagger, 'mp3', Buffer.from('audio'), {}, {})
    expect(tagger.calls).toHaveLength(0)
    expect(res.bytes.toString()).toBe('audio')
  })

  it('hands the previous tag set to the tagger so it can remove cleared custom fields', async () => {
    const tagger = new FakeTagger()
    const previous: Metadata = { title: 'Old' }
    await tagAudio(tagger, 'mp3', Buffer.from('audio'), { artist: 'A' }, previous)
    expect(tagger.calls[0]!.previous).toBe(previous)
  })

  it('opens the tagger when the only metadata is a new R-TAGS extra field', async () => {
    // The 006 extras (encodedBy/albumArtist/composer/bpm/notes) map to native frames;
    // if one of them is a recording's ONLY metadata the gate must still write the file,
    // otherwise the field is reported saved (SQLite) yet never embedded in the audio.
    for (const metadata of [
      { encodedBy: 'kid3' },
      { albumArtist: 'The Band' },
      { composer: 'J.S. Bach' },
      { bpm: 120 },
      { notes: 'session note' },
    ] as Metadata[]) {
      const tagger = new FakeTagger()
      const res = await tagAudio(tagger, 'mp3', Buffer.from('audio'), metadata)
      expect(tagger.calls, JSON.stringify(metadata)).toHaveLength(1)
      expect(res.bytes.toString()).toBe('TAGGED:audio')
    }
  })

  it('rating alone stays SQLite-only (POPM) and does not open the tagger', async () => {
    // rating is deliberately persisted only in the tags_extra mirror — never written to
    // the audio file — so it is NOT an embeddable field.
    const tagger = new FakeTagger()
    const res = await tagAudio(tagger, 'mp3', Buffer.from('audio'), { rating: 5 } as Metadata)
    expect(tagger.calls).toHaveLength(0)
    expect(res.bytes.toString()).toBe('audio')
  })

  it('a taggable format whose only present field is unsupported skips the tagger but still notices it', async () => {
    // customUrl can't be embedded on Vorbis, so there is nothing to write — the
    // tagger stays closed, yet the skip notice is still reported.
    const tagger = new FakeTagger()
    const res = await tagAudio(tagger, 'flac', Buffer.from('audio'), {
      customUrl: [{ description: 'source', url: 'https://example.com' }],
    })
    expect(tagger.calls).toHaveLength(0)
    expect(res.bytes.toString()).toBe('audio')
    expect(res.skipped).toEqual(['customUrl'])
  })
})

describe('skippedFields', () => {
  it('reports the unsupported fields per tagging path given the present metadata', () => {
    expect(skippedFields('mp3', full)).toEqual([])
    expect(skippedFields('wav', full)).toEqual([])
    expect(skippedFields('flac', full)).toEqual(['customUrl'])
    expect(skippedFields('opus', full)).toEqual(['customUrl'])
    expect(skippedFields('flac', { title: 'x' })).toEqual([])
    expect(skippedFields('aac', full)).toEqual(['*'])
    expect(skippedFields('pcm', {})).toEqual(['*'])
  })

  it('reports a track total only for MP3, and only when it does not fit in the track', () => {
    const tags = (track: string) => ({ track, customText: [{ description: 'TotalTracks', value: '6' }] })
    expect(skippedFields('mp3', tags('2'))).toEqual([])
    expect(skippedFields('mp3', tags('2/5'))).toEqual(['customText.TotalTracks'])
    for (const format of ['wav', 'flac', 'opus'] as const) expect(skippedFields(format, tags('2/5'))).toEqual([])
  })
})
