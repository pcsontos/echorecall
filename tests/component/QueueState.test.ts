import { describe, expect, it } from 'vitest'
import type { ResolvedQueueInput } from '#core/client'
import { useQueue } from '~/composables/useQueue'

// Foundational queue state for the 005 redesign (data-model §1-2): every row
// records its source (typed text vs an imported file, carrying the filename), and
// the composable tracks a multi-select set with bulk toggle/remove. The reactive
// state uses Nuxt auto-imports, so this runs in the Nuxt test environment rather
// than the plain-node unit env.

describe('useQueue – source tracking (005 · T006)', () => {
  it('tags ad-hoc text rows as source "text" with no filename', () => {
    const q = useQueue()
    const item = q.addItem('hello')!
    expect(item.source).toBe('text')
    expect(item.sourceName).toBeUndefined()
  })
})

describe('useQueue – selection (005 · T006)', () => {
  it('toggles a single row in and out of the checked set', () => {
    const q = useQueue()
    const a = q.addItem('a')!
    q.toggleChecked(a.clientId)
    expect(q.checkedIds.value.has(a.clientId)).toBe(true)
    q.toggleChecked(a.clientId)
    expect(q.checkedIds.value.has(a.clientId)).toBe(false)
  })

  it('toggleAll selects every given row, then clears when all are selected', () => {
    const q = useQueue()
    q.addItem('a')
    q.addItem('b')
    q.toggleAll(q.items.value)
    expect(q.checkedIds.value.size).toBe(2)
    q.toggleAll(q.items.value)
    expect(q.checkedIds.value.size).toBe(0)
  })

  it('removeMany drops rows and clears their selection', () => {
    const q = useQueue()
    const a = q.addItem('a')!
    const b = q.addItem('b')!
    const c = q.addItem('c')!
    q.toggleChecked(a.clientId)
    q.toggleChecked(b.clientId)
    q.removeMany([a.clientId, b.clientId])
    expect(q.items.value.map((i) => i.clientId)).toEqual([c.clientId])
    expect(q.checkedIds.value.size).toBe(0)
  })
})

describe('useQueue – metadata stamping scoped to the generate target (005 · US2)', () => {
  it('stamps the shared form metadata only onto the rows being generated', () => {
    const q = useQueue()
    const a = q.addItem('a')!
    const b = q.addItem('b')!
    q.toggleChecked(a.clientId) // only A is targeted (checked-else-all → just A)
    q.metadata.value = { title: 'Shared' }

    q.applyMetadataToPending(q.generateTarget.value)

    expect(q.items.value.find((i) => i.clientId === a.clientId)!.metadata.title).toBe('Shared')
    // B isn't part of this run, so it must not be silently overwritten.
    expect(q.items.value.find((i) => i.clientId === b.clientId)!.metadata.title).toBeUndefined()
  })
})

describe('useQueue – client id fallback in non-secure contexts (005 · US2)', () => {
  it('still mints a unique id when crypto.randomUUID is unavailable (HTTP/LAN)', () => {
    const original = globalThis.crypto.randomUUID
    // Simulate a non-secure context where randomUUID is undefined.
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true })
    try {
      const q = useQueue()
      const a = q.addItem('a')!
      const b = q.addItem('b')!
      expect(a.clientId).toMatch(/^[0-9a-f-]{36}$/i)
      expect(a.clientId).not.toBe(b.clientId)
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', {
        value: original,
        configurable: true,
      })
    }
  })
})

describe('useQueue – confirmed structured batch append (008 · US1)', () => {
  function inputs(): ResolvedQueueInput[] {
    return [
      {
        text: 'First imported row',
        voiceId: 'nova',
        model: 'gpt-4o-mini-tts',
        format: 'mp3',
        instructions: 'Speak clearly',
        metadata: {
          title: 'Imported title',
          track: '99',
          languages: ['eng'],
          customText: [{ description: 'Source', value: 'Batch' }],
        },
      },
      {
        text: 'Second imported row',
        voiceId: 'echo',
        model: 'tts-1-hd',
        format: 'flac',
        metadata: { artist: 'EchoRecall' },
      },
    ]
  }

  it('appends resolved values with fresh queue state, source, and filename', () => {
    const q = useQueue()
    const added = q.appendImported(inputs(), 'narráció.yaml', { metadataMode: 'structured' })

    expect(added).toHaveLength(2)
    expect(q.items.value).toEqual(added)
    expect(new Set(added.map((item) => item.clientId)).size).toBe(2)
    expect(added[0]).toMatchObject({
      text: 'First imported row',
      voiceId: 'nova',
      model: 'gpt-4o-mini-tts',
      format: 'mp3',
      instructions: 'Speak clearly',
      status: 'queued',
      source: 'upload',
      sourceName: 'narráció.yaml',
      metadataEdited: true,
    })
    expect(added[1]).toMatchObject({
      text: 'Second imported row',
      voiceId: 'echo',
      model: 'tts-1-hd',
      format: 'flac',
      status: 'queued',
      source: 'upload',
      sourceName: 'narráció.yaml',
      metadataEdited: true,
    })
    expect(added.every((item) => item.error === undefined && item.result === undefined)).toBe(true)
  })

  it('deep-clones metadata and preserves every existing row and its UI state', () => {
    const q = useQueue()
    const existing = q.addItem('Existing row')!
    existing.status = 'failed'
    existing.error = 'keep this failure'
    q.toggleChecked(existing.clientId)
    const existingSnapshot = { ...existing, metadata: { ...existing.metadata } }
    const resolved = inputs()

    const added = q.appendImported(resolved, 'batch.yaml', { metadataMode: 'structured' })

    expect(q.items.value[0]).toBe(existing)
    expect(q.items.value[0]).toEqual(existingSnapshot)
    expect(q.checkedIds.value.has(existing.clientId)).toBe(true)

    resolved[0]!.metadata.languages!.push('hun')
    resolved[0]!.metadata.customText![0]!.value = 'Mutated after append'
    expect(added[0]!.metadata.languages).toEqual(['eng'])
    expect(added[0]!.metadata.customText).toEqual([{ description: 'Source', value: 'Batch' }])
  })

  it('retains imported Title while Track remains derived from current queue order', () => {
    const q = useQueue()
    q.addItem('Existing row')
    const [imported] = q.appendImported([inputs()[0]!], 'batch.yaml', {
      metadataMode: 'structured',
    })

    q.stampDerivedMetadata([imported!], 5)

    expect(imported!.metadata.title).toBe('Imported title')
    expect(imported!.metadata.track).toBe('6')
  })
})

describe('useQueue – mixed preview append hardening (008 · US2)', () => {
  const validInputs: ResolvedQueueInput[] = [
    {
      text: 'First valid row',
      voiceId: 'nova',
      model: 'gpt-4o-mini-tts',
      format: 'mp3',
      metadata: { title: 'Imported title', artist: 'File artist' },
    },
    {
      text: 'Second valid row',
      voiceId: 'echo',
      model: 'tts-1-hd',
      format: 'flac',
      metadata: { languages: ['eng'] },
    },
  ]

  it('appends only normalized valid inputs after a concurrent queue addition', () => {
    const q = useQueue()
    const original = q.addItem('Existing before preview')!
    original.status = 'failed'
    original.error = 'preserve me'
    q.toggleChecked(original.clientId)

    const concurrent = q.addItem('Added while preview is open')!
    const existingReferences = [...q.items.value]
    const appended = q.appendImported(validInputs, 'mixed.yaml', { metadataMode: 'structured' })

    expect(q.items.value.slice(0, 2)).toEqual([original, concurrent])
    expect(q.items.value[0]).toBe(existingReferences[0])
    expect(q.items.value[1]).toBe(existingReferences[1])
    expect(q.items.value.slice(2).map((item) => item.text)).toEqual(['First valid row', 'Second valid row'])
    expect(appended).toHaveLength(2)
    expect(q.checkedIds.value).toEqual(new Set([original.clientId]))
    expect(appended.every((item) => item.error === undefined && item.result === undefined)).toBe(true)
  })

  it('keeps structured metadata row-specific while text-mode metadata remains live', async () => {
    const q = useQueue()
    q.metadata.value = { artist: 'Form artist' }
    const [structured] = q.appendImported([validInputs[0]!], 'mixed.yaml', { metadataMode: 'structured' })
    const [text] = q.appendImported([validInputs[1]!], 'lines.txt', { metadataMode: 'text' })

    q.metadata.value = { artist: 'Updated form artist' }
    await nextTick()
    q.applyMetadataToPending()

    expect(structured?.metadata).toEqual({ title: 'Imported title', artist: 'File artist' })
    expect(structured?.metadataEdited).toBe(true)
    expect(text?.metadata).toEqual({ artist: 'Updated form artist' })
    expect(text?.metadataEdited).toBe(false)
  })
})
