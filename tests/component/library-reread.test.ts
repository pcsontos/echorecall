import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, readBody, setResponseStatus } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import { clearNuxtState, useRouter } from '#imports'
import App from '~/app.vue'
import LibraryPage from '~/pages/library.vue'

// pcsontos/issue-tracker#245: "Re-read tags" for the selected Recordings, tested at the page
// seam: mount /library, or the whole app where the page is left, and fake only the HTTP API.

const { useColorModeMock } = vi.hoisted(() => ({ useColorModeMock: vi.fn() }))
mockNuxtImport('useColorMode', () => useColorModeMock)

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
// When set, the Library's list waits for this promise.
let listGate: Promise<void> | null = null
// Recordings that no longer match the list's filter once they are Re-read.
let leavesFilter = new Set<string>()
let patches: unknown[] = []
// When set, the Re-read of r2 waits for this promise.
let gate: Promise<void> | null = null
registerEndpoint(
  '/api/generations',
  defineEventHandler(async (event) => {
    const q = getQuery(event)
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    // The sidebar reads its count from the same endpoint, one row at a time.
    if (pageSize > 1) {
      listReads++
      if (listGate) await listGate
    }
    // No search matches anything.
    if (q.q) return { generations: [], total: 0, page, pageSize }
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
registerEndpoint('/api/generations/r3', {
  method: 'PATCH',
  handler: defineEventHandler((event) => {
    setResponseStatus(event, 409)
    return { error: { code: 'FILE_CHANGED', message: 'changed' } }
  }),
})
registerEndpoint('/api/generations/r1', { method: 'GET', handler: () => recordings.find((x) => x.id === 'r1') })

registerEndpoint('/api/library/reread', { method: 'POST', handler: () => ({ updated: 0, unchanged: 0, unreadable: 0 }) })

let wrapper: VueWrapper | undefined
beforeEach(() => {
  useColorModeMock.mockReturnValue({ preference: 'system', value: 'light' })
  recordings = [1, 2, 3].map(makeRecording)
  outcomes = {}
  rereads = []
  listReads = 0
  leavesFilter = new Set()
  patches = []
  gate = null
  listGate = null
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  // The run outlives the page.
  clearNuxtState('reread-run')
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
    // Until it is dismissed, the button leads to the outcome.
    expect(rereadButton(w).attributes('disabled')).toBeUndefined()
    inDialog('reread-done')!.click()
    await settle()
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

  it('saves nothing on ⌘S while the dialog is open', async () => {
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'library-row')
    await w.find('[data-test="field-title"]').setValue('Unsaved')
    await click(w, 'select-all')
    await click(w, 'reread-tags')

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

  it('warns how many Recordings of the run have unsaved Tags edits', async () => {
    const w = await mountPage()
    await click(w, 'library-row')
    await w.find('[data-test="field-title"]').setValue('Unsaved')
    await click(w, 'select-all')
    await click(w, 'reread-tags')
    expect(text(inDialog('reread-unsaved'))).toContain('A futásban 1 felvételnek mentetlen')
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

// pcsontos/issue-tracker#249
describe('a Re-read in the background', () => {
  let release = () => {}
  /** Start a run over all three Recordings that waits at the second one. */
  async function startRun() {
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'select-all')
    await click(w, 'reread-tags')
    return w
  }
  async function closeDialog() {
    inDialog('reread-close')!.click()
    await expect.poll(() => dialog()).toBeNull()
  }

  it('goes on after Close; the button shows the progress and reopens the dialog, where Stop works', async () => {
    const w = await startRun()
    expect(text(dialog())).toContain('Bezárás után az ellenőrzés a háttérben fut tovább.')
    await closeDialog()
    expect(rereadButton(w).text()).toBe('Újrabeolvasás: 1 / 3')

    await click(w, 'reread-tags')
    expect(rereads).toEqual(['r1', 'r2'])
    expect(count()).toBe('1 / 3')
    inDialog('reread-stop')!.click()
    release()
    await settle()
    expect(files()).toEqual(['Lesson 1: nincs változás', 'Lesson 2: nincs változás', 'Lesson 3: nem beolvasott'])
  })

  it('is sent there by Escape too', async () => {
    const w = await startRun()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await expect.poll(() => dialog()).toBeNull()
    expect(rereadButton(w).text()).toBe('Újrabeolvasás: 1 / 3')
    release()
    await settle()
    expect(rereads).toEqual(['r1', 'r2', 'r3'])
  })

  /** The same on the whole app, so the Library can be left. */
  async function startRunInApp() {
    gate = new Promise((resolve) => { release = resolve })
    wrapper = await mountSuspended(App, { route: '/library', attachTo: document.body })
    await settle()
    await click(wrapper, 'select-all')
    await click(wrapper, 'reread-tags')
    await closeDialog()
    return wrapper
  }
  async function goTo(route: string) {
    await useRouter().push(route)
    await settle()
  }

  it('goes on after leaving the Library, and can be followed and stopped back there', async () => {
    const w = await startRunInApp()
    await goTo('/')
    expect(w.find('[data-test="library"]').exists()).toBe(false)
    await goTo('/library')
    expect(rereadButton(w).text()).toBe('Újrabeolvasás: 1 / 3')

    await click(w, 'reread-tags')
    expect(count()).toBe('1 / 3')
    inDialog('reread-stop')!.click()
    listReads = 0
    release()
    await settle()
    expect(rereads).toEqual(['r1', 'r2'])
    expect(files().at(-1)).toBe('Lesson 3: nem beolvasott')
    expect(listReads).toBe(1)
  })

  it('shows the new values and the outcome when it ended elsewhere', async () => {
    outcomes = { r3: 'updated' }
    const w = await startRunInApp()
    await goTo('/')
    release()
    await settle()
    expect(rereads).toEqual(['r1', 'r2', 'r3'])

    listReads = 0
    await goTo('/library')
    expect(listReads).toBe(1)
    expect(w.text()).toContain('Lesson 3 (outside)')
    expect(rereadButton(w).text()).toBe('Újrabeolvasás eredménye')
    await click(w, 'reread-tags')
    expect(outcome()).toBe('1 frissítve · 2 változatlan · 0 nem olvasható')
  })

  it('starts no second run; the selection made meanwhile is kept for later', async () => {
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'row-select-r2')
    await click(w, 'reread-tags')
    await closeDialog()
    await click(w, 'row-select-r3')
    await click(w, 'reread-tags')
    expect(files()).toEqual(['Lesson 2: ellenőrzés…'])
    await closeDialog()

    listReads = 0
    release()
    await settle()
    expect(rereads).toEqual(['r2'])
    expect(listReads).toBe(1)
    expect(w.find('[data-test="selection-count"]').text()).toBe('1 kijelölve')

    // The outcome comes first, then the button starts the next run.
    await click(w, 'reread-tags')
    expect(files()).toEqual(['Lesson 2: nincs változás'])
    inDialog('reread-done')!.click()
    await expect.poll(() => dialog()).toBeNull()
    expect(rereadButton(w).text()).toBe('Tagek újrabeolvasása')
    await click(w, 'reread-tags')
    expect(rereads).toEqual(['r2', 'r3'])
  })

  it('tells a screen reader the outcome, and offers Retry from the button', async () => {
    outcomes = { r2: 'unreadable' }
    const w = await startRun()
    await closeDialog()
    const status = () => w.find('[data-test="reread-status"]')
    expect(status().attributes('role')).toBe('status')
    expect(status().text()).toBe('')
    release()
    await settle()
    expect(status().text()).toBe('Újrabeolvasás eredménye: 0 frissítve · 2 változatlan · 1 nem olvasható')

    await click(w, 'reread-tags')
    // The dialog says it from here.
    expect(status().text()).toBe('')
    outcomes = { r2: 'updated' }
    inDialog('reread-retry')!.click()
    await settle()
    expect(rereads).toEqual(['r1', 'r2', 'r3', 'r2'])
    expect(outcome()).toBe('1 frissítve · 2 változatlan · 0 nem olvasható')
  })

  it('keeps the open Recording open when it leaves the page', async () => {
    outcomes = { r1: 'updated' }
    leavesFilter = new Set(['r1'])
    const w = await startRun()
    await closeDialog()
    await click(w, 'library-row')
    await w.find('[data-test="field-title"]').setValue('Mine')
    release()
    await settle()
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(2)
    expect(w.find<HTMLInputElement>('[data-test="field-title"]').element.value).toBe('Mine')
  })

  it('can be reached when no Recording matches the search', async () => {
    const w = await startRun()
    await closeDialog()
    await click(w, 'select-all')
    await w.find('[data-test="library-search"]').setValue('nothing')
    await expect.poll(() => w.find('[data-test="library-empty"]').exists()).toBe(true)
    expect(rereadButton(w).text()).toBe('Újrabeolvasás: 1 / 3')
  })

  it('reads the Library again when the run ends during its first read', async () => {
    outcomes = { r3: 'updated' }
    const w = await startRunInApp()
    await goTo('/')
    let answer = () => {}
    listGate = new Promise((resolve) => { answer = resolve })
    listReads = 0
    await goTo('/library')
    release()
    await settle()
    expect(listReads).toBe(1)
    answer()
    await settle()
    expect(listReads).toBe(2)
    expect(w.text()).toContain('Lesson 3 (outside)')
  })

  const field = (w: VueWrapper, name: string) => w.find<HTMLInputElement>(`[data-test="field-${name}"]`)

  it('shows the new Tags of a file already read, before the run ends', async () => {
    outcomes = { r1: 'updated' }
    const w = await mountPage()
    await click(w, 'library-row')
    await field(w, 'artist').setValue('Mine')
    gate = new Promise((resolve) => { release = resolve })
    await click(w, 'select-all')
    listReads = 0
    await click(w, 'reread-tags')
    await closeDialog()

    // r2 is still being read: the inspector must not offer the old title for editing.
    expect(rereadButton(w).text()).toBe('Újrabeolvasás: 1 / 3')
    expect(field(w, 'title').element.value).toBe('Lesson 1 (outside)')
    expect(field(w, 'artist').element.value).toBe('Mine')
    expect(w.find('[data-test="library-table"]').text()).toContain('Lesson 1 (outside)')
    expect(listReads).toBe(0)

    release()
    await settle()
    expect(listReads).toBe(1)
  })

  it('drops a refused Save once the run has read its file, but not when it could not', async () => {
    for (const [result, refusalStays] of [['unreadable', true], ['updated', false]] as const) {
      outcomes = { r3: result }
      const w = await startRun()
      await closeDialog()
      await w.findAll('[data-test="library-row"]')[2]!.trigger('click')
      await settle()
      await field(w, 'artist').setValue('Mine')
      await click(w, 'inspector-save')
      expect(w.find('[data-test="inspector-save-error"]').exists()).toBe(true)

      release()
      await settle()
      expect(w.find('[data-test="inspector-save-error"]').exists()).toBe(refusalStays)
      expect(field(w, 'artist').element.value).toBe('Mine')
      w.unmount()
      clearNuxtState('reread-run')
    }
    wrapper = undefined
  })

  it('has the file in progress in view when the dialog is reopened', async () => {
    const w = await startRun()
    await closeDialog()
    const scrolledTo: (string | undefined)[] = []
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      if (this.matches('[data-test="reread-item"]')) scrolledTo.push(text(this))
    })
    try {
      await click(w, 'reread-tags')
      expect(scrolledTo).toEqual(['Lesson 2: ellenőrzés…'])
    } finally {
      scroll.mockRestore()
    }
  })

  it('is sent there by a click outside the dialog', async () => {
    const w = await startRun()
    // The dialog starts listening for outside clicks a moment after it opens.
    await new Promise((resolve) => setTimeout(resolve, 10))
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await expect.poll(() => dialog()).toBeNull()
    expect(rereadButton(w).text()).toBe('Újrabeolvasás: 1 / 3')
  })

  it('lets ↓ cross to the next page before the Library is read again', async () => {
    recordings = Array.from({ length: 21 }, (_, i) => makeRecording(i + 1))
    gate = new Promise((resolve) => { release = resolve })
    const w = await mountPage()
    await click(w, 'row-select-r2')
    await click(w, 'reread-tags')
    await closeDialog()
    await w.findAll('[data-test="library-row"]')[19]!.trigger('click')
    let answer = () => {}
    listGate = new Promise((resolve) => { answer = resolve })
    listReads = 0
    await w.find('[data-test="tags-next"]').trigger('click')
    release()
    await settle()
    expect(listReads).toBe(1)
    answer()
    await settle()
    expect(listReads).toBe(2)
    expect(field(w, 'title').element.value).toBe('Lesson 21')
  })
})
