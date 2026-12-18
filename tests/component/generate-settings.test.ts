import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineEventHandler, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption, selectMenu } from './select-menu'

// Voice / Model / Format on Generate: how they resolve on load (last used → configured
// default → built-in), and the Gateway entries of the speech catalog. Ported from the old
// Generate page at the cutover (#152); tested at the page seam (#113), faking only the
// HTTP API.

const catalog = {
  voices: [
    { id: 'coral', label: 'Coral', source: 'builtin' },
    { id: 'nova', label: 'Nova', source: 'builtin' },
    { id: 'omni-anna', label: 'Anna (OmniVoice)', source: 'gateway' },
  ],
  models: [
    { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' },
    { id: 'voicestudio-omnivoice', label: 'voicestudio-omnivoice', source: 'gateway', provider: 'gateway' },
  ],
  rates: {},
}

let configured: { voiceId?: string; model?: string; format?: string } = {}
// When set, GET /api/settings/generation-defaults waits until the test releases it.
let configuredGate: Promise<void> | undefined
let posted: { text: string; voiceId: string; model: string; format: string }[] = []

registerEndpoint('/api/tts/catalog', () => catalog)
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', async () => {
  await configuredGate
  return { generationDefaults: configured }
})
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    posted.push(await readBody(event))
    return { id: `gen-${posted.length}`, audioUrl: `/api/generations/gen-${posted.length}/audio` }
  }),
})

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  configured = {}
  configuredGate = undefined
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
  wrapper = await mountSuspended(Host)
  await settle()
  return wrapper
}

const composer = (w: VueWrapper) => w.findComponent({ name: 'Composer' })
const current = (w: VueWrapper) => ({
  voiceId: composer(w).props('voiceId'),
  model: composer(w).props('model'),
  format: composer(w).props('format'),
})

type Select = 'voice' | 'model' | 'format'
async function pick(w: VueWrapper, select: Select, value: string) {
  await pickOption(w, select, value)
  await settle()
}

describe('Generate: Voice / Model / Format resolution', () => {
  it('starts from the built-ins when nothing is configured or last used', async () => {
    const w = await mountPage()
    expect(current(w)).toEqual({ voiceId: 'coral', model: 'gpt-4o-mini-tts', format: 'mp3' })
  })

  it('starts from the configured defaults when nothing was used yet', async () => {
    configured = { voiceId: 'nova', model: 'voicestudio-omnivoice', format: 'wav' }
    const w = await mountPage()
    expect(current(w)).toEqual({ voiceId: 'nova', model: 'voicestudio-omnivoice', format: 'wav' })
  })

  it('remembers a changed choice as last used, over the configured default, on the next visit', async () => {
    configured = { voiceId: 'nova', format: 'wav' }
    let w = await mountPage()
    await pick(w, 'voice', 'omni-anna')
    w.unmount()

    w = await mountPage()
    expect(current(w)).toEqual({ voiceId: 'omni-anna', model: 'gpt-4o-mini-tts', format: 'wav' })
  })

  it('keeps a choice made while the configured defaults are still loading', async () => {
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    configured = { voiceId: 'nova', format: 'wav' }
    const w = await mountPage()
    await pick(w, 'voice', 'omni-anna')

    release()
    await settle()
    expect(current(w)).toMatchObject({ voiceId: 'omni-anna', format: 'wav' })
  })

  it('gives an item added while the configured defaults are still loading the resolved values', async () => {
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    configured = { voiceId: 'nova', format: 'wav' }
    const w = await mountPage()
    const add = async (text: string) => {
      await w.find('[data-test="add-text-input"]').setValue(text)
      await w.find('[data-test="add-text-submit"]').trigger('click')
    }
    await add('before any choice')
    await pick(w, 'voice', 'omni-anna')
    await add('after choosing a voice')

    release()
    await settle()
    expect(w.findComponent({ name: 'QueuePanel' }).props('items')).toMatchObject([
      { voiceId: 'nova', format: 'wav' },
      { voiceId: 'omni-anna', format: 'wav' },
    ])
  })

  it('"Apply voice bar" pressed while the configured defaults are still loading keeps the choice and resolves the rest', async () => {
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    configured = { voiceId: 'nova', format: 'wav' }
    const w = await mountPage()
    await w.find('[data-test="add-text-input"]').setValue('early')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await pick(w, 'voice', 'omni-anna')
    await w.find('[data-test="queue-row-checkbox"]').trigger('click')
    await settle()
    await w.find('[data-test="queue-apply-voice-bar"]').trigger('click')

    release()
    await settle()
    expect(w.findComponent({ name: 'QueuePanel' }).props('items')).toMatchObject([
      { voiceId: 'omni-anna', format: 'wav' },
    ])
  })

  it('keeps a Voice and Model that left the catalog, offered as "current" in their menus (#153)', async () => {
    configured = { voiceId: 'retired-voice', model: 'retired-model' }
    const w = await mountPage()
    expect(current(w)).toMatchObject({ voiceId: 'retired-voice', model: 'retired-model' })

    const items = (select: Select) =>
      (selectMenu(w, select).props('items') as { id: string; label: string }[]).map((i) => [i.id, i.label])
    expect(items('voice')).toContainEqual(['retired-voice', 'retired-voice (jelenlegi)'])
    expect(items('model')).toContainEqual(['retired-model', 'retired-model (jelenlegi)'])
    // Only the missing value is added: a catalog entry is not doubled.
    expect(items('voice').filter(([id]) => id === 'retired-voice')).toHaveLength(1)
    expect(w.find('[data-test="voice"]').text()).toContain('retired-voice (jelenlegi)')
  })
})

describe('Generate: Gateway entries of the speech catalog', () => {
  it('offers the Gateway voices and models, and generates with them', async () => {
    const w = await mountPage()
    const items = (select: Select) => (selectMenu(w, select).props('items') as { id: string }[]).map((i) => i.id)
    expect(items('voice')).toContain('omni-anna')
    expect(items('model')).toContain('voicestudio-omnivoice')

    await pick(w, 'voice', 'omni-anna')
    await pick(w, 'model', 'voicestudio-omnivoice')
    await w.find('[data-test="add-text-input"]').setValue('Szia!')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await settle()
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()

    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ text: 'Szia!', voiceId: 'omni-anna', model: 'voicestudio-omnivoice' })
  })
})
