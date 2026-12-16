import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { nextTick, reactive } from 'vue'
import { useNuxtApp, useRouter } from '#imports'
import V2SettingsPage from '~/pages/v2/settings.vue'

// #146: the v2 Settings tracer bullet — /v2/settings with the section nav, the
// "Saved automatically" indicator and the Appearance section, tested at the page seam
// (#113). Color mode is the mocked useColorMode (its real plugin needs a browser helper
// the test runtime lacks); the language goes through the real i18n.

const { useColorModeMock } = vi.hoisted(() => ({ useColorModeMock: vi.fn() }))
mockNuxtImport('useColorMode', () => useColorModeMock)

let colorMode: { preference: string; value: string }

// Warm the en catalog once: its lazy import is what makes locale switches flaky.
beforeAll(async () => {
  const i18n = useNuxtApp().$i18n
  await i18n.setLocale('en')
  await i18n.setLocale('hu')
})

async function resetLocale() {
  await useNuxtApp().$i18n.setLocale('hu')
  document.cookie = 'locale=; path=/; max-age=0'
}

beforeEach(async () => {
  colorMode = reactive({ preference: 'system', value: 'light' })
  useColorModeMock.mockReturnValue(colorMode)
  await resetLocale()
})
// happy-dom has no scrollIntoView: record the sections brought into view, and put the
// prototype back as it was afterwards.
const hadScrollIntoView = 'scrollIntoView' in Element.prototype
function recordScrolls(): string[] {
  const scrolled: string[] = []
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id)
  }
  return scrolled
}
const originalScrollIntoView = Element.prototype.scrollIntoView

afterEach(async () => {
  vi.restoreAllMocks()
  if (hadScrollIntoView) Element.prototype.scrollIntoView = originalScrollIntoView
  else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  await resetLocale()
})

async function settle() {
  for (let i = 0; i < 5; i++) {
    await flushPromises()
    await nextTick()
  }
}

async function mountPage(route = '/v2/settings') {
  const wrapper = await mountSuspended(V2SettingsPage, { route })
  await settle()
  return wrapper
}

async function waitFor(check: () => boolean, tries = 50) {
  for (let i = 0; i < tries; i++) {
    await settle()
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const navItem = (w: VueWrapper, id: string) => w.find(`[data-test="v2-settings-nav-${id}"]`)

describe('v2 Settings page (#146)', () => {
  it('shows the header, the section nav and the Appearance section', async () => {
    const wrapper = await mountPage()

    expect(wrapper.find('[data-test="v2-settings-eyebrow"]').text()).toBe('Alkalmazás')
    expect(wrapper.find('h1').text()).toBe('Beállítások')

    expect(navItem(wrapper, 'connection').text()).toBe('Kapcsolat')
    expect(navItem(wrapper, 'defaults').text()).toBe('Alapértékek')
    expect(navItem(wrapper, 'appearance').text()).toBe('Megjelenés')

    for (const id of ['connection', 'defaults', 'appearance']) {
      expect(wrapper.find(`section#${id}`).exists()).toBe(true)
    }
    const appearance = wrapper.find('section#appearance')
    expect(appearance.find('[data-test="theme-light"]').text()).toBe('Világos')
    expect(appearance.find('[data-test="theme-dark"]').text()).toBe('Sötét')
    expect(appearance.find('[data-test="theme-system"]').attributes('aria-pressed')).toBe('true')
    expect(appearance.find('[data-test="lang-en"]').text()).toBe('English')
    expect(appearance.find('[data-test="lang-hu"]').attributes('aria-pressed')).toBe('true')

    expect(wrapper.find('[data-test="v2-settings-save-status"]').text()).toContain('Automatikusan mentve')
    wrapper.unmount()
  })

  it('scrolls to a section when its nav item is clicked and marks it current', async () => {
    const scrolled = recordScrolls()
    const wrapper = await mountPage()
    expect(navItem(wrapper, 'connection').attributes('aria-current')).toBe('location')
    expect(navItem(wrapper, 'appearance').attributes('aria-current')).toBeUndefined()

    await navItem(wrapper, 'appearance').trigger('click')
    await waitFor(() => scrolled.includes('appearance'))

    expect(scrolled).toContain('appearance')
    expect(navItem(wrapper, 'appearance').attributes('aria-current')).toBe('location')
    expect(navItem(wrapper, 'connection').attributes('aria-current')).toBeUndefined()
    wrapper.unmount()
  })

  it('applies a theme at once and confirms it with the Saved indicator', async () => {
    const wrapper = await mountPage()
    const status = () => wrapper.find('[data-test="v2-settings-save-status"]')
    expect(status().attributes('data-state')).toBe('idle')

    await wrapper.find('[data-test="theme-dark"]').trigger('click')
    await settle()

    expect(colorMode.preference).toBe('dark')
    expect(wrapper.find('[data-test="theme-dark"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-test="theme-system"]').attributes('aria-pressed')).toBe('false')
    expect(status().attributes('data-state')).toBe('saved')
    expect(status().text()).toContain('Automatikusan mentve')
    wrapper.unmount()
  })

  it('follows a theme change made elsewhere (the sidebar quick toggle)', async () => {
    const wrapper = await mountPage()
    colorMode.preference = 'light'
    await settle()
    expect(wrapper.find('[data-test="theme-light"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-test="theme-system"]').attributes('aria-pressed')).toBe('false')
    wrapper.unmount()
  })

  it('switches the language at once, stores it in the locale cookie and confirms the save', async () => {
    const wrapper = await mountPage()
    const status = () => wrapper.find('[data-test="v2-settings-save-status"]')

    await wrapper.find('[data-test="lang-en"]').trigger('click')
    await waitFor(() => wrapper.find('h1').text() === 'Settings' && status().attributes('data-state') === 'saved')

    expect(wrapper.find('h1').text()).toBe('Settings')
    expect(wrapper.find('[data-test="v2-settings-nav-appearance"]').text()).toBe('Appearance')
    expect(wrapper.find('[data-test="lang-en"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-test="lang-hu"]').attributes('aria-pressed')).toBe('false')
    expect(document.cookie).toContain('locale=en')
    expect(status().attributes('data-state')).toBe('saved')
    expect(status().text()).toContain('Saved automatically')
    wrapper.unmount()
  })

  it('opens at the section named in the address (the sidebar Gateway dot links to #connection)', async () => {
    const scrolled = recordScrolls()
    const wrapper = await mountPage('/v2/settings#defaults')
    await waitFor(() => scrolled.includes('defaults'))

    expect(scrolled).toContain('defaults')
    expect(navItem(wrapper, 'defaults').attributes('aria-current')).toBe('location')
    wrapper.unmount()
  })

  it('scrolls back to Connection when the address already names it (the Gateway dot after scrolling away)', async () => {
    const scrolled = recordScrolls()
    const wrapper = await mountPage('/v2/settings#connection')
    await waitFor(() => scrolled.includes('connection'))
    scrolled.length = 0

    await useRouter().push('/v2/settings#connection')
    await waitFor(() => scrolled.includes('connection'))

    expect(scrolled).toContain('connection')
    wrapper.unmount()
  })
})
