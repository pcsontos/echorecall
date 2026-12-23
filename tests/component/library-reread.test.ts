import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
const text = (el?: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim()
const inDialog = (test: string) => dialog()?.querySelector<HTMLButtonElement>(`[data-test="${test}"]`) ?? null
const count = () => text(inDialog('reread-count'))
const outcome = () => text(inDialog('reread-outcome'))
// What a screen reader is told.
const announced = () => text(dialog()?.querySelector('[role="status"]'))
// Each file of the run as read aloud: "name: state".
const files = () => [...(dialog()?.querySelectorAll('[data-test="reread-item"]') ?? [])].map(text)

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

  it('shows each file with its state while running, then the outcome, and closes with Done', async () => {
    outcomes = { r1: 'updated', r2: 'unreadable', r3: 'unchanged' }
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'select-all')
    await click(w, 'reread-tags')

    expect(count()).toBe('1 / 3')
    expect(files()).toEqual(['Lesson 1: frissítve', 'Lesson 2: ellenőrzés…', 'Lesson 3: várakozik'])
    expect(announced()).toBe('2 / 3: Lesson 2')
    expect(inDialog('reread-done')).toBeNull()

    release()
    await settle()
    expect(count()).toBe('3 / 3')
    expect(files()).toEqual(['Lesson 1: frissítve', 'Lesson 2: nem olvasható', 'Lesson 3: nincs változás'])
    expect(outcome()).toBe('1 frissítve · 1 változatlan · 1 nem olvasható')
    expect(announced()).toBe('1 frissítve · 1 változatlan · 1 nem olvasható')

    inDialog('reread-done')!.click()
    await expect.poll(() => dialog()).toBeNull()
  })

  it('names the files that are not on the loaded page', async () => {
    recordings = Array.from({ length: 21 }, (_, i) => makeRecording(i + 1))
    const w = await mountPage()
    await click(w, 'page-next')
    await click(w, 'row-select-r21')
    await click(w, 'page-prev')
    await click(w, 'reread-tags')
    expect(files()).toEqual(['Lesson 21: nincs változás'])
  })

  it('keeps the file in progress in view', async () => {
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    const scrolledTo: (string | undefined)[] = []
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      if (this.matches('[data-test="reread-item"]')) scrolledTo.push(text(this))
    })
    try {
      const w = await mountPage()
      await click(w, 'select-all')
      await click(w, 'reread-tags')
      expect(scrolledTo.at(-1)).toBe('Lesson 2: ellenőrzés…')
      release()
      await settle()
    } finally {
      scroll.mockRestore()
    }
  })

  it('Stop finishes the file in progress and reports the rest as not read', async () => {
    outcomes = { r2: 'updated' }
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'select-all')
    await click(w, 'reread-tags')

    inDialog('reread-stop')!.click()
    await settle()
    // The file in progress still runs, and a second Stop has nothing to add.
    expect(files()).toEqual(['Lesson 1: nincs változás', 'Lesson 2: ellenőrzés…', 'Lesson 3: várakozik'])
    expect(inDialog('reread-stop')!.disabled).toBe(true)

    release()
    await settle()
    expect(rereads).toEqual(['r1', 'r2'])
    expect(count()).toBe('2 / 3')
    expect(files()).toEqual(['Lesson 1: nincs változás', 'Lesson 2: frissítve', 'Lesson 3: nem beolvasott'])
    expect(outcome()).toBe('1 frissítve · 1 változatlan · 0 nem olvasható · 1 nem beolvasott')
    expect(announced()).toBe(outcome())
    expect(inDialog('reread-stop')).toBeNull()
    expect(w.text()).toContain('Lesson 2 (outside)')
  })

  it('Retry runs only the unreadable and the not-read files', async () => {
    outcomes = { r1: 'updated', r2: 'unreadable' }
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'select-all')
    await click(w, 'reread-tags')
    inDialog('reread-stop')!.click()
    release()
    await settle()
    expect(files()).toEqual(['Lesson 1: frissítve', 'Lesson 2: nem olvasható', 'Lesson 3: nem beolvasott'])

    outcomes = { r2: 'updated' }
    rereads = []
    listReads = 0
    gate = new Promise((resolve) => { release = resolve })
    inDialog('reread-retry')!.click()
    await settle()
    expect(count()).toBe('1 / 3')
    expect(files()).toEqual(['Lesson 1: frissítve', 'Lesson 2: ellenőrzés…', 'Lesson 3: várakozik'])

    release()
    await settle()
    expect(rereads).toEqual(['r2', 'r3'])
    expect(listReads).toBe(1)
    expect(outcome()).toBe('2 frissítve · 1 változatlan · 0 nem olvasható')
    expect(w.text()).toContain('Lesson 2 (outside)')
    // Nothing is left to retry.
    expect(inDialog('reread-retry')).toBeNull()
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
    expect(count()).toBe('1 / 3')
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

  it('warns how many selected Recordings have unsaved Tags edits', async () => {
    const w = await mountPage()
    await click(w, 'library-row')
    await w.find('[data-test="field-title"]').setValue('Unsaved')
    await click(w, 'select-all')
    await click(w, 'reread-tags')
    expect(text(inDialog('reread-unsaved'))).toContain('1 kijelölt felvételnek')
  })

  it('does not warn when only a Recording outside the selection has unsaved edits', async () => {
    const w = await mountPage()
    await click(w, 'library-row')
    await w.find('[data-test="field-title"]').setValue('Unsaved')
    await click(w, 'row-select-r2')
    await click(w, 'reread-tags')
    expect(files()).toHaveLength(1)
    expect(inDialog('reread-unsaved')).toBeNull()
  })

  it('leaves "/" and Ctrl+S without effect on the Library while open, also after the run', async () => {
    const w = await mountPage()
    await click(w, 'library-row')
    await w.find('[data-test="field-title"]').setValue('Unsaved')
    await click(w, 'select-all')
    await click(w, 'reread-tags')
    expect(inDialog('reread-done')).not.toBeNull()

    // On the page body, where the focus can end up when the control that had it goes away.
    const slash = document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
    await settle()
    expect(slash).toBe(true)
    expect(document.activeElement).not.toBe(w.find('[data-test="library-search"]').element)
    expect(patches).toEqual([])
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
    expect(outcome()).toBe('2 frissítve · 0 változatlan · 1 nem olvasható')
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
  })
})
