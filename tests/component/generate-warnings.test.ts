import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption } from './select-menu'

// Warnings below the text (pcsontos/issue-tracker#216), tested at the page seam (#113): mount
// /generate and fake only the HTTP API.

registerEndpoint('/api/tts/catalog', () => ({
  voices: [
    { id: 'alloy', label: 'Alloy', source: 'builtin' },
    { id: 'magyar', label: 'Magyar', source: 'gateway' },
  ],
  models: [
    { id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' },
    { id: 'omnivoice', label: 'omnivoice', source: 'gateway' },
  ],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'alloy', model: 'tts-1', format: 'mp3' },
}))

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
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  return wrapper
}

const input = (w: VueWrapper) => w.find<HTMLTextAreaElement>('[data-test="add-text-input"]')
const warnings = (w: VueWrapper) => w.findAll('[data-test="markup-warning"]').map((li) => li.text())

describe('Generate: warnings below the text', () => {
  it('names each problem marker and says what will happen', async () => {
    const w = await mountPage()
    await input(w).setValue('A [puase 1s] B [pause 60m] C [pause abc] D [sigh]')
    expect(warnings(w)).toEqual([
      '[puase 1s] – ismeretlen jelölő, változatlanul megy a modellhez, amely felolvashatja.',
      '[pause 60m] – legfeljebb 1 perc lehet, ezért 1 másodperc szünet lesz.',
      '[pause abc] – érvénytelen hossz, ezért 1 másodperc szünet lesz.',
      '[sigh] – csak az OmniVoice adja elő, ennek a modellnek szövegként megy el.',
    ])
  })

  it('follows the text, the Voice and the Model', async () => {
    const w = await mountPage()
    await input(w).setValue('A [sigh] [pause] B')
    expect(warnings(w)).toHaveLength(1)

    await pickOption(w, 'model', 'omnivoice')
    expect(warnings(w)).toEqual([
      'Alloy – ehhez a hanghoz az OmniVoice-nak nincs állandó narrátora; a szövegjelölők miatt több kérés megy el, ezért a narrátor a felvételen belül változhat.',
    ])

    await pickOption(w, 'voice', 'magyar')
    expect(warnings(w)).toEqual([])

    await pickOption(w, 'voice', 'alloy')
    expect(warnings(w)).toHaveLength(1)
    await input(w).setValue('A B')
    expect(warnings(w)).toEqual([])
  })

  it('does not block adding to the Queue', async () => {
    const w = await mountPage()
    await input(w).setValue('Egy [sic] kettő.')
    expect(warnings(w)).toHaveLength(1)
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await settle()
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(1)
    expect(warnings(w)).toEqual([])
  })

  it('shows them in a live region that is there before the first warning', async () => {
    const w = await mountPage()
    const region = w.find('[data-test="markup-warnings"]')
    expect(region.attributes('aria-live')).toBe('polite')
    await input(w).setValue('[sic] A')
    expect(region.element.textContent).toContain('[sic]')
  })
})
