import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h, reactive } from 'vue'
import { UApp } from '#components'
import AppLayout from '~/layouts/default.vue'
import App from '~/app.vue'
import { useNuxtApp } from '#imports'
import { useGatewayStatus } from '../../app/composables/useGatewayStatus'

// #114: the shell — sidebar navigation, Gateway status dot, quick theme toggle,
// the Library link (#132) and the Settings page (#146) in place of the modal.

const { useColorModeMock } = vi.hoisted(() => ({ useColorModeMock: vi.fn() }))
mockNuxtImport('useColorMode', () => useColorModeMock)
const { useAppVersionMock } = vi.hoisted(() => ({ useAppVersionMock: vi.fn() }))
mockNuxtImport('useAppVersion', () => useAppVersionMock)

registerEndpoint('/api/generations', () => ({ items: [], total: 42, page: 1, pageSize: 1 }))
registerEndpoint('/api/settings/openai-key', () => ({ configured: true, masked: 'sk-…abcd', source: 'app' }))
// #239: the sidebar asks once whether a Gateway address is set.
let baseUrl: { baseUrl?: string; source: 'ui' | 'env' | 'none' }
registerEndpoint('/api/settings/openai-base-url', () => baseUrl)

let colorMode: { preference: string; value: string }

beforeEach(() => {
  colorMode = reactive({ preference: 'system', value: 'light' })
  useColorModeMock.mockReturnValue(colorMode)
  useAppVersionMock.mockReturnValue('0.6.0')
  baseUrl = { baseUrl: 'http://localhost:4000/v1', source: 'env' }
})
afterEach(() => vi.restoreAllMocks())

// app.vue wraps the layout in <UApp> (tooltip provider); mount it the same way.
const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(AppLayout, null, { default: () => 'page content' }) }),
})

async function mountLayout(route?: string) {
  const wrapper = await mountSuspended(Host, { route, attachTo: document.body })
  for (let i = 0; i < 5; i++) await flushPromises()
  return wrapper
}

describe('layout shell (#114)', () => {
  it('renders the page inside the sidebar shell with Generate, Library and Settings', async () => {
    const wrapper = await mountLayout()
    expect(wrapper.find('[data-test="sidebar"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('page content')
    expect(wrapper.find('[data-test="nav-generate"]').text()).toContain('Létrehozás')
    expect(wrapper.find('[data-test="nav-library"]').text()).toContain('Könyvtár')
    expect(wrapper.find('[data-test="nav-settings"]').text()).toContain('Beállítások')
    expect(wrapper.find('[data-test="app-version"]').text()).toBe('v0.6.0')
    wrapper.unmount()
  })

  it('shows the Library recording count and links Library to the Library (#132)', async () => {
    const wrapper = await mountLayout()
    expect(wrapper.find('[data-test="nav-library"]').attributes('href')).toBe('/library')
    expect(wrapper.find('[data-test="nav-library-count"]').text()).toBe('42')
    wrapper.unmount()
  })

  it('marks Library as the current page on /library', async () => {
    const wrapper = await mountLayout('/library')
    expect(wrapper.find('[data-test="nav-library"]').attributes('aria-current')).toBe('page')
    expect(wrapper.find('[data-test="nav-generate"]').attributes('aria-current')).toBeUndefined()
    wrapper.unmount()
  })

  it('links Settings to /settings, marked current there (#146)', async () => {
    const wrapper = await mountLayout('/settings')
    const settings = wrapper.find('[data-test="nav-settings"]')
    expect(settings.attributes('href')).toBe('/settings')
    expect(settings.attributes('aria-current')).toBe('page')
    expect(wrapper.find('[data-test="nav-library"]').attributes('aria-current')).toBeUndefined()
    wrapper.unmount()
  })

  it('does not mark Settings current on another page', async () => {
    const wrapper = await mountLayout('/library')
    expect(wrapper.find('[data-test="nav-settings"]').attributes('aria-current')).toBeUndefined()
    wrapper.unmount()
  })

  it('reflects the last known Gateway state and links to the Connection section of Settings', async () => {
    const wrapper = await mountLayout()
    const gateway = useGatewayStatus()
    const dot = () => wrapper.find('[data-test="gateway-status"]')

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

  it('says no Gateway address is set with a hollow ring, and keeps the grey dot for an unchecked one (#239)', async () => {
    baseUrl = { source: 'none' }
    let wrapper = await mountLayout()
    const dot = () => wrapper.find('[data-test="gateway-status"]')
    expect(dot().attributes('data-state')).toBe('missing')
    expect(dot().attributes('aria-label')).toBe('Nincs átjáró megadva')
    expect(dot().attributes('href')).toBe('/settings#connection')
    expect(dot().find('[data-test="gateway-dot"]').classes()).toContain('border-[1.5px]')
    wrapper.unmount()

    baseUrl = { baseUrl: 'http://localhost:4000/v1', source: 'ui' }
    wrapper = await mountLayout()
    // With an address the checked state shows again: a filled dot, not the ring.
    expect(dot().attributes('data-state')).not.toBe('missing')
    expect(dot().find('[data-test="gateway-dot"]').classes()).not.toContain('border-[1.5px]')
    wrapper.unmount()
  })

  it('offers a one-click light/dark toggle', async () => {
    const wrapper = await mountLayout()
    const toggle = wrapper.find('[data-test="theme-toggle"]')
    expect(toggle.exists()).toBe(true)
    await toggle.trigger('click')
    expect(colorMode.preference).toBe('dark')
    wrapper.unmount()
  })

  it('offers to switch to light while the mode is dark', async () => {
    colorMode.value = 'dark'
    const wrapper = await mountLayout()
    expect(wrapper.find('[data-test="theme-toggle"]').attributes('aria-label')).toBe('Váltás világos módra')
    wrapper.unmount()
  })
})

// pcsontos/issue-tracker#274. The widths, the first paint, the 1024 px limit, the tooltips
// hidden in the open sidebar and the cookie renewed on every page load are CSS and SSR:
// happy-dom has neither, they are checked in a browser and with curl.
describe('collapsible sidebar', () => {
  const COOKIE = 'sidebar-collapsed'
  const clearCookie = () => (document.cookie = `${COOKIE}=; path=/; max-age=0`)
  beforeEach(clearCookie)
  afterEach(clearCookie)

  async function tooltipOf(wrapper: Awaited<ReturnType<typeof mountLayout>>, name: string) {
    const el = wrapper.find(`[data-test="${name}"]`)
    await el.trigger('focus')
    await flushPromises()
    const text = document.body.querySelector('[role="tooltip"]')?.textContent
    await el.trigger('blur')
    await flushPromises()
    return text
  }

  it('is open at first; the button collapses it and opens it again, and keeps the focus', async () => {
    const wrapper = await mountLayout()
    const toggle = () => wrapper.find<HTMLButtonElement>('[data-test="sidebar-toggle"]')
    expect(toggle().attributes('aria-expanded')).toBe('true')
    expect(toggle().attributes('aria-label')).toBe('Oldalsáv összecsukása')
    expect(toggle().text()).toBe('Összecsukás')

    toggle().element.focus()
    await toggle().trigger('click')
    expect(toggle().attributes('aria-expanded')).toBe('false')
    expect(toggle().attributes('aria-label')).toBe('Oldalsáv kinyitása')
    expect(document.activeElement).toBe(toggle().element)

    await toggle().trigger('click')
    expect(toggle().attributes('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(toggle().element)
    wrapper.unmount()
  })

  it('remembers the choice in a cookie, which the server can read', async () => {
    let wrapper = await mountLayout()
    await wrapper.find('[data-test="sidebar-toggle"]').trigger('click')
    await flushPromises()
    expect(document.cookie).toContain(`${COOKIE}=true`)
    wrapper.unmount()

    wrapper = await mountLayout('/settings')
    expect(wrapper.find('[data-test="sidebar-toggle"]').attributes('aria-expanded')).toBe('false')
    wrapper.unmount()
  })

  it('names every collapsed item in a tooltip, with the count where there is one', async () => {
    document.cookie = `${COOKIE}=true; path=/`
    const wrapper = await mountLayout()
    useGatewayStatus().reportGeneration({ ok: true })
    await flushPromises()
    expect(await tooltipOf(wrapper, 'nav-generate')).toBe('Létrehozás')
    expect(await tooltipOf(wrapper, 'nav-library')).toBe('Könyvtár · 42')
    expect(await tooltipOf(wrapper, 'nav-settings')).toBe('Beállítások')
    expect(await tooltipOf(wrapper, 'gateway-status')).toBe('Átjáró csatlakoztatva')
    expect(await tooltipOf(wrapper, 'theme-toggle')).toBe('Váltás sötét módra')
    expect(await tooltipOf(wrapper, 'sidebar-toggle')).toBe('Oldalsáv kinyitása')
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
    const label = () => wrapper.find('[data-test="theme-toggle"]').attributes('aria-label')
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
