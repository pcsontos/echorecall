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
    { id: '9c0d6e10', label: 'Magyar próba', source: 'gateway' },
  ],
  models: [
    { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' },
    { id: 'voicestudio-omnivoice', label: 'voicestudio-omnivoice', source: 'gateway', provider: 'gateway' },
    { id: 'voicestudio-kittentts', label: 'voicestudio-kittentts', source: 'gateway', provider: 'gateway' },
  ],
  // The Gateway lists voices (model_info.voices) for omnivoice only; kittentts has none.
  voicesByModel: {
    'voicestudio-omnivoice': [
      { id: '9c0d6e10', label: 'Magyar próba', source: 'gateway' },
      { id: 'omni-anna', label: 'Anna (OmniVoice)', source: 'gateway' },
    ],
  },
  rates: {},
}

let configured: { voiceId?: string; model?: string; format?: string } = {}
// When set, GET /api/settings/generation-defaults waits until the test releases it.
let configuredGate: Promise<void> | undefined
let posted: { text: string; voiceId: string; model: string; format: string }[] = []

// What GET /api/tts/catalog answers, and (when set) a gate it waits on.
let catalogPayload: Record<string, unknown> = catalog
let catalogGate: Promise<void> | undefined
registerEndpoint('/api/tts/catalog', async () => {
  await catalogGate
  return catalogPayload
})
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
  catalogPayload = catalog
  catalogGate = undefined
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
  it('starts from the catalog\'s first voice and model when nothing is configured or last used', async () => {
    const w = await mountPage()
    expect(current(w)).toEqual({ voiceId: 'coral', model: 'gpt-4o-mini-tts', format: 'mp3' })
  })

  it('starts from the configured defaults when nothing was used yet', async () => {
    configured = { voiceId: 'nova', model: 'voicestudio-kittentts', format: 'wav' }
    const w = await mountPage()
    expect(current(w)).toEqual({ voiceId: 'nova', model: 'voicestudio-kittentts', format: 'wav' })
  })

  it('remembers a changed choice as last used, over the configured default, on the next visit', async () => {
    configured = { voiceId: 'nova', format: 'wav' }
    let w = await mountPage()
    await pick(w, 'voice', 'coral')
    w.unmount()

    w = await mountPage()
    expect(current(w)).toEqual({ voiceId: 'coral', model: 'gpt-4o-mini-tts', format: 'wav' })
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
    // #241: a model the Gateway answered without is marked "no longer available", in its own group.
    const models = (selectMenu(w, 'model').props('items') as { id: string }[][]).map((g) => g.map((i) => i.id))
    expect(models.at(-1)).toEqual(['retired-model'])
    // Only the missing value is added: a catalog entry is not doubled.
    expect(items('voice').filter(([id]) => id === 'retired-voice')).toHaveLength(1)
    expect(w.find('[data-test="voice"]').text()).toContain('retired-voice (jelenlegi)')
  })
})

describe('Generate: the Voice menu shows the voices of the selected model (#228)', () => {
  const offered = (w: VueWrapper) =>
    (selectMenu(w, 'voice').props('items') as { id: string; label: string }[]).map((i) => [i.id, i.label])

  it('offers the built-in voices for a model without a list of its own', async () => {
    const w = await mountPage()
    expect(offered(w)).toEqual([['coral', 'Coral'], ['nova', 'Nova']])

    await pick(w, 'model', 'voicestudio-kittentts')
    expect(offered(w)).toEqual([['coral', 'Coral'], ['nova', 'Nova']])
    expect(current(w).voiceId).toBe('coral')
  })

  it('changing the model shows its own voices, in order and with their labels, and selects the first', async () => {
    const w = await mountPage()
    await pick(w, 'model', 'voicestudio-omnivoice')

    expect(offered(w)).toEqual([['9c0d6e10', 'Magyar próba'], ['omni-anna', 'Anna (OmniVoice)']])
    expect(current(w).voiceId).toBe('9c0d6e10')
    expect(w.find('[data-test="voice"]').text()).toContain('Magyar próba')

    // Back to a model without a list: the omnivoice voice is not offered there.
    await pick(w, 'model', 'gpt-4o-mini-tts')
    expect(offered(w)).toEqual([['coral', 'Coral'], ['nova', 'Nova']])
    expect(current(w).voiceId).toBe('coral')
  })

  it('keeps the voice when the new model\'s list holds it', async () => {
    const w = await mountPage()
    await pick(w, 'model', 'voicestudio-omnivoice')
    await pick(w, 'voice', 'omni-anna')
    await pick(w, 'model', 'voicestudio-omnivoice')
    expect(current(w).voiceId).toBe('omni-anna')
  })

  it('generates with the model\'s own voice', async () => {
    const w = await mountPage()
    await pick(w, 'model', 'voicestudio-omnivoice')
    await w.find('[data-test="add-text-input"]').setValue('Szia!')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await settle()
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()

    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ text: 'Szia!', voiceId: '9c0d6e10', model: 'voicestudio-omnivoice' })
  })

  it('keeps the voice on a model change when the Gateway cannot be reached', async () => {
    catalogPayload = { ...catalog, voicesByModel: {}, catalogError: 'UNREACHABLE' }
    const w = await mountPage()
    await pick(w, 'voice', '9c0d6e10')
    await pick(w, 'model', 'voicestudio-kittentts')
    expect(current(w).voiceId).toBe('9c0d6e10')
  })

  it('keeps the voice on a model change while the catalog is still loading', async () => {
    let release!: () => void
    catalogGate = new Promise((r) => (release = r))
    const w = await mountPage()
    await pick(w, 'voice', '9c0d6e10')
    await pick(w, 'model', 'voicestudio-kittentts')
    expect(current(w).voiceId).toBe('9c0d6e10')
    release()
    await settle()
  })
})

describe('Generate: the voice is reconciled with the model on page load (#230)', () => {
  const withAlloy = {
    ...catalog,
    voices: [{ id: 'alloy', label: 'Alloy', source: 'builtin' }, ...catalog.voices],
  }
  const lastUsed = (s: { voiceId: string; model: string }) =>
    localStorage.setItem('echorecall:viewprefs:genSettings', JSON.stringify(s))
  const warnings = (w: VueWrapper) => w.findAll('[data-test="voice-warning"]').map((li) => li.text())
  const voiceWarning = 'Alloy – ennél a modellnél nem választható, helyette: Magyar próba'

  it('replaces a built-in voice the model does not list with its first voice, and says so', async () => {
    catalogPayload = withAlloy
    lastUsed({ voiceId: 'alloy', model: 'voicestudio-omnivoice' })
    const w = await mountPage()
    expect(current(w).voiceId).toBe('9c0d6e10')
    expect(warnings(w)).toEqual([voiceWarning])
  })

  it('replaces a voice of another model too', async () => {
    catalogPayload = {
      ...withAlloy,
      voices: [...withAlloy.voices, { id: 'kit-f', label: 'Kitten F', source: 'gateway' }],
      voicesByModel: { ...catalog.voicesByModel, 'voicestudio-kittentts': [{ id: 'kit-f', label: 'Kitten F', source: 'gateway' }] },
    }
    lastUsed({ voiceId: '9c0d6e10', model: 'voicestudio-kittentts' })
    const w = await mountPage()
    expect(current(w).voiceId).toBe('kit-f')
    expect(warnings(w)).toEqual(['Magyar próba – ennél a modellnél nem választható, helyette: Kitten F'])
  })

  it('drops the warning at the next choice of voice', async () => {
    catalogPayload = withAlloy
    lastUsed({ voiceId: 'alloy', model: 'voicestudio-omnivoice' })
    const w = await mountPage()
    expect(warnings(w)).toEqual([voiceWarning])
    await pick(w, 'voice', 'omni-anna')
    expect(warnings(w)).toEqual([])
  })

  it('drops the warning at the next choice of model', async () => {
    catalogPayload = withAlloy
    lastUsed({ voiceId: 'alloy', model: 'voicestudio-omnivoice' })
    const w = await mountPage()
    expect(warnings(w)).toEqual([voiceWarning])
    await pick(w, 'model', 'voicestudio-omnivoice')
    expect(warnings(w)).toEqual([])
  })

  it('gives an item added while the configured defaults are still loading the replacement', async () => {
    catalogPayload = withAlloy
    lastUsed({ voiceId: 'alloy', model: 'voicestudio-omnivoice' })
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    const w = await mountPage()
    await w.find('[data-test="add-text-input"]').setValue('Szia!')
    await w.find('[data-test="add-text-submit"]').trigger('click')

    release()
    await settle()
    expect(current(w).voiceId).toBe('9c0d6e10')
    expect(w.findComponent({ name: 'QueuePanel' }).props('items')).toMatchObject([{ voiceId: '9c0d6e10', model: 'voicestudio-omnivoice' }])
  })

  it('keeps a voice chosen while the configured defaults are still loading', async () => {
    catalogPayload = withAlloy
    lastUsed({ voiceId: 'alloy', model: 'voicestudio-omnivoice' })
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    const w = await mountPage()
    await pick(w, 'voice', 'nova')

    release()
    await settle()
    expect(current(w)).toMatchObject({ voiceId: 'nova', model: 'voicestudio-omnivoice' })
    expect(warnings(w)).toEqual([])
  })

  it('keeps a typed-in voice id', async () => {
    lastUsed({ voiceId: 'my-own-voice', model: 'voicestudio-omnivoice' })
    const w = await mountPage()
    expect(current(w).voiceId).toBe('my-own-voice')
    expect(warnings(w)).toEqual([])
  })

  it('keeps the voice of a model without a list', async () => {
    lastUsed({ voiceId: '9c0d6e10', model: 'voicestudio-kittentts' })
    const w = await mountPage()
    expect(current(w).voiceId).toBe('9c0d6e10')
  })

  it('keeps the voice when the Gateway cannot be reached', async () => {
    catalogPayload = { ...withAlloy, catalogError: 'UNREACHABLE' }
    lastUsed({ voiceId: 'alloy', model: 'voicestudio-omnivoice' })
    const w = await mountPage()
    expect(current(w).voiceId).toBe('alloy')
    expect(warnings(w)).toEqual([])
  })

  it('leaves the saved defaults alone, and a new Queue item takes the replacement', async () => {
    catalogPayload = withAlloy
    configured = { voiceId: 'alloy', model: 'voicestudio-omnivoice' }
    let putDefaults = false
    registerEndpoint('/api/settings/generation-defaults', {
      method: 'PUT',
      handler: () => { putDefaults = true; return {} },
    })
    const w = await mountPage()
    expect(current(w).voiceId).toBe('9c0d6e10')
    expect(putDefaults).toBe(false)

    await w.find('[data-test="add-text-input"]').setValue('Szia!')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await settle()
    expect(w.findComponent({ name: 'QueuePanel' }).props('items')).toMatchObject([{ voiceId: '9c0d6e10', model: 'voicestudio-omnivoice' }])
  })
})
