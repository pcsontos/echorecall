import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, readBody, setResponseStatus } from 'h3'
import { useRouter } from '#imports'
import App from '~/app.vue'

// pcsontos/issue-tracker#250: the silent Re-read at a full page load and its switch in
// Settings, tested on the whole app: only the HTTP API is faked.

const { useColorModeMock } = vi.hoisted(() => ({ useColorModeMock: vi.fn() }))
mockNuxtImport('useColorMode', () => useColorModeMock)

const recording = (id: string, title: string) => ({
  id,
  text: `Source ${id}`,
  voiceId: 'nova',
  model: null,
  format: 'mp3',
  speed: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  filename: `${id}.mp3`,
  audioUrl: `/api/generations/${id}/audio`,
  metadata: { title, artist: 'Artist' },
})

let recordings: ReturnType<typeof recording>[]
let runs = 0
let listReads = 0
/** Whether the n-th read of the Library's list fails. */
let listFails = (_read: number) => false
/** When set, the Library's list waits for it. */
let listGate: Promise<void> | null = null
/** Ends the run that is going on. */
let finish: (result: { updated: number } | 'error') => void
let enabled = true
let saveFails = false
let settingFails = false
/** The switch states sent, in order, and what the first one waits for. */
let saves: boolean[] = []
let saveGate: Promise<void> | null = null

registerEndpoint('/api/generations', defineEventHandler(async (event) => {
  // The sidebar reads its count from the same endpoint, one row at a time.
  const query = getQuery(event)
  const page = Number(query.page ?? 1)
  const pageSize = Number(query.pageSize ?? 20)
  if (pageSize > 1) {
    const read = ++listReads
    if (listGate) await listGate
    if (listFails(read)) {
      setResponseStatus(event, 500)
      return {}
    }
  }
  return { generations: recordings.slice((page - 1) * pageSize, page * pageSize), total: recordings.length, page, pageSize }
}))
// What the Library's Genre and Language filters offer.
let genres: string[] = []
registerEndpoint('/api/library/filter-values', () => ({ genres, languages: [] }))
// r1 read on its own, as after an outside edit.
registerEndpoint('/api/generations/r1', () => ({ ...recording('r1', 'One'), metadata: { title: 'One', artist: 'Outside' } }))
registerEndpoint('/api/library/reread', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    runs++
    const result = await new Promise<{ updated: number } | 'error'>((resolve) => { finish = resolve })
    if (result === 'error') {
      setResponseStatus(event, 500)
      return {}
    }
    return { unchanged: 0, unreadable: 0, ...result }
  }),
})
registerEndpoint('/api/settings/startup-reread', {
  method: 'GET',
  handler: defineEventHandler((event) => {
    if (settingFails) {
      setResponseStatus(event, 500)
      return {}
    }
    return { enabled }
  }),
})
registerEndpoint('/api/settings/startup-reread', {
  method: 'PUT',
  handler: defineEventHandler(async (event) => {
    if (saveFails) {
      setResponseStatus(event, 500)
      return {}
    }
    const next = (await readBody(event)).enabled
    saves.push(next)
    if (saveGate && saves.length === 1) await saveGate
    enabled = next
    return { enabled }
  }),
})

let wrapper: VueWrapper | undefined
beforeEach(() => {
  useColorModeMock.mockReturnValue({ preference: 'system', value: 'light' })
  recordings = [recording('r1', 'One'), recording('r2', 'Two')]
  genres = ['Lesson']
  runs = 0
  listReads = 0
  listFails = () => false
  listGate = null
  enabled = true
  saveFails = false
  settingFails = false
  saves = []
  saveGate = null
  finish = () => {}
})
afterEach(() => {
  finish({ updated: 0 })
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 15; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 1))
  }
}
async function openApp(route: string) {
  wrapper = await mountSuspended(App, { route, attachTo: document.body })
  await settle()
  return wrapper
}
const title = (w: VueWrapper) => w.find<HTMLInputElement>('[data-test="field-title"]')

describe('the Re-read at a full page load', () => {
  it('runs once, not again when moving between pages', async () => {
    await openApp('/library')
    expect(runs).toBe(1)
    await useRouter().push('/settings')
    await settle()
    await useRouter().push('/library')
    await settle()
    expect(runs).toBe(1)
  })

  it('reads the open Library again once when a Recording changed, without a message', async () => {
    const w = await openApp('/library')
    expect(listReads).toBe(1)
    recordings = [recording('r1', 'One, outside'), recording('r2', 'Two')]

    finish({ updated: 1 })
    await settle()

    expect(listReads).toBe(2)
    expect(w.find('[data-test="library-table"]').text()).toContain('One, outside')
    expect(document.body.querySelector('[role="alert"], [data-test="reread-dialog"]')).toBeNull()
  })

  // pcsontos/issue-tracker#205
  it('brings new values to the Genre filter too', async () => {
    const w = await openApp('/library')
    genres = ['Lesson', 'Outside']
    finish({ updated: 1 })
    await settle()

    await w.find('[data-test="filter-genre"]').trigger('keydown', { key: 'Enter' })
    await settle()
    // Closed menus stay in the tree, empty.
    const menu = w.findAllComponents({ name: 'DropdownMenuContent' }).find((m) => m.html() !== '')
    expect(menu?.findAll('[role="menuitemcheckbox"]').map((i) => i.text())).toEqual(['Lesson', 'Outside'])
  })

  it('keeps the selection and the unsaved edits', async () => {
    const w = await openApp('/library')
    await w.find('[data-test="library-row"]').trigger('click')
    await w.find('[data-test="row-select-r2"]').trigger('click')
    await settle()
    await title(w).setValue('Mine')
    recordings = recordings.map((r) => ({ ...r, metadata: { ...r.metadata, artist: 'Outside' } }))

    finish({ updated: 2 })
    await settle()

    expect(title(w).element.value).toBe('Mine')
    expect(w.find<HTMLInputElement>('[data-test="field-artist"]').element.value).toBe('Outside')
    expect(w.find('[data-test="selection-count"]').text()).toContain('1')
  })

  it('does not read the Library again when nothing changed', async () => {
    await openApp('/library')
    finish({ updated: 0 })
    await settle()
    expect(listReads).toBe(1)
  })

  it('reads the Library only once when it is opened after the run', async () => {
    await openApp('/settings')
    finish({ updated: 1 })
    await settle()
    await useRouter().push('/library')
    await settle()
    expect(listReads).toBe(1)
  })

  it('waits for the first read of the Library when the run ends sooner', async () => {
    let answer = () => {}
    listGate = new Promise((resolve) => { answer = resolve })
    const w = await openApp('/library')
    finish({ updated: 1 })
    await settle()
    expect(listReads).toBe(1)

    recordings = [recording('r1', 'One, outside')]
    answer()
    await settle()
    expect(listReads).toBe(2)
    expect(w.find('[data-test="library-table"]').text()).toContain('One, outside')
  })

  it('only logs a failed run, and keeps the table', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = await openApp('/library')
    finish('error')
    await settle()
    expect(log).toHaveBeenCalled()
    expect(listReads).toBe(1)
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(2)
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
  })

  it('keeps the table when reading it again fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = await openApp('/library')
    listFails = () => true
    finish({ updated: 1 })
    await settle()
    expect(listReads).toBeGreaterThan(1)
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(2)
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
    expect(log).toHaveBeenCalled()
  })

  it('says so when that failure also took the place of a read the user started', async () => {
    let answer = () => {}
    const w = await openApp('/library')
    listGate = new Promise((resolve) => { answer = resolve })
    listFails = (read) => read > 2
    await w.find('[data-test="sort-title"]').trigger('click')
    await settle()
    expect(listReads).toBe(2)

    finish({ updated: 1 })
    await settle()
    answer()
    await settle()
    expect(w.find('[data-test="library-error"]').exists()).toBe(true)
  })

  it('keeps the open Recording open, playable and editable when it leaves the page', async () => {
    const w = await openApp('/library')
    await w.find('[data-test="library-row"]').trigger('click')
    await settle()
    await title(w).setValue('Mine')
    await w.find('[data-test="rename-filename"]').trigger('click')
    await w.find('[data-test="edit-filename"]').setValue('half-typed')
    const player = w.find('[data-test="waveform-player"]').element
    recordings = [recording('r2', 'Two')]

    finish({ updated: 1 })
    await settle()

    expect(w.findAll('[data-test="library-row"]')).toHaveLength(1)
    expect(title(w).element.value).toBe('Mine')
    expect(w.find<HTMLInputElement>('[data-test="field-artist"]').element.value).toBe('Outside')
    expect(w.find<HTMLInputElement>('[data-test="edit-filename"]').element.value).toBe('half-typed')
    expect(w.find('[data-test="waveform-player"]').element).toBe(player)
  })

  it('lets ↓ cross to the next page first', async () => {
    recordings = Array.from({ length: 21 }, (_, i) => recording(`n${i + 1}`, `Lesson ${i + 1}`))
    const w = await openApp('/library')
    await w.findAll('[data-test="library-row"]')[19]!.trigger('click')
    let answer = () => {}
    listGate = new Promise((resolve) => { answer = resolve })
    await w.find('[data-test="tags-next"]').trigger('click')
    finish({ updated: 1 })
    await settle()
    expect(listReads).toBe(2)

    answer()
    await settle()
    expect(listReads).toBe(3)
    expect(title(w).element.value).toBe('Lesson 21')
  })
})

describe('the switch in Settings → Library', () => {
  const toggle = (w: VueWrapper) => w.find('section#library [role="switch"]')
  const saveState = (w: VueWrapper) => w.find('[data-test="settings-save-status"]').attributes('data-state')

  it('stands between Previews and Appearance, named and described', async () => {
    const w = await openApp('/settings')
    expect(w.findAll('[data-test="settings"] nav a').map((a) => a.text())).toEqual(['Kapcsolat', 'Alapértékek', 'Előhallgatás', 'Könyvtár', 'Megjelenés'])
    expect(w.findAll('[data-test="settings"] section').map((s) => s.attributes('id'))).toEqual(['connection', 'defaults', 'previews', 'library', 'appearance'])
    const text = (attribute: string) => document.getElementById(toggle(w).attributes(attribute)!)?.textContent?.trim()
    expect(text('aria-labelledby')).toBe('Tagek újrabeolvasása indításkor')
    expect(text('aria-describedby')).toBe('Induláskor ellenőrzi a könyvtár fájljait, és frissíti a kívülről szerkesztett tageket.')
  })

  it('shows the saved state, and saves a change at once', async () => {
    const w = await openApp('/settings')
    expect(toggle(w).attributes('aria-checked')).toBe('true')

    await toggle(w).trigger('click')
    await settle()

    expect(enabled).toBe(false)
    expect(toggle(w).attributes('aria-checked')).toBe('false')
    expect(saveState(w)).toBe('saved')
  })

  it('goes back to the saved state when the change cannot be saved', async () => {
    const w = await openApp('/settings')
    saveFails = true
    await toggle(w).trigger('click')
    await settle()
    expect(toggle(w).attributes('aria-checked')).toBe('true')
    expect(saveState(w)).toBe('error')
  })

  it('saves two quick changes in order, losing neither', async () => {
    let answer = () => {}
    saveGate = new Promise((resolve) => { answer = resolve })
    const w = await openApp('/settings')
    await toggle(w).trigger('click')
    await toggle(w).trigger('click')
    expect(toggle(w).attributes('aria-checked')).toBe('true')
    answer()
    await settle()
    expect(saves).toEqual([false, true])
    expect(enabled).toBe(true)
    expect(toggle(w).attributes('aria-checked')).toBe('true')
  })

  it('cannot be changed while its saved state is unknown, and says why', async () => {
    settingFails = true
    const w = await openApp('/settings')
    expect(toggle(w).attributes('disabled')).toBeDefined()
    expect(w.find('section#library [role="alert"]').text()).toBe('Nem sikerült betölteni a beállítást.')
  })
})
