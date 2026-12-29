import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineEventHandler, getMethod, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'
import { UApp } from '#components'
import SettingsPage from '~/pages/settings.vue'
import AppSidebar from '~/components/common/AppSidebar.vue'
import { useGatewayStatus } from '../../app/composables/useGatewayStatus'

// #147: the Connection section of Settings (Paper "Kapcsolat" card) — API key,
// Gateway URL and the connection status line, all saving without a Save button.
// Tested at the page seam (#113), faking only the HTTP API.

interface KeyStatus {
  configured: boolean
  masked?: string
  source: 'ui' | 'env' | 'none'
  secretConfigured: boolean
}
interface BaseUrlStatus {
  baseUrl?: string
  source: 'ui' | 'env' | 'none'
}

const UI_KEY: KeyStatus = { configured: true, masked: 'sk-••••a3F9', source: 'ui', secretConfigured: true }

let keyStatus: KeyStatus
let baseUrlStatus: BaseUrlStatus
let keyPuts: string[]
let keyDeletes: number
let keyPutFails: boolean
let keyPutAttempts: number
let urlGetFails: boolean
let urlPuts: string[]
let urlDeletes: number
let urlAfterDelete: BaseUrlStatus
let testResponse: { ok: true } | { ok: false; code: string }
let calls: string[]

registerEndpoint(
  '/api/settings/openai-key/test',
  defineEventHandler(async (event) => {
    calls.push(`test ${JSON.stringify((await readBody(event)) ?? {})}`)
    return testResponse
  }),
)

registerEndpoint(
  '/api/settings/openai-base-url',
  defineEventHandler(async (event) => {
    const method = getMethod(event)
    if (method === 'PUT') {
      const body = await readBody<{ baseUrl: string }>(event)
      // Slow enough that a Retest clicked during it would overtake an unawaited save.
      await new Promise((resolve) => setTimeout(resolve, 20))
      calls.push('url put')
      urlPuts.push(body.baseUrl)
      baseUrlStatus = { baseUrl: body.baseUrl.replace(/\/$/, ''), source: 'ui' }
    } else if (method === 'DELETE') {
      urlDeletes++
      baseUrlStatus = urlAfterDelete
    } else if (urlGetFails) {
      event.node.res.statusCode = 500
      return { error: { code: 'INTERNAL', message: 'boom' } }
    }
    return baseUrlStatus
  }),
)

registerEndpoint(
  '/api/settings/openai-key',
  defineEventHandler(async (event) => {
    const method = getMethod(event)
    if (method === 'PUT') {
      const body = await readBody<{ key: string }>(event)
      keyPutAttempts++
      await new Promise((resolve) => setTimeout(resolve, 20))
      if (keyPutFails) {
        event.node.res.statusCode = 500
        return { error: { code: 'INTERNAL', message: 'boom' } }
      }
      keyPuts.push(body.key)
      keyStatus = { configured: true, masked: `sk-••••${body.key.slice(-4)}`, source: 'ui', secretConfigured: true }
    } else if (method === 'DELETE') {
      keyDeletes++
      keyStatus = { configured: false, source: 'none', secretConfigured: true }
    }
    return keyStatus
  }),
)

function reset() {
  keyStatus = { ...UI_KEY }
  baseUrlStatus = { baseUrl: 'http://localhost:4000/v1', source: 'env' }
  keyPuts = []
  keyDeletes = 0
  keyPutFails = false
  keyPutAttempts = 0
  urlGetFails = false
  urlPuts = []
  urlDeletes = 0
  urlAfterDelete = { baseUrl: 'http://localhost:4000/v1', source: 'env' }
  testResponse = { ok: true }
  calls = []
}
reset()

afterEach(() => {
  reset()
  vi.useRealTimers()
})

async function settle() {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await nextTick()
  }
}

async function waitFor(check: () => boolean, tries = 50) {
  for (let i = 0; i < tries; i++) {
    await settle()
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

async function mountPage() {
  const wrapper = await mountSuspended(SettingsPage, { route: '/settings' })
  await waitFor(() => wrapper.find('[data-test="key-status"]').text() !== '')
  return wrapper
}

const section = (w: VueWrapper) => w.find('section#connection')
const saveState = (w: VueWrapper) => w.find('[data-test="settings-save-status"]').attributes('data-state')

describe('Settings — Connection (#147)', () => {
  it('shows the masked key and its source', async () => {
    const wrapper = await mountPage()
    const status = section(wrapper).find('[data-test="key-status"]')
    expect(status.text()).toContain('sk-••••a3F9')
    expect(section(wrapper).find('[data-test="key-source"]').text()).toBe('alkalmazásban beállítva')
    wrapper.unmount()
  })

  it('replaces the key without a Save button: Enter saves, the mask, source and indicator update', async () => {
    const wrapper = await mountPage()
    await section(wrapper).find('[data-test="key-replace"]').trigger('click')
    await settle()
    const input = section(wrapper).find('[data-test="key-input"]')
    expect(input.attributes('type')).toBe('password')
    await input.setValue('sk-new-key-WXYZ')
    await input.trigger('keydown', { key: 'Enter' })
    await waitFor(() => keyPuts.length === 1 && saveState(wrapper) === 'saved')

    expect(keyPuts).toEqual(['sk-new-key-WXYZ'])
    expect(section(wrapper).find('[data-test="key-input"]').exists()).toBe(false)
    expect(section(wrapper).find('[data-test="key-status"]').text()).toContain('sk-••••WXYZ')
    expect(saveState(wrapper)).toBe('saved')
    wrapper.unmount()
  })

  it('keeps the input open with a field error when the key cannot be saved', async () => {
    keyPutFails = true
    const wrapper = await mountPage()
    await section(wrapper).find('[data-test="key-replace"]').trigger('click')
    await settle()
    const input = section(wrapper).find('[data-test="key-input"]')
    await input.setValue('sk-bad')
    await input.trigger('blur')
    await waitFor(() => saveState(wrapper) === 'error')

    expect(saveState(wrapper)).toBe('error')
    expect(section(wrapper).find('[data-test="key-input"]').exists()).toBe(true)
    expect(section(wrapper).find('[role="alert"]').text()).toBe('Nem sikerült menteni a kulcsot. Próbáld újra.')

    // Leaving the field again with the same rejected key does not send it again.
    await input.trigger('blur')
    await settle()
    expect(keyPutAttempts).toBe(1)
    wrapper.unmount()
  })

  it('removes the key only after the confirm dialog; cancelling keeps it', async () => {
    const wrapper = await mountPage()
    const dialog = () => document.body.querySelector('[data-test="confirm-dialog"]')
    const dialogButton = (name: string) =>
      wrapper.findAllComponents({ name: 'UButton' }).find((b) => b.attributes('data-test') === name)!

    await section(wrapper).find('[data-test="key-clear"]').trigger('click')
    await settle()
    expect(dialog()?.textContent).toContain('Eltávolítod az API-kulcsot?')
    await dialogButton('confirm-cancel').trigger('click')
    await settle()
    expect(keyDeletes).toBe(0)
    expect(section(wrapper).find('[data-test="key-status"]').text()).toContain('sk-••••a3F9')

    await section(wrapper).find('[data-test="key-clear"]').trigger('click')
    await settle()
    await dialogButton('confirm-ok').trigger('click')
    await waitFor(() => keyDeletes === 1 && saveState(wrapper) === 'saved')

    expect(keyDeletes).toBe(1)
    expect(section(wrapper).find('[data-test="key-status"]').text()).toBe('Nincs kulcs beállítva')
    expect(section(wrapper).find('[data-test="key-replace"]').text()).toBe('Megadás')
    expect(section(wrapper).find('[data-test="key-clear"]').exists()).toBe(false)
    expect(saveState(wrapper)).toBe('saved')
    wrapper.unmount()
  })

  it('does not offer Remove for a key from the environment', async () => {
    keyStatus = { configured: true, masked: 'sk-••••ENV1', source: 'env', secretConfigured: true }
    const wrapper = await mountPage()
    expect(section(wrapper).find('[data-test="key-source"]').text()).toBe('környezetből')
    expect(section(wrapper).find('[data-test="key-clear"]').exists()).toBe(false)
    expect(section(wrapper).find('[data-test="key-replace"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('says so and disables Replace when key storage is disabled', async () => {
    keyStatus = { configured: true, masked: 'sk-••••ENV1', source: 'env', secretConfigured: false }
    const wrapper = await mountPage()
    expect(section(wrapper).find('[data-test="key-storage-disabled"]').text()).toContain('NUXT_APP_SECRET')
    expect(section(wrapper).find('[data-test="key-replace"]').attributes('disabled')).toBeDefined()
    expect(section(wrapper).find('[data-test="key-clear"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('saves a new Gateway URL on blur and on Enter, and shows its source', async () => {
    const wrapper = await mountPage()
    const input = () => section(wrapper).find('[data-test="base-url-input"]')
    const source = () => section(wrapper).find('[data-test="base-url-status"]')
    expect((input().element as HTMLInputElement).value).toBe('http://localhost:4000/v1')
    expect(source().text()).toBe('környezetből')

    await input().setValue('http://gateway.lan:4000/v1/')
    await input().trigger('blur')
    await waitFor(() => urlPuts.length === 1 && saveState(wrapper) === 'saved')
    expect(urlPuts).toEqual(['http://gateway.lan:4000/v1/'])
    expect((input().element as HTMLInputElement).value).toBe('http://gateway.lan:4000/v1')
    expect(source().text()).toBe('alkalmazásban beállítva')
    expect(saveState(wrapper)).toBe('saved')

    await input().setValue('http://other:4000/v1')
    await input().trigger('keydown', { key: 'Enter' })
    await waitFor(() => urlPuts.length === 2)
    expect(urlPuts[1]).toBe('http://other:4000/v1')

    // Leaving an unchanged URL saves nothing.
    await input().trigger('blur')
    await settle()
    expect(urlPuts).toHaveLength(2)
    wrapper.unmount()
  })

  it('clears the app setting when the Gateway URL is emptied', async () => {
    baseUrlStatus = { baseUrl: 'http://gateway.lan:4000/v1', source: 'ui' }
    const wrapper = await mountPage()
    const input = () => section(wrapper).find('[data-test="base-url-input"]')
    await input().setValue('')
    await input().trigger('blur')
    await waitFor(() => urlDeletes === 1 && saveState(wrapper) === 'saved')

    expect(urlDeletes).toBe(1)
    expect(urlPuts).toEqual([])
    expect((input().element as HTMLInputElement).value).toBe('http://localhost:4000/v1')
    expect(section(wrapper).find('[data-test="base-url-status"]').text()).toBe('környezetből')
    wrapper.unmount()
  })

  it('shows a field-level error for an invalid Gateway URL and saves nothing', async () => {
    const wrapper = await mountPage()
    const input = () => section(wrapper).find('[data-test="base-url-input"]')
    await input().setValue('localhost:4000')
    await input().trigger('blur')
    await settle()

    expect(urlPuts).toEqual([])
    expect(urlDeletes).toBe(0)
    expect(section(wrapper).find('[data-test="base-url-error"]').text()).toBe('Adj meg egy abszolút http:// vagy https:// URL-t.')
    expect(input().attributes('aria-invalid')).toBe('true')
    expect(saveState(wrapper)).toBe('idle')
    wrapper.unmount()
  })

  // The Gateway status is module state shared by the whole file: this test must run
  // before any other in this file reports a test or a generation.
  it('reads "Not checked yet" before any test or generation, and never tests on its own', async () => {
    const wrapper = await mountPage()
    expect(section(wrapper).find('[data-test="connection-status"]').text()).toBe('Még nincs ellenőrizve')
    expect(section(wrapper).find('[data-test="connection-status"]').attributes('data-state')).toBe('unknown')
    expect(calls).toEqual([])
    wrapper.unmount()
  })

  it('Retest updates the status line, its age and the sidebar Gateway dot', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date('2026-12-16T10:00:00Z'))
    const wrapper = await mountPage()
    // app.vue wraps everything in <UApp> (tooltip provider); mount the sidebar the same way.
    const sidebar = await mountSuspended(
      defineComponent({ setup: () => () => h(UApp, null, { default: () => h(AppSidebar) }) }),
      { route: '/settings' },
    )
    await settle()
    const line = () => section(wrapper).find('[data-test="connection-status"]')

    await section(wrapper).find('[data-test="key-test"]').trigger('click')
    await waitFor(() => line().attributes('data-state') === 'ok')
    expect(calls).toEqual(['test {}'])
    expect(line().text()).toBe('A kapcsolat működik · ellenőrizve most')
    expect(sidebar.find('[data-test="gateway-status"]').attributes('data-state')).toBe('ok')

    vi.advanceTimersByTime(2 * 60_000)
    await settle()
    expect(line().text()).toBe('A kapcsolat működik · ellenőrizve 2 perce')

    testResponse = { ok: false, code: 'UNAUTHORIZED' }
    await section(wrapper).find('[data-test="key-test"]').trigger('click')
    await waitFor(() => line().attributes('data-state') === 'error')
    expect(line().text()).toBe(
      'Az API-kulcsot elutasították. Ellenőrizd a kulcsot és hogy ehhez az átjáróhoz érvényes-e. · ellenőrizve most',
    )
    expect(sidebar.find('[data-test="gateway-status"]').attributes('data-state')).toBe('error')
    sidebar.unmount()
    wrapper.unmount()
  })

  it('shows the reason of a failed generation in the Gateway terms of a test', async () => {
    const wrapper = await mountPage()
    useGatewayStatus().reportGeneration({ ok: false, code: 'PROVIDER_UNAVAILABLE' })
    await settle()
    expect(section(wrapper).find('[data-test="connection-status"]').text()).toBe(
      'A beszédszolgáltatás nem elérhető. Ellenőrizd az alap URL-t és hogy az átjáró fut-e. · ellenőrizve most',
    )
    wrapper.unmount()
  })

  it('Retest waits for a Gateway URL save the click has just started', async () => {
    const wrapper = await mountPage()
    const input = section(wrapper).find('[data-test="base-url-input"]')
    await input.setValue('http://gateway.lan:4000/v1')
    await input.trigger('blur')
    await section(wrapper).find('[data-test="key-test"]').trigger('click')
    await waitFor(() => calls.length === 2)
    expect(calls).toEqual(['url put', 'test {}'])
    wrapper.unmount()
  })

  it('saves the key and the Gateway URL side by side: neither save blocks the other field', async () => {
    const wrapper = await mountPage()
    await section(wrapper).find('[data-test="key-replace"]').trigger('click')
    await settle()
    const key = section(wrapper).find('[data-test="key-input"]')
    await key.setValue('sk-side-1234')
    await key.trigger('blur')
    // The key save is still running while the user moves on to the URL.
    const url = section(wrapper).find('[data-test="base-url-input"]')
    expect(url.attributes('disabled')).toBeUndefined()
    await url.setValue('http://gateway.lan:4000/v1')
    await url.trigger('blur')
    await waitFor(() => keyPuts.length === 1 && urlPuts.length === 1 && saveState(wrapper) === 'saved')

    expect(keyPuts).toEqual(['sk-side-1234'])
    expect(urlPuts).toEqual(['http://gateway.lan:4000/v1'])
    wrapper.unmount()
  })

  it('shows no source for a Gateway URL that could not be loaded', async () => {
    urlGetFails = true
    const wrapper = await mountPage()
    expect(section(wrapper).find('[data-test="base-url-status"]').exists()).toBe(false)
    expect(section(wrapper).find('[data-test="base-url-error"]').text()).toBe('Nem sikerült betölteni az alap URL-t.')
    wrapper.unmount()
  })
})

// #239 (Paper "Átjáró kötelező (#226)" › 5 and 6): the address is required.
describe('Settings — Connection, Gateway address required (#239)', () => {
  const field = (w: VueWrapper) => ({
    input: section(w).find('[data-test="base-url-input"]'),
    source: section(w).find('[data-test="base-url-status"]'),
    help: section(w).find('[data-test="base-url-help"]'),
    error: section(w).find('[data-test="base-url-error"]'),
  })

  it('marks an empty address as required, says so on the status line and offers no Retest', async () => {
    baseUrlStatus = { source: 'none' }
    const wrapper = await mountPage()
    const f = field(wrapper)
    expect(f.source.text()).toBe('kötelező')
    expect(f.help.text()).toBe('OpenAI-kompatibilis átjáró, például a LiteLLM címe, /v1 végződéssel.')
    expect(f.error.exists()).toBe(false)
    const line = section(wrapper).find('[data-test="connection-status"]')
    expect(line.attributes('data-state')).toBe('missing')
    expect(line.text()).toBe('Nincs átjáró megadva')
    expect(section(wrapper).find('[data-test="key-test"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('shows the required error right after the saved address is cleared', async () => {
    baseUrlStatus = { baseUrl: 'http://gateway.lan:4000/v1', source: 'ui' }
    urlAfterDelete = { source: 'none' }
    const wrapper = await mountPage()
    await field(wrapper).input.setValue('')
    await field(wrapper).input.trigger('blur')
    await waitFor(() => urlDeletes === 1 && saveState(wrapper) === 'saved')

    const f = field(wrapper)
    expect(f.error.text()).toBe('Add meg az átjáró címét. Nélküle nem lehet generálni.')
    expect(f.input.attributes('aria-invalid')).toBe('true')
    expect(f.help.exists()).toBe(false)
    expect(f.source.text()).toBe('kötelező')
    expect(section(wrapper).find('[data-test="connection-status"]').attributes('data-state')).toBe('missing')
    wrapper.unmount()
  })

  it('keeps the present look for an address from the environment', async () => {
    const wrapper = await mountPage()
    const f = field(wrapper)
    expect(f.source.text()).toBe('környezetből')
    expect(f.help.exists()).toBe(false)
    expect(f.error.exists()).toBe(false)
    expect(section(wrapper).find('[data-test="connection-status"]').attributes('data-state')).not.toBe('missing')
    expect(section(wrapper).find('[data-test="key-test"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
})
