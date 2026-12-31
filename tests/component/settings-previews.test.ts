import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody, setResponseStatus } from 'h3'
import SettingsPage from '~/pages/settings.vue'

// pcsontos/issue-tracker#277: Settings → Előhallgatás, tested on the whole page: only the HTTP API is faked.

const { useColorModeMock } = vi.hoisted(() => ({ useColorModeMock: vi.fn() }))
mockNuxtImport('useColorMode', () => useColorModeMock)

let state: { maxDays: number; maxMb: number; deleteGenerated: boolean; count: number; bytes: number }
/** How many Previews the next limit would delete. */
let toDelete = 0
let loadFails = false
let saveFails = false
let firstSaveFails = false
/** When set, the first save waits for it. */
let saveGate: Promise<void> | null = null
/** What was sent, in order. */
let sent: Record<string, unknown>[] = []

registerEndpoint('/api/settings/previews', {
  method: 'GET',
  handler: defineEventHandler((event) => {
    if (loadFails) setResponseStatus(event, 500)
    return loadFails ? {} : state
  }),
})
registerEndpoint('/api/settings/previews', {
  method: 'PUT',
  handler: defineEventHandler(async (event) => {
    const { confirmed, ...limits } = await readBody(event)
    sent.push({ ...limits, ...(confirmed && { confirmed }) })
    if (saveGate && sent.length === 1) await saveGate
    if (saveFails || (firstSaveFails && sent.length === 1)) {
      setResponseStatus(event, 500)
      return {}
    }
    if (toDelete && !confirmed) return { ...state, toDelete }
    state = { ...state, ...limits, count: state.count - toDelete }
    return { ...state, toDelete: 0 }
  }),
})

let wrapper: VueWrapper | undefined
beforeEach(() => {
  useColorModeMock.mockReturnValue({ preference: 'system', value: 'light' })
  state = { maxDays: 0, maxMb: 0, deleteGenerated: false, count: 128, bytes: 412_300_000 }
  toDelete = 0
  loadFails = false
  saveFails = false
  firstSaveFails = false
  saveGate = null
  sent = []
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

async function settle() {
  for (let i = 0; i < 15; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 1))
  }
}
async function openSettings() {
  wrapper = await mountSuspended(SettingsPage, { route: '/settings', attachTo: document.body })
  await settle()
  return wrapper
}
type Name = 'days' | 'mb'
const field = (w: VueWrapper, name: Name) => w.find<HTMLInputElement>(`[data-test="preview-limit-${name}"]`)
async function enter(w: VueWrapper, name: Name, value: string) {
  await field(w, name).setValue(value)
  // As in the browser: Enter saves, and leaving the field afterwards must not do it again.
  await field(w, name).trigger('keydown', { key: 'Enter' })
  await field(w, name).trigger('blur')
  await settle()
}
const saveState = (w: VueWrapper) => w.find('[data-test="settings-save-status"]').attributes('data-state')
const dialog = () => document.body.querySelector('[data-test="confirm-dialog"]')
async function answer(button: 'ok' | 'cancel') {
  document.body.querySelector<HTMLElement>(`[data-test="confirm-${button}"]`)!.click()
  await settle()
}
const textOf = (ids: string | undefined) =>
  (ids ?? '').split(' ').map((id) => document.getElementById(id)?.textContent?.trim()).join(' ')

describe('Settings → Előhallgatás', () => {
  it('shows the limits, what 0 means, and what is stored now', async () => {
    const w = await openSettings()
    const section = w.find('section#previews')
    expect(section.find('h2').text()).toBe('Előhallgatás')
    expect(field(w, 'days').element.value).toBe('0')
    expect(field(w, 'mb').element.value).toBe('0')
    expect(section.text()).toContain('A 0 azt jelenti: soha nem töröl.')
    expect(section.find('[data-test="previews-stored"]').text()).toBe('128 előhallgatás · 412 MB')
  })

  it('shows the size of a few short Previews too', async () => {
    state = { ...state, count: 1, bytes: 34_000 }
    const w = await openSettings()
    expect(w.find('[data-test="previews-stored"]').text()).toBe('1 előhallgatás · 0,03 MB')
  })

  it('names and describes the fields, with their units', async () => {
    const w = await openSettings()
    const label = (name: Name) => w.find(`label[for="${field(w, name).attributes('id')}"]`).text()
    expect(label('days')).toMatch(/^Megőrzési idő\s*\(nap\)$/)
    expect(label('mb')).toMatch(/^Legnagyobb tárhely\s*\(MB\)$/)
    expect(textOf(field(w, 'days').attributes('aria-describedby'))).toBe('A hang elkészültétől számítva.')
  })

  it('saves a limit once, without a question when nothing would be deleted', async () => {
    const w = await openSettings()
    await enter(w, 'days', ' 015 ')
    expect(sent).toEqual([{ maxDays: 15 }])
    expect(field(w, 'days').element.value).toBe('15')
    expect(dialog()).toBeNull()
    expect(saveState(w)).toBe('saved')

    await enter(w, 'mb', '500')
    expect(sent.slice(1)).toEqual([{ maxMb: 500 }])
  })

  it.each(['', '-5', '1.5', '1,5', 'x'])('refuses "%s" at the field, without saving it', async (value) => {
    const w = await openSettings()
    await enter(w, 'days', value)
    expect(sent).toEqual([])
    expect(field(w, 'days').element.value).toBe(value)
    expect(field(w, 'days').attributes('aria-invalid')).toBe('true')
    expect(textOf(field(w, 'days').attributes('aria-describedby'))).toContain('Egész számot adj meg, 0 vagy nagyobb.')
    expect(field(w, 'mb').attributes('aria-invalid')).not.toBe('true')

    await enter(w, 'days', '0')
    expect(w.find('section#previews [role="alert"]').exists()).toBe(false)
  })

  it('asks before deleting, then saves and shows what is left', async () => {
    toDelete = 40
    const w = await openSettings()
    await enter(w, 'days', '15')
    expect(dialog()?.textContent).toContain('40 előhallgatás törlődik. Folytatod?')
    expect(state.maxDays).toBe(0)

    await answer('ok')
    expect(sent).toEqual([{ maxDays: 15 }, { maxDays: 15, confirmed: true }])
    expect(field(w, 'days').element.value).toBe('15')
    expect(w.find('[data-test="previews-stored"]').text()).toMatch(/^88 előhallgatás/)
  })

  it('puts the old value back when the user refuses, and does not ask again', async () => {
    toDelete = 40
    state = { ...state, maxMb: 500 }
    const w = await openSettings()
    await enter(w, 'mb', '1')
    await answer('cancel')
    expect(sent).toEqual([{ maxMb: 1 }])
    expect(field(w, 'mb').element.value).toBe('500')
    expect(dialog()).toBeNull()
  })

  it('asks for the second field only after the first one is answered', async () => {
    toDelete = 40
    let release = () => {}
    saveGate = new Promise((resolve) => { release = resolve })
    const w = await openSettings()
    await enter(w, 'days', '15')
    await enter(w, 'mb', '1')
    release()
    await settle()
    expect(sent).toEqual([{ maxDays: 15 }])
    await answer('cancel')
    expect(sent).toEqual([{ maxDays: 15 }, { maxMb: 1 }])
    expect(dialog()).not.toBeNull()
    await answer('cancel')
    expect([field(w, 'days').element.value, field(w, 'mb').element.value]).toEqual(['0', '0'])
  })

  it('goes back to the saved limit when the change cannot be saved', async () => {
    const w = await openSettings()
    saveFails = true
    await enter(w, 'days', '15')
    expect(field(w, 'days').element.value).toBe('0')
    expect(saveState(w)).toBe('error')
  })

  it('shows what is left when the deletion fails halfway', async () => {
    toDelete = 40
    const w = await openSettings()
    await enter(w, 'days', '15')
    saveFails = true
    state = { ...state, count: 126 }
    await answer('ok')
    expect(field(w, 'days').element.value).toBe('0')
    expect(w.find('[data-test="previews-stored"]').text()).toMatch(/^126 előhallgatás/)
  })

  it('cannot be changed while the saved limits are unknown, and says why', async () => {
    loadFails = true
    const w = await openSettings()
    expect(field(w, 'days').attributes('disabled')).toBeDefined()
    expect(w.find('section#previews [role="alert"]').text()).toBe('Nem sikerült betölteni a beállítást.')
    expect(w.find('[data-test="previews-stored"]').exists()).toBe(false)
  })

  // pcsontos/issue-tracker#278
  describe('the switch "delete after generating"', () => {
    const toggle = (w: VueWrapper) => w.find('section#previews [role="switch"]')
    async function press(w: VueWrapper) {
      await toggle(w).trigger('click')
      await settle()
    }

    it('is off by default, named and described, and saves at once', async () => {
      const w = await openSettings()
      expect(toggle(w).attributes('aria-checked')).toBe('false')
      expect(textOf(toggle(w).attributes('aria-labelledby'))).toBe('Generálás után törlődjön az előhallgatás')
      expect(textOf(toggle(w).attributes('aria-describedby'))).toBe('Csak azoké a tételeké, amelyekből felvétel készült.')
      await press(w)
      expect(sent).toEqual([{ deleteGenerated: true }])
      expect(toggle(w).attributes('aria-checked')).toBe('true')
      expect(saveState(w)).toBe('saved')
    })

    it('shows the saved state, and goes back to it when the change cannot be saved', async () => {
      state = { ...state, deleteGenerated: true }
      const w = await openSettings()
      expect(toggle(w).attributes('aria-checked')).toBe('true')
      saveFails = true
      await press(w)
      expect(sent).toEqual([{ deleteGenerated: false }])
      expect(toggle(w).attributes('aria-checked')).toBe('true')
      expect(saveState(w)).toBe('error')
    })

    it('shows what is saved after quick changes, also when the first one fails', async () => {
      firstSaveFails = true
      let release = () => {}
      saveGate = new Promise((resolve) => { release = resolve })
      const w = await openSettings()
      for (let i = 0; i < 3; i++) await press(w)
      release()
      await settle()
      expect(sent.map(({ deleteGenerated }) => deleteGenerated)).toEqual([true, false, true])
      expect(state.deleteGenerated).toBe(true)
      expect(toggle(w).attributes('aria-checked')).toBe('true')
    })

    it('cannot be changed while its saved state is unknown', async () => {
      loadFails = true
      const w = await openSettings()
      expect(toggle(w).attributes('disabled')).toBeDefined()
    })
  })
})
