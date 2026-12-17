import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { reactive } from 'vue'
import V2Layout from '~/layouts/default.vue'
import App from '~/app.vue'
import { useNuxtApp } from '#imports'
import { useGatewayStatus } from '../../app/composables/useGatewayStatus'

// #114: the v2 shell — sidebar navigation, Gateway status dot, quick theme toggle,
// the v2 Library link (#132) and the v2 Settings page (#146) in place of the modal.

const { useColorModeMock } = vi.hoisted(() => ({ useColorModeMock: vi.fn() }))
mockNuxtImport('useColorMode', () => useColorModeMock)
const { useAppVersionMock } = vi.hoisted(() => ({ useAppVersionMock: vi.fn() }))
mockNuxtImport('useAppVersion', () => useAppVersionMock)

registerEndpoint('/api/generations', () => ({ items: [], total: 42, page: 1, pageSize: 1 }))
registerEndpoint('/api/settings/openai-key', () => ({ configured: true, masked: 'sk-…abcd', source: 'app' }))

let colorMode: { preference: string; value: string }

beforeEach(() => {
  colorMode = reactive({ preference: 'system', value: 'light' })
  useColorModeMock.mockReturnValue(colorMode)
  useAppVersionMock.mockReturnValue('0.6.0')
})
afterEach(() => vi.restoreAllMocks())

async function mountLayout(route?: string) {
  const wrapper = await mountSuspended(V2Layout, { route, slots: { default: () => 'page content' } })
  for (let i = 0; i < 5; i++) await flushPromises()
  return wrapper
}

describe('v2 layout shell (#114)', () => {
  it('renders the page inside the sidebar shell with Generate, Library and Settings', async () => {
    const wrapper = await mountLayout()
    expect(wrapper.find('[data-test="v2-sidebar"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('page content')
    expect(wrapper.find('[data-test="v2-nav-generate"]').text()).toContain('Létrehozás')
    expect(wrapper.find('[data-test="v2-nav-library"]').text()).toContain('Könyvtár')
    expect(wrapper.find('[data-test="v2-nav-settings"]').text()).toContain('Beállítások')
    expect(wrapper.find('[data-test="app-version"]').text()).toBe('v0.6.0')
    wrapper.unmount()
  })

  it('shows the Library recording count and links Library to the v2 Library (#132)', async () => {
    const wrapper = await mountLayout()
    expect(wrapper.find('[data-test="v2-nav-library"]').attributes('href')).toBe('/library')
    expect(wrapper.find('[data-test="v2-nav-library-count"]').text()).toBe('42')
    wrapper.unmount()
  })

  it('marks Library as the current page on /library', async () => {
    const wrapper = await mountLayout('/library')
    expect(wrapper.find('[data-test="v2-nav-library"]').attributes('aria-current')).toBe('page')
    expect(wrapper.find('[data-test="v2-nav-generate"]').attributes('aria-current')).toBeUndefined()
    wrapper.unmount()
  })

  it('links Settings to /settings, marked current there, and no longer mounts the old modal (#146)', async () => {
    const wrapper = await mountLayout('/settings')
    const settings = wrapper.find('[data-test="v2-nav-settings"]')
    expect(settings.attributes('href')).toBe('/settings')
    expect(settings.attributes('aria-current')).toBe('page')
    expect(wrapper.find('[data-test="v2-nav-library"]').attributes('aria-current')).toBeUndefined()
    expect(wrapper.findComponent({ name: 'SettingsModal' }).exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not mark Settings current on another v2 page', async () => {
    const wrapper = await mountLayout('/library')
    expect(wrapper.find('[data-test="v2-nav-settings"]').attributes('aria-current')).toBeUndefined()
    wrapper.unmount()
  })

  it('reflects the last known Gateway state and links to the Connection section of Settings', async () => {
    const wrapper = await mountLayout()
    const gateway = useGatewayStatus()
    const dot = () => wrapper.find('[data-test="v2-gateway-status"]')

    gateway.reportTest(false)
    await flushPromises()
    expect(dot().attributes('data-state')).toBe('error')
    expect(dot().attributes('aria-label')).toBe('Átjáró nem elérhető')

    gateway.reportGeneration({ ok: true })
    await flushPromises()
    expect(dot().attributes('data-state')).toBe('ok')
    expect(dot().attributes('aria-label')).toBe('Átjáró csatlakoztatva')

    expect(dot().attributes('href')).toBe('/settings#connection')
    wrapper.unmount()
  })

  it('offers a one-click light/dark toggle', async () => {
    const wrapper = await mountLayout()
    const toggle = wrapper.find('[data-test="v2-theme-toggle"]')
    expect(toggle.exists()).toBe(true)
    await toggle.trigger('click')
    expect(colorMode.preference).toBe('dark')
    wrapper.unmount()
  })

  it('offers to switch to light while the mode is dark', async () => {
    colorMode.value = 'dark'
    const wrapper = await mountLayout()
    expect(wrapper.find('[data-test="v2-theme-toggle"]').attributes('aria-label')).toBe('Váltás világos módra')
    wrapper.unmount()
  })
})

// Nuxt UI's own strings follow the interface language (#152; the label was English, #114).
describe('Nuxt UI strings in the interface language', () => {
  // setLocale / locales are not typed in this repo (vue-i18n is not hoisted); cast only these.
  const i18n = () => useNuxtApp().$i18n as unknown as { setLocale: (code: string) => Promise<void> }
  // The locale catalogs load lazily: switch once each way first, or the switch flakes.
  beforeAll(async () => {
    await i18n().setLocale('en')
    await i18n().setLocale('hu')
  })

  async function waitFor(check: () => boolean) {
    for (let i = 0; i < 50 && !check(); i++) {
      await flushPromises()
      await new Promise((r) => setTimeout(r, 5))
    }
  }

  it('names the theme toggle in the interface language', async () => {
    const wrapper = await mountSuspended(App, { route: '/settings' })
    const label = () => wrapper.find('[data-test="v2-theme-toggle"]').attributes('aria-label')
    try {
      await waitFor(() => label() === 'Váltás sötét módra')
      expect(label()).toBe('Váltás sötét módra')

      await i18n().setLocale('en')
      await waitFor(() => label() === 'Switch to dark mode')
      expect(label()).toBe('Switch to dark mode')
    } finally {
      await i18n().setLocale('hu')
      wrapper.unmount()
    }
  })

  it('gives Nuxt UI controls their labels in the interface language', async () => {
    const wrapper = await mountSuspended(App, { route: '/generate' })
    // The "Number from" stepper's + button is named by Nuxt UI itself.
    const increment = () =>
      wrapper.find('[data-test="start-track-input"]').element.parentElement?.querySelector('button[aria-label]')?.getAttribute('aria-label')
    try {
      await waitFor(() => increment() === 'Növel')
      expect(increment()).toBe('Növel')

      await i18n().setLocale('en')
      await waitFor(() => increment() === 'Increment')
      expect(increment()).toBe('Increment')
    } finally {
      await i18n().setLocale('hu')
      wrapper.unmount()
    }
  })
})
