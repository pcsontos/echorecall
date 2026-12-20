import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineEventHandler, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption } from './select-menu'

// Pauses on Generate (pcsontos/issue-tracker#215), tested at the page seam (#113): mount
// /generate and fake only the HTTP API.

registerEndpoint('/api/tts/catalog', () => ({
  voices: [{ id: 'nova', label: 'Nova', source: 'builtin' }],
  models: [
    { id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' },
    { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' },
    { id: 'omnivoice', label: 'omnivoice', source: 'gateway' },
  ],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' },
}))
let posted: { text: string; metadata: { title?: string } }[] = []
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    posted.push(await readBody(event))
    return { id: `gen-${posted.length}` }
  }),
})

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  posted = []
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

async function add(w: VueWrapper, text: string) {
  await input(w).setValue(text)
  await w.find('[data-test="add-text-submit"]').trigger('click')
  await settle()
}

describe('Generate: pauses', () => {
  it.each(['tts-1', 'gpt-4o-mini-tts', 'omnivoice'])('inserts a pause at the cursor and returns the focus to the text: %s', async (model) => {
    const w = await mountPage()
    await pickOption(w, 'model', model)
    await input(w).setValue('Első. Második.')
    input(w).element.setSelectionRange(6, 6)
    const button = w.find<HTMLButtonElement>('[data-test="insert-pause"]')
    expect(button.text()).toBe('Szünet')
    button.element.focus()
    await button.trigger('click')
    await settle()

    expect(input(w).element.value).toBe('Első. [pause 1s]Második.')
    expect(document.activeElement).toBe(input(w).element)
  })

  it('counts everything typed, but prices only the text that is sent', async () => {
    const w = await mountPage()
    await input(w).setValue(`${'x'.repeat(1000)}[pause 1s]`)
    expect(w.find('[data-test="script-charcount"]').text()).toBe('1010 / 4096')
    expect(w.find('[data-test="composer-cost"]').text()).toBe('≈ $0.015') // 1000 × $15 / 1M
  })

  it('sends the text with its pauses, under a title without them', async () => {
    const w = await mountPage()
    await add(w, 'Első. [pause 1s] Második.')
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()
    expect(posted[0]!.text).toBe('Első. [pause 1s] Második.')
    expect(posted[0]!.metadata.title).toBe('Első. Második.')
  })

  it('refuses more than 50 pauses and says why; 50 with Reactions on top are fine', async () => {
    const w = await mountPage()
    await add(w, `A${'[pause]'.repeat(51)}`)
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
    expect(w.find('[data-test="add-text-error"]').text()).toBe('Egy tételben legfeljebb 50 szövegjelölő lehet, például [pause 1s].')

    await add(w, `A${'[pause]'.repeat(50)}[sigh]`)
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(1)
  })

  it('refuses text with nothing to speak besides pauses', async () => {
    const w = await mountPage()
    await add(w, '[pause 1s] … [pause]')
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
    expect(w.find('[data-test="add-text-error"]').text()).toBe('Előbb adj meg szöveget.')
  })
})
