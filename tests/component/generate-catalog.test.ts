import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { createError, defineEventHandler, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { selectMenu } from './select-menu'

// What Generate does with the Gateway's answer (#240, Paper "Átjáró kötelező (#226)" › 2, 3 and
// "6 · Állapotok"): the Model menu holds only the Gateway's speech models. Without a speech model,
// without a key, or with an unreachable Gateway and no model selected, Voice, Model, preview,
// adding and generating are disabled, with a message. An unreachable Gateway with a model
// selected only warns. Tested at the page seam, faking only the HTTP API.

const builtinVoices = [
  { id: 'coral', label: 'Coral', source: 'builtin' },
  { id: 'nova', label: 'Nova', source: 'builtin' },
]
const withGateway = {
  voices: builtinVoices,
  models: [
    { id: 'voicestudio-omnivoice', label: 'voicestudio-omnivoice', source: 'gateway', provider: 'gateway' },
    { id: 'voicestudio-kittentts', label: 'voicestudio-kittentts', source: 'gateway', provider: 'gateway' },
  ],
  voicesByModel: {},
  rates: {},
}
const failed = (catalogError: string) => ({ voices: builtinVoices, models: [], voicesByModel: {}, rates: {}, catalogError })

// What GET /api/tts/catalog answers: a payload, or a failed request.
let catalogResponse: Record<string, unknown> | 'fail' = withGateway
let configured: { model?: string } = {}
// When set, GET /api/settings/generation-defaults waits until the test releases it.
let configuredGate: Promise<void> | undefined
let posted: { model: string }[] = []

registerEndpoint('/api/tts/catalog', defineEventHandler(() => {
  if (catalogResponse === 'fail') throw createError({ statusCode: 500, statusMessage: 'boom' })
  return catalogResponse
}))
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
  catalogResponse = withGateway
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

const notice = (w: VueWrapper) => w.find('[data-test="gateway-notice"]')
const status = (w: VueWrapper) => w.find('[data-test="catalog-status"]')
const menuIds = (w: VueWrapper, select: 'voice' | 'model') =>
  (selectMenu(w, select).props('items') as ({ id: string } | { id: string }[])[]).flat().map((i) => i.id)
const disabled = (w: VueWrapper, test: string) => w.find(`[data-test="${test}"]`).attributes('disabled') !== undefined

async function addText(w: VueWrapper, text: string) {
  await w.find('[data-test="add-text-input"]').setValue(text)
  await w.find('[data-test="add-text-submit"]').trigger('click')
  await settle()
}

function expectBlocked(w: VueWrapper, reason: string) {
  expect(selectMenu(w, 'voice').props('disabled')).toBe(true)
  expect(selectMenu(w, 'model').props('disabled')).toBe(true)
  expect(disabled(w, 'voice-preview')).toBe(true)
  expect(disabled(w, 'add-text-submit')).toBe(true)
  expect(disabled(w, 'action-import-batch')).toBe(true)
  expect(disabled(w, 'action-generate')).toBe(true)
  expect(w.find('[data-test="generate-blocked"]').text()).toBe(reason)
}

async function pick(w: VueWrapper, input: string, file: File) {
  const el = w.find(`[data-test="${input}"]`)
  Object.defineProperty(el.element, 'files', { configurable: true, value: [file] })
  await el.trigger('change')
  await settle()
}

describe('Generate: the Model menu holds only the Gateway\'s speech models (#240)', () => {
  it('offers the Gateway\'s models and selects its first one without a saved default', async () => {
    const w = await mountPage()

    expect(menuIds(w, 'model')).toEqual(['voicestudio-omnivoice', 'voicestudio-kittentts'])
    expect(selectMenu(w, 'model').props('modelValue')).toBe('voicestudio-omnivoice')
    expect(notice(w).exists()).toBe(false)
    expect(status(w).text()).toBe('')
  })

  it('disables what needs a speech model when the Gateway offers none, and says why', async () => {
    catalogResponse = { ...withGateway, models: [] }
    const w = await mountPage()

    expect(notice(w).text()).toContain('Az átjáró nem kínál beszédmodellt')
    expect(notice(w).text()).toContain('Ellenőrizd a kulcs modelljeit az átjárón.')
    expect(notice(w).find('[data-test="gateway-notice-settings"]').attributes('href')).toBe('/settings#connection')
    expect(notice(w).find('[data-test="gateway-notice-retry"]').exists()).toBe(true)
    expect(status(w).text()).toContain('Az átjáró nem kínál beszédmodellt')
    expectBlocked(w, 'Generálni beszédmodell nélkül nem lehet.')
  })

  it('retrying picks up the models the Gateway offers by then', async () => {
    catalogResponse = { ...withGateway, models: [] }
    const w = await mountPage()
    catalogResponse = withGateway
    await notice(w).find('[data-test="gateway-notice-retry"]').trigger('click')
    await settle()

    expect(notice(w).exists()).toBe(false)
    expect(selectMenu(w, 'model').props('modelValue')).toBe('voicestudio-omnivoice')
    expect(disabled(w, 'add-text-submit')).toBe(false)
    expect(disabled(w, 'action-import-batch')).toBe(false)
  })

  it('imports a batch while the Gateway cannot be reached but a model is selected (#242)', async () => {
    catalogResponse = failed('UNREACHABLE')
    configured = { model: 'voicestudio-omnivoice' }
    const w = await mountPage()
    expect(disabled(w, 'action-import-batch')).toBe(false)

    await pick(w, 'batch-file-input', new File(['Egy sor'], 'sorok.txt', { type: 'text/plain' }))
    await w.findAllComponents({ name: 'UButton' })
      .find((b) => b.attributes('data-test') === 'batch-preview-confirm')!.trigger('click')
    await settle()
    expect(w.findComponent({ name: 'QueuePanel' }).props('items')).toMatchObject([{ model: 'voicestudio-omnivoice' }])
  })

  it('drops a batch file picked during the page load when generating turns out to be disabled (#242)', async () => {
    catalogResponse = failed('NO_KEY')
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    const w = await mountPage()
    await pick(w, 'batch-file-input', new File(['Egy sor'], 'sorok.txt', { type: 'text/plain' }))
    expect(w.find('[data-test="batch-import-status"]').text()).toContain('sorok.txt')
    release()
    await settle()

    expect(w.findComponent({ name: 'BatchImportPreviewDialog' }).exists()).toBe(false)
    expect(w.find('[data-test="batch-import-status"]').text()).toBe('')
    expect(disabled(w, 'action-import-batch')).toBe(true)

    // The picker may have been opened during the load, and the file picked only now.
    await pick(w, 'batch-file-input', new File(['Egy sor'], 'sorok.txt', { type: 'text/plain' }))
    expect(w.findComponent({ name: 'BatchImportPreviewDialog' }).exists()).toBe(false)
  })

  it('adds nothing from an open preview once generating is disabled (#242)', async () => {
    catalogResponse = failed('UNREACHABLE')
    configured = { model: 'voicestudio-omnivoice' }
    const w = await mountPage()
    await pick(w, 'batch-file-input', new File(['Egy sor'], 'sorok.txt', { type: 'text/plain' }))
    // "Újrapróbálás" was clicked before the pick; its answer arrives while the preview is open.
    catalogResponse = failed('NO_KEY')
    await notice(w).find('[data-test="gateway-notice-retry"]').trigger('click')
    await settle()
    await w.findAllComponents({ name: 'UButton' })
      .find((b) => b.attributes('data-test') === 'batch-preview-confirm')!.trigger('click')
    await settle()

    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
    expect(w.findComponent({ name: 'BatchImportPreviewDialog' }).exists()).toBe(false)
  })

  it.each(['NO_BASE_URL', 'NO_KEY', 'UNREACHABLE', undefined])('loads a queue file whatever the Gateway answers: %s (#242)', async (code) => {
    catalogResponse = code ? failed(code) : { ...withGateway, models: [] }
    const w = await mountPage()
    await pick(w, 'queue-file-input', new File([JSON.stringify({
      schema: 'echorecall.queue',
      version: 1,
      items: [{ text: 'mentett', voiceId: 'coral', model: 'tts-1', format: 'mp3', metadata: {}, source: 'text' }],
    })], 'queue.json', { type: 'application/json' }))
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(1)
  })

  it('does not keep the model the retry picked as the last used one', async () => {
    catalogResponse = { ...withGateway, models: [] }
    let w = await mountPage()
    catalogResponse = withGateway
    await notice(w).find('[data-test="gateway-notice-retry"]').trigger('click')
    await settle()
    w.unmount()

    configured = { model: 'voicestudio-kittentts' }
    w = await mountPage()
    expect(selectMenu(w, 'model').props('modelValue')).toBe('voicestudio-kittentts')
  })

  it('gives a Queue item added before any model was known the model the retry finds', async () => {
    catalogResponse = failed('TIMEOUT')
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    const w = await mountPage()
    await addText(w, 'korai')
    release()
    await settle()

    catalogResponse = withGateway
    await notice(w).find('[data-test="gateway-notice-retry"]').trigger('click')
    await settle()
    expect(w.findComponent({ name: 'QueuePanel' }).props('items')).toMatchObject([{ model: 'voicestudio-omnivoice' }])
  })

  it('keeps the selected model with a warning when the Gateway cannot be reached, and generating starts', async () => {
    catalogResponse = failed('UNREACHABLE')
    configured = { model: 'voicestudio-omnivoice' }
    const w = await mountPage()

    expect(notice(w).text()).toContain('Az átjáró nem érhető el')
    expect(notice(w).text()).toContain('a beállított modell megmaradt')
    expect(selectMenu(w, 'model').props('modelValue')).toBe('voicestudio-omnivoice')
    await addText(w, 'Szia!')
    expect(w.find('[data-test="generate-blocked"]').exists()).toBe(false)
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()
    expect(posted).toMatchObject([{ model: 'voicestudio-omnivoice' }])
  })

  it('treats a failed catalog request like an unreachable Gateway', async () => {
    catalogResponse = 'fail'
    const w = await mountPage()

    expect(notice(w).text()).toContain('Az átjáró nem érhető el')
    expect(menuIds(w, 'model')).toEqual([])
  })

  it('disables generating when the Gateway cannot be reached and no model is selected', async () => {
    catalogResponse = failed('TIMEOUT')
    const w = await mountPage()

    expect(notice(w).text()).toContain('Az átjáró nem érhető el')
    expect(notice(w).text()).not.toContain('megmaradt')
    expectBlocked(w, 'Generálni beszédmodell nélkül nem lehet.')
  })

  it('says the Gateway refused the key, and keeps a selected model usable', async () => {
    catalogResponse = failed('UNAUTHORIZED')
    configured = { model: 'voicestudio-omnivoice' }
    const w = await mountPage()

    expect(notice(w).text()).toContain('Az átjáró elutasította a kulcsot')
    expect(notice(w).text()).toContain('A beállított modell megmaradt.')
    expect(notice(w).find('[data-test="gateway-notice-settings"]').text()).toBe('Beállítások')
    expect(disabled(w, 'add-text-submit')).toBe(false)
  })

  it('disables generating without an API key, and links to set one', async () => {
    catalogResponse = failed('NO_KEY')
    const w = await mountPage()

    expect(notice(w).text()).toContain('Nincs megadva API-kulcs')
    expect(notice(w).text()).toContain('kulcs nélkül nem lehet generálni')
    const link = notice(w).find('[data-test="gateway-notice-settings"]')
    expect(link.text()).toBe('Kulcs megadása')
    expect(link.attributes('href')).toBe('/settings#connection')
    expectBlocked(w, 'Generálni API-kulcs nélkül nem lehet.')
  })
})

describe('Generate: a model the Gateway no longer offers stays marked where it is used (#241)', () => {
  // Paper "Átjáró kötelező (#226)" › "4 · Generálás — A modell már nem elérhető".

  it('keeps the selected model marked in its own group, with a warning, and generating starts', async () => {
    configured = { model: 'tts-1' }
    const w = await mountPage()

    const items = selectMenu(w, 'model').props('items') as { id: string }[][]
    expect(items.map((g) => g.map((i) => i.id))).toEqual([['voicestudio-omnivoice', 'voicestudio-kittentts'], ['tts-1']])
    expect(selectMenu(w, 'model').text()).toContain('Modell')
    expect(selectMenu(w, 'model').text()).not.toContain('Egyéb')
    expect(w.find('[data-test="model-warning"]').text())
      .toBe('tts-1 – az átjáró már nem kínálja, ezért a generálás hibára futhat. Válassz másik modellt.')
    expect(notice(w).exists()).toBe(false)

    await addText(w, 'Szia!')
    expect(w.find('[data-test="queue-row-model-gone"]').text()).toBe('tts-1 már nem elérhető')
    expect(w.find('[data-test="generate-blocked"]').exists()).toBe(false)
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()
    expect(posted).toMatchObject([{ model: 'tts-1' }])
  })

  it('drops the model from the menu once another one is chosen; the Queue item keeps its mark', async () => {
    configured = { model: 'tts-1' }
    const w = await mountPage()
    await addText(w, 'Szia!')

    selectMenu(w, 'model').vm.$emit('update:modelValue', 'voicestudio-kittentts')
    await settle()

    expect(menuIds(w, 'model')).toEqual(['voicestudio-omnivoice', 'voicestudio-kittentts'])
    expect(w.find('[data-test="model-warning"]').exists()).toBe(false)
    expect(w.findAll('[data-test="queue-row-model-gone"]')).toHaveLength(1)
  })

  it('marks the retained model in the open Model menu', async () => {
    configured = { model: 'tts-1' }
    const w = await mountPage()
    await w.find('[data-test="model"]').trigger('click')
    await settle()

    const options = [...document.body.querySelectorAll('[role="option"]')].map((o) => o.textContent?.replace(/\s+/g, ' ').trim())
    expect(options).toEqual(['voicestudio-omnivoice', 'voicestudio-kittentts', 'tts-1 már nem elérhető'])
  })

  it('does not mark Queue items while generating is blocked for want of any speech model', async () => {
    catalogResponse = { ...withGateway, models: [] }
    const w = await mountPage()
    const file = new File([JSON.stringify({
      schema: 'echorecall.queue',
      version: 1,
      items: [{ text: 'saved', voiceId: 'coral', model: 'tts-1', format: 'mp3', metadata: {}, source: 'text' }],
    })], 'queue.json', { type: 'application/json' })
    const input = w.find('[data-test="queue-file-input"]')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
    await input.trigger('change')
    await settle()

    expect(w.findComponent({ name: 'QueuePanel' }).props('items')).toHaveLength(1)
    expect(w.find('[data-test="queue-row-model-gone"]').exists()).toBe(false)
  })

  it('does not mark a model while the Gateway cannot be reached', async () => {
    catalogResponse = failed('UNREACHABLE')
    configured = { model: 'tts-1' }
    const w = await mountPage()
    await addText(w, 'Szia!')

    expect(w.find('[data-test="model-warning"]').exists()).toBe(false)
    expect(w.find('[data-test="queue-row-model-gone"]').exists()).toBe(false)
  })
})
