import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, readBody, setResponseStatus } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import LibraryPage from '~/pages/library.vue'

// pcsontos/issue-tracker#245: "Re-read tags" for the selected Recordings, tested at the page
// seam: mount /library and fake only the HTTP API.

type Outcome = 'updated' | 'unchanged' | 'unreadable' | 'error'

function makeRecording(n: number) {
  const id = `r${n}`
  return {
    id,
    text: `Source text ${n}`,
    voiceId: 'nova',
    model: null,
    format: 'mp3',
    speed: null,
    createdAt: `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`,
    filename: `lesson-${n}.mp3`,
    audioUrl: `/api/generations/${id}/audio`,
    metadata: { title: `Lesson ${n}` },
  }
}

let recordings: ReturnType<typeof makeRecording>[] = []
let outcomes: Record<string, Outcome> = {}
let rereads: string[] = []
let listReads = 0
// Recordings that no longer match the list's filter once they are Re-read.
let leavesFilter = new Set<string>()
let patches: unknown[] = []
// When set, the Re-read of r2 waits for this promise.
let gate: Promise<void> | null = null
registerEndpoint(
  '/api/generations',
  defineEventHandler((event) => {
    listReads++
    const q = getQuery(event)
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    return { generations: recordings.slice((page - 1) * pageSize, page * pageSize), total: recordings.length, page, pageSize }
  }),
)
for (const id of ['r1', 'r2', 'r3', 'r21']) {
  registerEndpoint(`/api/generations/${id}/reread`, {
    method: 'POST',
    handler: defineEventHandler(async (event) => {
      rereads.push(id)
      if (gate && id === 'r2') await gate
      const outcome = outcomes[id] ?? 'unchanged'
      if (outcome === 'error') {
        setResponseStatus(event, 500)
        return { error: { code: 'INTERNAL', message: 'boom' } }
      }
      if (outcome === 'updated') {
        recordings = recordings.map((r) => (r.id === id ? { ...r, metadata: { title: `${r.metadata.title} (outside)` } } : r))
      }
      recordings = recordings.filter((r) => r.id !== id || !leavesFilter.has(id))
      return { outcome }
    }),
  })
}
registerEndpoint('/api/generations/r1', {
  method: 'PATCH',
  handler: defineEventHandler(async (event) => {
    patches.push(await readBody(event))
    return recordings[0]
  }),
})

let wrapper: VueWrapper | undefined
beforeEach(() => {
  recordings = [1, 2, 3].map(makeRecording)
  outcomes = {}
  rereads = []
  listReads = 0
  leavesFilter = new Set()
  patches = []
  gate = null
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(LibraryPage) }),
})
async function settle() {
  for (let i = 0; i < 10; i++) await flushPromises()
}
async function mountPage() {
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  return wrapper
}
async function click(w: VueWrapper, test: string) {
  await w.find(`[data-test="${test}"]`).trigger('click')
  await settle()
}
const rereadButton = (w: VueWrapper) => w.find('[data-test="reread-tags"]')
const dialog = () => document.body.querySelector('[data-test="reread-dialog"]')
const status = () => dialog()?.querySelector('[role="status"]')?.textContent?.trim()
const doneButton = () => dialog()?.querySelector<HTMLButtonElement>('[data-test="reread-done"]')

describe('Re-read tags on the Library page', () => {
  it('is offered but disabled until a Recording is selected', async () => {
    const w = await mountPage()
    expect(rereadButton(w).attributes('disabled')).toBeDefined()
    await click(w, 'row-select-r1')
    expect(rereadButton(w).attributes('disabled')).toBeUndefined()
    expect(rereads).toEqual([])
  })

  it('Re-reads only the selected Recordings, also from another page, then shows the new values', async () => {
    recordings = Array.from({ length: 21 }, (_, i) => makeRecording(i + 1))
    outcomes = { r1: 'updated' }
    const w = await mountPage()
    await click(w, 'page-next')
    await click(w, 'row-select-r21')
    await click(w, 'page-prev')
    await click(w, 'row-select-r1')
    listReads = 0

    await click(w, 'reread-tags')

    expect(rereads).toEqual(['r21', 'r1'])
    expect(listReads).toBe(1)
    expect(w.text()).toContain('Lesson 1 (outside)')
    expect(w.find('[data-test="selection-count"]').exists()).toBe(false)
    expect(rereadButton(w).attributes('disabled')).toBeDefined()
  })

  it('shows the progress while running, then the outcome, and closes with Done', async () => {
    outcomes = { r1: 'updated', r2: 'unreadable', r3: 'unchanged' }
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'select-all')
    await click(w, 'reread-tags')

    expect(status()).toBe('1 / 3')
    expect(doneButton()?.disabled).toBe(true)

    release()
    await settle()
    expect(status()).toBe('1 frissítve · 1 változatlan · 1 nem olvasható')

    doneButton()!.click()
    await expect.poll(() => dialog()).toBeNull()
  })

  it('stays open and saves nothing on Escape or ⌘S while running', async () => {
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'library-row')
    await w.find('[data-test="field-title"]').setValue('Unsaved')
    await click(w, 'select-all')
    await click(w, 'reread-tags')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }))
    await settle()
    expect(status()).toBe('1 / 3')
    expect(patches).toEqual([])

    release()
    await settle()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await expect.poll(() => dialog()).toBeNull()
    // The unsaved edit was there all along: with the dialog closed, ⌘S saves it.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true }))
    await settle()
    expect(patches).toHaveLength(1)
  })

  it('shows the last page when the page it was on is gone after the run', async () => {
    recordings = Array.from({ length: 21 }, (_, i) => makeRecording(i + 1))
    outcomes = { r21: 'updated' }
    leavesFilter = new Set(['r21'])
    const w = await mountPage()
    await click(w, 'page-next')
    await click(w, 'row-select-r21')
    await click(w, 'reread-tags')
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(20)
    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 1')
  })

  it('counts a failed request as unreadable and goes on with the rest', async () => {
    outcomes = { r1: 'error', r2: 'updated', r3: 'updated' }
    const w = await mountPage()
    await click(w, 'select-all')
    await click(w, 'reread-tags')
    expect(rereads).toEqual(['r1', 'r2', 'r3'])
    expect(status()).toBe('2 frissítve · 0 változatlan · 1 nem olvasható')
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
  })
})
