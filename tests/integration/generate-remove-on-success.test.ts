import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref, watch } from 'vue'
import { useQueue } from '../../app/composables/useQueue'
import { useGeneration } from '../../app/composables/useGeneration'

// US2 generate flow (FR-005a/FR-005b): Generate targets the checked items when any
// are checked, otherwise the whole queue; each successfully generated row is removed
// from the queue while failures stay for retry.
//
// useQueue/useGeneration rely on Nuxt auto-imports (ref/computed) and the global
// $fetch. This node-env integration test wires the real composables together,
// shimming the Vue reactivity globals and stubbing $fetch at the HTTP boundary —
// no Nuxt runtime, no network.

const g = globalThis as unknown as Record<string, unknown>
g.ref = ref
g.computed = computed
g.watch = watch

beforeEach(() => {
  g.$fetch = vi.fn(async (url: string, opts: { body: { text?: string } }) => {
    if (url === '/api/generations') {
      const text = opts.body.text
      if (text === 'boom') throw { data: { error: { message: 'boom failed' } } }
      return { id: `id-${text}`, audioUrl: `/api/generations/id-${text}/audio` }
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
})

describe('Generate target = checked-else-all (FR-005a)', () => {
  it('generates only the checked rows when any are checked, leaving the rest', async () => {
    const q = useQueue()
    const a = q.addItem('a')!
    const b = q.addItem('b')!
    const c = q.addItem('c')!
    q.toggleChecked(a.clientId)
    q.toggleChecked(c.clientId)

    const gen = useGeneration()
    await gen.generateAll(q.generateTarget.value, q.speed.value, q.removeItem)

    // a and c succeeded → removed; b was never targeted and remains queued.
    expect(q.items.value.map((i) => i.clientId)).toEqual([b.clientId])
    expect(q.items.value[0]!.status).toBe('queued')
  })

  it('targets the whole queue when nothing is checked', async () => {
    const q = useQueue()
    q.addItem('a')
    q.addItem('b')
    expect(q.generateTarget.value).toHaveLength(2)
  })
})

describe('Remove-on-success, retain failures (FR-005b)', () => {
  it('removes each successfully generated row and keeps failed ones', async () => {
    const q = useQueue()
    q.addItem('ok')
    const boom = q.addItem('boom')!

    const gen = useGeneration()
    await gen.generateAll(q.generateTarget.value, q.speed.value, q.removeItem)

    expect(q.items.value.map((i) => i.clientId)).toEqual([boom.clientId])
    expect(q.items.value[0]!.status).toBe('failed')
    expect(q.items.value[0]!.error).toBe('boom failed')
  })
})
