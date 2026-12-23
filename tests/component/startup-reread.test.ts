import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody, setResponseStatus } from 'h3'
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
let listFails = false
/** When set, the Library's list waits for it. */
let listGate: Promise<void> | null = null
/** Ends the run that is going on. */
let finish: (result: { updated: number } | 'error') => void
let enabled = true
let saveFails = false

registerEndpoint('/api/generations', defineEventHandler(async (event) => {
  // The sidebar reads its count from the same endpoint, one row at a time.
  if (!event.path.includes('pageSize=1&') && !event.path.endsWith('pageSize=1')) {
    listReads++
    if (listGate) await listGate
    if (listFails) {
      setResponseStatus(event, 500)
      return {}
    }
  }
  return { generations: recordings, total: recordings.length, page: 1, pageSize: 20 }
}))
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
registerEndpoint('/api/settings/startup-reread', { method: 'GET', handler: () => ({ enabled }) })
registerEndpoint('/api/settings/startup-reread', {
  method: 'PUT',
  handler: defineEventHandler(async (event) => {
    if (saveFails) {
      setResponseStatus(event, 500)
      return {}
    }
    enabled = (await readBody(event)).enabled
    return { enabled }
  }),
})

let wrapper: VueWrapper | undefined
beforeEach(() => {
  useColorModeMock.mockReturnValue({ preference: 'system', value: 'light' })
  recordings = [recording('r1', 'One'), recording('r2', 'Two')]
  runs = 0
  listReads = 0
  listFails = false
  listGate = null
  enabled = true
  saveFails = false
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
    const w = await openApp('/library')
    listFails = true
    finish({ updated: 1 })
    await settle()
    expect(listReads).toBeGreaterThan(1)
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(2)
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
  })
})

describe('the switch in Settings → Library', () => {
  const toggle = (w: VueWrapper) => w.find('section#library [role="switch"]')
  const saveState = (w: VueWrapper) => w.find('[data-test="settings-save-status"]').attributes('data-state')

  it('stands between Defaults and Appearance, named and described', async () => {
    const w = await openApp('/settings')
    expect(w.findAll('[data-test="settings"] nav a').map((a) => a.text())).toEqual(['Kapcsolat', 'Alapértékek', 'Könyvtár', 'Megjelenés'])
    expect(w.findAll('[data-test="settings"] section').map((s) => s.attributes('id'))).toEqual(['connection', 'defaults', 'library', 'appearance'])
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
})
