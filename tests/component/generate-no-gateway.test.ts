import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { selectMenu } from './select-menu'

// Generate without a Gateway address (#238, Paper "Átjáró kötelező (#226)" › 1): the catalog
// answers NO_BASE_URL, so the page says why and sends to Settings; Voice, Model, preview,
// "Add to queue" and generating are disabled, while the text, Format, Tempo and Tags stay.
// Tested at the page seam, faking only the HTTP API.

const noAddress = {
  voices: [{ id: 'coral', label: 'Coral', source: 'builtin' }],
  models: [{ id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' }],
  voicesByModel: {},
  rates: {},
  catalogError: 'NO_BASE_URL',
}

registerEndpoint('/api/tts/catalog', () => noAddress)
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({ generationDefaults: {} }))

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  localStorage.clear()
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(GeneratePage) }),
})

async function settle() {
  for (let i = 0; i < 6; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 1))
  }
}

async function mountPage() {
  wrapper = await mountSuspended(Host)
  await settle()
  return wrapper
}

/** Load a one-item queue file, so the Generate button has something it could run. */
async function loadQueue(w: VueWrapper) {
  const file = new File([JSON.stringify({
    schema: 'echorecall.queue',
    version: 1,
    items: [{ text: 'saved', voiceId: 'coral', model: 'gpt-4o-mini-tts', format: 'mp3', metadata: {}, source: 'text' }],
  })], 'queue.json', { type: 'application/json' })
  const input = w.find('[data-test="queue-file-input"]')
  Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
  await input.trigger('change')
  await settle()
}

const disabled = (w: VueWrapper, test: string) => w.find(`[data-test="${test}"]`).attributes('disabled') !== undefined

describe('Generate: no Gateway address (#238)', () => {
  it('says why, links to Settings and disables what would need the Gateway', async () => {
    const w = await mountPage()
    await loadQueue(w)

    const notice = w.find('[data-test="gateway-missing"]')
    expect(notice.text()).toContain('Add meg az átjáró címét')
    expect(notice.text()).toContain('még nincs megadva a címe')
    const link = notice.find('[data-test="gateway-missing-settings"]')
    expect(link.text()).toBe('Cím megadása')
    expect(link.attributes('href')).toBe('/settings#connection')
    // The general discovery warning is not shown on top of it.
    expect(w.find('[data-test="catalog-notice"]').exists()).toBe(false)
    expect(w.find('[data-test="catalog-status"]').text()).toContain('Add meg az átjáró címét')

    expect(selectMenu(w, 'voice').props('disabled')).toBe(true)
    expect(selectMenu(w, 'model').props('disabled')).toBe(true)
    expect(w.find('[data-test="voice-bar"]').text()).not.toContain('gpt-4o-mini-tts')
    expect(disabled(w, 'voice-preview')).toBe(true)
    expect(disabled(w, 'add-text-submit')).toBe(true)
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(1)
    expect(disabled(w, 'action-generate')).toBe(true)
    expect(w.find('[data-test="generate-blocked"]').text()).toBe('Generálni az átjáró megadása után lehet.')

    // What does not need the Gateway stays usable.
    expect(selectMenu(w, 'format').props('disabled')).toBeFalsy()
    expect(w.find('[data-test="add-text-input"]').attributes('disabled')).toBeUndefined()
  })

  it('does not add to the Queue with ⌘↵ either', async () => {
    const w = await mountPage()
    const input = w.find('[data-test="add-text-input"]')
    await input.setValue('Hello')
    await input.trigger('keydown', { key: 'Enter', metaKey: true })
    await settle()
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
  })

  describe('in English', () => {
    // $i18n.setLocale is untyped in this repo (vue-i18n augmentation does not bind); cast only it.
    const i18n = () => useNuxtApp().$i18n as unknown as { setLocale: (c: string) => Promise<void> }
    // Warm the lazily imported catalogs first: a cold switch flakes in the full suite.
    beforeAll(async () => {
      await i18n().setLocale('en')
      await i18n().setLocale('hu')
      await i18n().setLocale('en')
    })
    afterAll(() => i18n().setLocale('hu'))

    it('says the same in English', async () => {
      const w = await mountPage()
      const notice = w.find('[data-test="gateway-missing"]')
      expect(notice.text()).toContain('Set the Gateway address')
      expect(notice.find('[data-test="gateway-missing-settings"]').text()).toBe('Set address')
      expect(w.find('[data-test="generate-blocked"]').text()).toBe('You can generate once the Gateway address is set.')
    })
  })
})
