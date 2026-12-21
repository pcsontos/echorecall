import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineEventHandler, getMethod, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'
import type { Metadata } from '#core/client'
import { UApp } from '#components'
import SettingsPage from '~/pages/settings.vue'
import GeneratePage from '~/pages/generate.vue'
import { selectMenu } from './select-menu'

// #148: the Defaults section of Settings (Paper "Section — Alapértékek" card) —
// Voice / Model / Format defaults and the default Tags, saving without a Save button, and
// "Reset all defaults". Tested at the page seam (#113), faking only the HTTP API.

interface GenerationDefaults { voiceId?: string; model?: string; format?: string }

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
  // #231: the Gateway lists Anna for OmniVoice; gpt-4o-mini-tts has no list (built-ins).
  voicesByModel: {
    'voicestudio-omnivoice': [{ id: 'omni-anna', label: 'Anna (OmniVoice)', source: 'gateway' }],
  },
  rates: {},
}

let defaultTags: Metadata
let generationDefaults: GenerationDefaults
let tagPuts: Record<string, unknown>[]
let tagDeletes: number
let genPuts: GenerationDefaults[]
let genDeletes: number
let tagPutFails: boolean
let genPutFails: boolean
// When set, the next PUTs wait until the test releases them.
let tagGate: Promise<void> | undefined
let genGate: Promise<void> | undefined
// When set, the GETs (the first load of each group) wait until the test releases them.
let loadGate: Promise<void> | undefined
function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release }
}

// The fake server sanitizes as the real one does: blanks dropped, languages from CSV.
function sanitizeTags(body: Record<string, unknown>): Metadata {
  const out: Metadata = {}
  for (const key of ['artist', 'album', 'genre', 'comment'] as const) {
    const value = typeof body[key] === 'string' ? (body[key] as string).trim() : ''
    if (value) out[key] = value
  }
  const raw = body.languages
  const list = (typeof raw === 'string' ? raw.split(',') : Array.isArray(raw) ? raw : [])
    .map((c: string) => c.trim())
    .filter(Boolean)
  if (list.length) out.languages = [...new Set(list)]
  return out
}

// When set, the catalog answers only once the test releases it; catalogError fakes an unreachable Gateway.
let catalogGate: Promise<void> | undefined
let catalogError: string | undefined
let catalogModels: typeof catalog.models | undefined
registerEndpoint('/api/tts/catalog', defineEventHandler(async () => {
  // As of the request: a later change in the test must not reach an answer already under way.
  const answer = catalogError
    ? { ...catalog, models: [], voicesByModel: {}, catalogError }
    : { ...catalog, models: catalogModels ?? catalog.models }
  await catalogGate
  return answer
}))
registerEndpoint(
  '/api/settings/defaults',
  defineEventHandler(async (event) => {
    const method = getMethod(event)
    if (method === 'PUT') {
      const body = (await readBody<Record<string, unknown>>(event)) ?? {}
      tagPuts.push(body)
      await tagGate
      if (tagPutFails) {
        event.node.res.statusCode = 500
        return { error: { code: 'INTERNAL', message: 'boom' } }
      }
      defaultTags = sanitizeTags(body)
    } else if (method === 'DELETE') {
      tagDeletes++
      defaultTags = {}
    } else {
      await loadGate
    }
    return { defaultTags }
  }),
)
registerEndpoint(
  '/api/settings/generation-defaults',
  defineEventHandler(async (event) => {
    const method = getMethod(event)
    if (method === 'PUT') {
      const body = (await readBody<GenerationDefaults>(event)) ?? {}
      genPuts.push(body)
      await genGate
      if (genPutFails) {
        event.node.res.statusCode = 500
        return { error: { code: 'INTERNAL', message: 'boom' } }
      }
      generationDefaults = Object.fromEntries(Object.entries(body).filter(([, v]) => v)) as GenerationDefaults
    } else if (method === 'DELETE') {
      genDeletes++
      generationDefaults = {}
    } else {
      await loadGate
    }
    return { generationDefaults }
  }),
)
// The Connection section on the same page loads too; it only needs answers.
// #242: once the address or the key is saved or removed there, or Retest runs, the Gateway answers `catalogErrorAfter`.
let catalogErrorAfter: string | undefined
const connectionAnswer = (answer: Record<string, unknown>) => defineEventHandler((event) => {
  if (getMethod(event) !== 'GET') catalogError = catalogErrorAfter
  return answer
})
registerEndpoint('/api/settings/openai-key', connectionAnswer({ configured: true, masked: 'sk-••••a3F9', source: 'ui', secretConfigured: true }))
registerEndpoint('/api/settings/openai-key/test', connectionAnswer({ ok: true }))
registerEndpoint('/api/settings/openai-base-url', connectionAnswer({ baseUrl: 'http://localhost:4000/v1', source: 'ui' }))

function reset() {
  defaultTags = { artist: 'EchoRecall', album: 'Magyar nyelvleckék', genre: 'Speech', languages: ['hun', 'eng'] }
  generationDefaults = { voiceId: 'coral', model: 'gpt-4o-mini-tts', format: 'mp3' }
  tagPuts = []
  tagDeletes = 0
  genPuts = []
  genDeletes = 0
  tagPutFails = false
  genPutFails = false
  tagGate = undefined
  genGate = undefined
  loadGate = undefined
  catalogGate = undefined
  catalogError = undefined
  catalogErrorAfter = undefined
  catalogModels = undefined
}
reset()

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  reset()
  localStorage.clear()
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

const section = (w: VueWrapper) => w.find('section#defaults')
const saveState = (w: VueWrapper) => w.find('[data-test="settings-save-status"]').attributes('data-state')
const inputValue = (w: VueWrapper, testId: string) =>
  (section(w).find(`[data-test="${testId}"]`).element as HTMLInputElement).value
const chips = (w: VueWrapper) => section(w).findAll('[data-test="default-language-chip"]').map((c) => c.text())

async function choose(w: VueWrapper, testId: string, value: string) {
  w.findAllComponents({ name: 'USelectMenu' })
    .find((c) => c.attributes('data-test') === testId || c.find(`[data-test="${testId}"]`).exists())!
    .vm.$emit('update:modelValue', value)
  await settle()
}

async function mountPage() {
  wrapper = await mountSuspended(SettingsPage, { route: '/settings' })
  await waitFor(() => inputValue(wrapper!, 'default-artist') !== '')
  return wrapper
}

describe('Settings — Defaults (#148)', () => {
  it('locks both groups until their saved values have loaded, so nothing blank is saved (#153)', async () => {
    const load = gate()
    loadGate = load.promise
    wrapper = await mountSuspended(SettingsPage, { route: '/settings' })
    await settle()
    const w = wrapper
    const selectDisabled = (testId: string) =>
      w.findAllComponents({ name: 'USelectMenu' })
        .find((c) => c.attributes('data-test') === testId || c.find(`[data-test="${testId}"]`).exists())!
        .props('disabled')

    expect(section(w).find('[data-test="default-artist"]').attributes('disabled')).toBeDefined()
    expect(selectDisabled('gen-default-voice')).toBe(true)
    // Even if a value reaches the controls, nothing is sent before the load.
    await section(w).find('[data-test="default-artist"]').setValue('Typed too early')
    await section(w).find('[data-test="default-artist"]').trigger('blur')
    await choose(w, 'gen-default-voice', 'nova')
    expect(tagPuts).toEqual([])
    expect(genPuts).toEqual([])

    load.release()
    await waitFor(() => inputValue(w, 'default-artist') === 'EchoRecall')
    expect(section(w).find('[data-test="default-artist"]').attributes('disabled')).toBeUndefined()
    expect(selectDisabled('gen-default-voice')).toBe(false)
  })

  it('shows the saved voice defaults and default Tags', async () => {
    const w = await mountPage()
    const s = section(w)
    expect(s.find('[data-test="gen-default-voice"]').text()).toContain('Coral')
    expect(s.find('[data-test="gen-default-model"]').text()).toContain('gpt-4o-mini-tts')
    expect(s.find('[data-test="gen-default-format"]').text()).toContain('MP3')
    expect(inputValue(w, 'default-artist')).toBe('EchoRecall')
    expect(inputValue(w, 'default-album')).toBe('Magyar nyelvleckék')
    expect(inputValue(w, 'default-genre')).toBe('Speech')
    expect(inputValue(w, 'default-comment')).toBe('')
    expect(chips(w)).toEqual(['hun', 'eng'])
    // No Save button: everything saves on its own.
    expect(s.find('[data-test="default-save"]').exists()).toBe(false)
    expect(s.find('[data-test="gen-default-save"]').exists()).toBe(false)
  })
  it('saves a voice default on choice; the indicator confirms it and a reload shows it', async () => {
    let w = await mountPage()
    await choose(w, 'gen-default-voice', 'omni-anna')
    await waitFor(() => genPuts.length === 1 && saveState(w) === 'saved')
    expect(genPuts).toEqual([{ voiceId: 'omni-anna', model: 'gpt-4o-mini-tts', format: 'mp3' }])
    expect(saveState(w)).toBe('saved')

    await choose(w, 'gen-default-model', 'voicestudio-omnivoice')
    await choose(w, 'gen-default-format', 'wav')
    await waitFor(() => genPuts.length === 3)
    expect(genPuts[2]).toEqual({ voiceId: 'omni-anna', model: 'voicestudio-omnivoice', format: 'wav' })

    w.unmount()
    w = await mountPage()
    expect(section(w).find('[data-test="gen-default-voice"]').text()).toContain('Anna (OmniVoice)')
    expect(section(w).find('[data-test="gen-default-model"]').text()).toContain('voicestudio-omnivoice')
    expect(section(w).find('[data-test="gen-default-format"]').text()).toContain('WAV')
  })

  it('"No default" clears just that default; clearing the model clears the voice too (#231)', async () => {
    const w = await mountPage()
    // The "No default" item's value is the component's sentinel ('' would keep the menu shut).
    await choose(w, 'gen-default-format', '__none__')
    await waitFor(() => genPuts.length === 1 && saveState(w) === 'saved')
    expect(genPuts[0]).toEqual({ voiceId: 'coral', model: 'gpt-4o-mini-tts' })

    await choose(w, 'gen-default-model', '__none__')
    await waitFor(() => genPuts.length === 2 && saveState(w) === 'saved')
    expect(genPuts[1]).toEqual({})
    expect(section(w).find('[data-test="gen-default-model"]').text()).toContain('Nincs alapérték')
    expect(section(w).find('[data-test="gen-default-voice"]').text()).toContain('Nincs alapérték')
  })

  describe('a default voice only together with a default model (#231)', () => {
    const voiceMenu = (w: VueWrapper) =>
      w.findAllComponents({ name: 'USelectMenu' }).find((c) => c.find('[data-test="gen-default-voice"]').exists())!
    const voiceIds = (w: VueWrapper) => (voiceMenu(w).props('items') as { id: string }[]).map((i) => i.id)

    it('offers no default voice without a default model', async () => {
      generationDefaults = { format: 'mp3' }
      const w = await mountPage()
      expect(voiceMenu(w).props('disabled')).toBe(true)
      await choose(w, 'gen-default-model', 'gpt-4o-mini-tts')
      expect(voiceMenu(w).props('disabled')).toBe(false)
    })

    it("offers the default model's voices, else the built-in ones", async () => {
      const w = await mountPage()
      expect(voiceIds(w)).toEqual(['__none__', 'coral', 'nova'])
      generationDefaults = { voiceId: 'omni-anna', model: 'voicestudio-omnivoice' }
      w.unmount()
      const v = await mountPage()
      expect(voiceIds(v)).toEqual(['__none__', 'omni-anna'])
    })

    it("saves the new model's first voice with it when its list lacks the voice", async () => {
      const w = await mountPage()
      await choose(w, 'gen-default-model', 'voicestudio-omnivoice')
      await waitFor(() => genPuts.length === 1 && saveState(w) === 'saved')
      expect(genPuts).toEqual([{ voiceId: 'omni-anna', model: 'voicestudio-omnivoice', format: 'mp3' }])
      expect(section(w).find('[data-test="gen-default-voice"]').text()).toContain('Anna (OmniVoice)')
    })

    it('keeps a voice saved earlier without a model until the voice or model changes', async () => {
      generationDefaults = { voiceId: 'nova', format: 'mp3' }
      const w = await mountPage()
      expect(section(w).find('[data-test="gen-default-voice"]').text()).toContain('Nova')
      await choose(w, 'gen-default-format', 'wav')
      await waitFor(() => genPuts.length === 1 && saveState(w) === 'saved')
      expect(genPuts[0]).toEqual({ voiceId: 'nova', format: 'wav' })

      await choose(w, 'gen-default-model', 'voicestudio-omnivoice')
      await waitFor(() => genPuts.length === 2 && saveState(w) === 'saved')
      expect(genPuts[1]).toEqual({ voiceId: 'omni-anna', model: 'voicestudio-omnivoice', format: 'wav' })
    })

    it('keeps the voice when the Gateway cannot be reached', async () => {
      catalogError = 'UNREACHABLE'
      generationDefaults = { voiceId: 'nova', model: 'gpt-4o-mini-tts' }
      const w = await mountPage()
      await choose(w, 'gen-default-model', 'voicestudio-omnivoice')
      await waitFor(() => genPuts.length === 1 && saveState(w) === 'saved')
      expect(genPuts[0]).toEqual({ voiceId: 'nova', model: 'voicestudio-omnivoice' })
    })

    it('keeps a saved model the Gateway no longer offers, marked (#241)', async () => {
      generationDefaults = { model: 'tts-1' }
      const w = await mountPage()
      await waitFor(() => section(w).find('[data-test="gen-default-model-gone"]').exists())
      const menu = w.findAllComponents({ name: 'USelectMenu' })
        .find((c) => c.attributes('data-test') === 'gen-default-model' || c.find('[data-test="gen-default-model"]').exists())!
      expect((menu.props('items') as { id: string }[][]).map((g) => g.map((i) => i.id)))
        .toEqual([['__none__', 'gpt-4o-mini-tts', 'voicestudio-omnivoice'], ['tts-1']])
      expect(menu.text()).toContain('tts-1 már nem elérhető')
      expect(section(w).find('[data-test="gen-default-model-gone"]').text()).toBe('már nem elérhető')
    })

    it('does not mark the saved model while the Gateway cannot be reached', async () => {
      catalogError = 'UNREACHABLE'
      generationDefaults = { model: 'tts-1' }
      const w = await mountPage()
      await settle()
      expect(section(w).find('[data-test="gen-default-model-gone"]').exists()).toBe(false)
    })

    it('shuts the model menu until the voice lists have loaded', async () => {
      const lists = gate()
      catalogGate = lists.promise
      const w = await mountPage()
      const modelMenu = () =>
        w.findAllComponents({ name: 'USelectMenu' }).find((c) => c.find('[data-test="gen-default-model"]').exists())!
      expect(modelMenu().props('disabled')).toBe(true)
      lists.release()
      await waitFor(() => modelMenu().props('disabled') === false)
      expect(modelMenu().props('disabled')).toBe(false)
    })

    it('puts both the model and its voice back when their save fails', async () => {
      genPutFails = true
      const w = await mountPage()
      await choose(w, 'gen-default-model', 'voicestudio-omnivoice')
      await waitFor(() => saveState(w) === 'error')
      expect(genPuts[0]).toEqual({ voiceId: 'omni-anna', model: 'voicestudio-omnivoice', format: 'mp3' })
      expect(section(w).find('[data-test="gen-default-model"]').text()).toContain('gpt-4o-mini-tts')
      expect(section(w).find('[data-test="gen-default-voice"]').text()).toContain('Coral')
    })

    it('saves a typed-in voice id that is in no list', async () => {
      const w = await mountPage()
      const menu = voiceMenu(w)
      menu.vm.$emit('update:searchTerm', 'my-voice_1')
      await settle()
      expect(menu.props('createItem')).toBe('always')
      menu.vm.$emit('create', 'my-voice_1')
      await waitFor(() => genPuts.length === 1 && saveState(w) === 'saved')
      expect(genPuts[0]).toEqual({ voiceId: 'my-voice_1', model: 'gpt-4o-mini-tts', format: 'mp3' })
      // Not offered for an invalid id, nor for a listed voice's name in other case.
      menu.vm.$emit('update:searchTerm', 'NOVA')
      await settle()
      expect(menu.props('createItem')).toBe(false)
      menu.vm.$emit('update:searchTerm', 'bad id!')
      await settle()
      expect(menu.props('createItem')).toBe(false)
    })
  })
  describe('why the Model menu offers no model (#242)', () => {
    const hint = (w: VueWrapper) => section(w).find('[data-test="gen-default-model-hint"]')

    it.each([
      ['NO_BASE_URL', 'Nincs választható modell: hiányzik az átjáró címe.'],
      ['NO_KEY', 'Nincs választható modell: hiányzik az API-kulcs.'],
      ['UNAUTHORIZED', 'Nincs választható modell: az átjáró elutasította a kulcsot.'],
      ['UNREACHABLE', 'Nincs választható modell: az átjáró nem érhető el.'],
      ['TIMEOUT', 'Nincs választható modell: az átjáró nem érhető el.'],
      ['UNKNOWN', 'Nincs választható modell: az átjáró nem érhető el.'],
    ])('%s', async (code, text) => {
      catalogError = code
      const w = await mountPage()
      await waitFor(() => hint(w).exists())
      expect(hint(w).text()).toBe(text)
    })

    it('no speech model', async () => {
      catalogModels = []
      const w = await mountPage()
      await waitFor(() => hint(w).exists())
      expect(hint(w).text()).toBe('Nincs választható modell: az átjáró nem kínál beszédmodellt.')
    })

    it('says nothing while the models load, nor while the Gateway offers some', async () => {
      const lists = gate()
      catalogGate = lists.promise
      const w = await mountPage()
      expect(hint(w).exists()).toBe(false)
      lists.release()
      await waitFor(() => selectMenu(w, 'gen-default-model').props('disabled') === false)
      expect(selectMenu(w, 'gen-default-model').props('disabled')).toBe(false)
      expect(hint(w).exists()).toBe(false)
    })

    const saveUrl = async (w: VueWrapper) => {
      const input = w.find('[data-test="base-url-input"]')
      await input.setValue('http://localhost:5000/v1')
      await input.trigger('keydown', { key: 'Enter' })
    }
    it.each([
      ['a saved address', saveUrl],
      ['a saved key', async (w: VueWrapper) => {
        await w.find('[data-test="key-replace"]').trigger('click')
        await settle()
        await w.find('[data-test="key-input"]').setValue('sk-new')
        await w.find('[data-test="key-input"]').trigger('keydown', { key: 'Enter' })
      }],
      ['Retest', (w: VueWrapper) => w.find('[data-test="key-test"]').trigger('click')],
    ])('asks the Gateway again after %s', async (_, act) => {
      catalogError = 'UNAUTHORIZED'
      const w = await mountPage()
      await waitFor(() => hint(w).exists())
      await act(w)
      await waitFor(() => !hint(w).exists() && selectMenu(w, 'gen-default-model').props('disabled') === false)
      expect(hint(w).exists()).toBe(false)
      expect(selectMenu(w, 'gen-default-model').props('items')).toContainEqual(expect.objectContaining({ id: 'voicestudio-omnivoice' }))
    })

    it('says why once the key is removed', async () => {
      catalogErrorAfter = 'NO_KEY'
      const w = await mountPage()
      await w.find('[data-test="key-clear"]').trigger('click')
      await settle()
      w.findAllComponents({ name: 'ConfirmDialog' }).find((d) => d.props('open'))!.vm.$emit('confirm')
      await waitFor(() => hint(w).exists())
      expect(hint(w).text()).toBe('Nincs választható modell: hiányzik az API-kulcs.')
    })

    it('says why once the address is removed', async () => {
      catalogErrorAfter = 'NO_BASE_URL'
      const w = await mountPage()
      const input = w.find('[data-test="base-url-input"]')
      await waitFor(() => (input.element as HTMLInputElement).value !== '')
      await input.setValue('')
      await input.trigger('keydown', { key: 'Enter' })
      await waitFor(() => hint(w).exists())
      expect(hint(w).text()).toBe('Nincs választható modell: hiányzik az átjáró címe.')
    })

    it('ignores the old address answering after the new one', async () => {
      catalogError = 'UNREACHABLE'
      const slow = gate()
      catalogGate = slow.promise
      const w = await mountPage()
      catalogGate = undefined
      await saveUrl(w)
      await waitFor(() => selectMenu(w, 'gen-default-model').props('disabled') === false)
      slow.release()
      await new Promise((resolve) => setTimeout(resolve, 20))
      await settle()
      expect(hint(w).exists()).toBe(false)
      expect(selectMenu(w, 'gen-default-model').props('items')).toContainEqual(expect.objectContaining({ id: 'voicestudio-omnivoice' }))
    })
  })

  it('saves a default Tag on blur or Enter, and nothing when the value is unchanged', async () => {
    let w = await mountPage()
    const artist = section(w).find('[data-test="default-artist"]')
    await artist.trigger('blur')
    await settle()
    expect(tagPuts).toHaveLength(0)

    await artist.setValue('Peter')
    await artist.trigger('blur')
    await waitFor(() => tagPuts.length === 1 && saveState(w) === 'saved')
    expect(tagPuts[0]).toEqual({
      artist: 'Peter', album: 'Magyar nyelvleckék', genre: 'Speech', comment: '', languages: 'hun, eng',
    })

    const comment = section(w).find('[data-test="default-comment"]')
    await comment.setValue('B1')
    await comment.trigger('keydown', { key: 'Enter' })
    await comment.trigger('blur')
    await waitFor(() => tagPuts.length >= 2 && saveState(w) === 'saved')
    await settle()
    expect(tagPuts).toHaveLength(2)
    expect(tagPuts[1]).toMatchObject({ comment: 'B1' })

    w.unmount()
    w = await mountPage()
    expect(inputValue(w, 'default-artist')).toBe('Peter')
    expect(inputValue(w, 'default-comment')).toBe('B1')
  })

  it('edits Languages as chips and saves them as the comma-separated list', async () => {
    const w = await mountPage()
    const input = section(w).find('[data-test="default-languages"]')
    await input.setValue('deu')
    await input.trigger('keydown', { key: 'Enter' })
    await waitFor(() => tagPuts.length === 1 && saveState(w) === 'saved')
    expect(tagPuts[0]!.languages).toBe('hun, eng, deu')
    expect(chips(w)).toEqual(['hun', 'eng', 'deu'])

    await section(w).findAll('[data-test="default-language-remove"]')[0]!.trigger('click')
    await waitFor(() => tagPuts.length === 2)
    expect(tagPuts[1]!.languages).toBe('eng, deu')
    expect(defaultTags.languages).toEqual(['eng', 'deu'])
    expect(chips(w)).toEqual(['eng', 'deu'])
  })

  it('shows a failed save on the indicator and under the Tags', async () => {
    tagPutFails = true
    const w = await mountPage()
    const genre = section(w).find('[data-test="default-genre"]')
    await genre.setValue('Audiobook')
    await genre.trigger('blur')
    await waitFor(() => saveState(w) === 'error')
    expect(saveState(w)).toBe('error')
    expect(section(w).find('[data-test="default-error"]').attributes('role')).toBe('alert')
  })

  it('resets all defaults only after the confirm dialog; both groups empty and save', async () => {
    const w = await mountPage()
    const dialogButton = (name: string) =>
      w.findAllComponents({ name: 'UButton' }).find((b) => b.attributes('data-test') === name)!

    await section(w).find('[data-test="defaults-reset"]').trigger('click')
    await settle()
    expect(document.body.querySelector('[data-test="confirm-dialog"]')?.textContent).toContain(
      'Visszaállítod az összes alapértéket?',
    )
    await dialogButton('confirm-cancel').trigger('click')
    await settle()
    expect(tagDeletes + genDeletes).toBe(0)

    await section(w).find('[data-test="defaults-reset"]').trigger('click')
    await settle()
    await dialogButton('confirm-ok').trigger('click')
    await waitFor(() => tagDeletes === 1 && genDeletes === 1 && saveState(w) === 'saved')

    expect(saveState(w)).toBe('saved')
    expect(defaultTags).toEqual({})
    expect(generationDefaults).toEqual({})
    expect(inputValue(w, 'default-artist')).toBe('')
    expect(chips(w)).toEqual([])
    expect(section(w).find('[data-test="gen-default-voice"]').text()).toContain('Nincs alapérték')
    expect(section(w).find('[data-test="defaults-reset"]').attributes('disabled')).toBeDefined()
  })
  it('keeps a voice choice made while the previous one is still saving', async () => {
    const w = await mountPage()
    const slow = gate()
    genGate = slow.promise
    await choose(w, 'gen-default-voice', 'omni-anna')
    await choose(w, 'gen-default-model', 'voicestudio-omnivoice')
    genGate = undefined
    slow.release()
    await waitFor(() => genPuts.length === 2 && saveState(w) === 'saved')

    expect(genPuts[1]).toEqual({ voiceId: 'omni-anna', model: 'voicestudio-omnivoice', format: 'mp3' })
    expect(generationDefaults).toEqual({ voiceId: 'omni-anna', model: 'voicestudio-omnivoice', format: 'mp3' })
    expect(section(w).find('[data-test="gen-default-model"]').text()).toContain('voicestudio-omnivoice')
  })

  it('keeps a Tag typed while the previous Tags are still saving', async () => {
    const w = await mountPage()
    const slow = gate()
    tagGate = slow.promise
    const artist = section(w).find('[data-test="default-artist"]')
    await artist.setValue('Peter')
    await artist.trigger('blur')
    await settle()
    const album = section(w).find('[data-test="default-album"]')
    await album.setValue('B1 leckék')
    tagGate = undefined
    slow.release()
    await waitFor(() => tagPuts.length === 1 && saveState(w) === 'saved')
    expect(inputValue(w, 'default-album')).toBe('B1 leckék')

    await album.trigger('blur')
    await waitFor(() => tagPuts.length === 2 && saveState(w) === 'saved')
    expect(defaultTags).toMatchObject({ artist: 'Peter', album: 'B1 leckék' })
  })

  it('puts a voice default back when its save fails, so the same choice can be retried', async () => {
    genPutFails = true
    const w = await mountPage()
    await choose(w, 'gen-default-voice', 'nova')
    await waitFor(() => saveState(w) === 'error')
    expect(section(w).find('[data-test="gen-default-voice"]').text()).toContain('Coral')
    expect(section(w).find('[data-test="gen-default-error"]').attributes('role')).toBe('alert')

    genPutFails = false
    await choose(w, 'gen-default-voice', 'nova')
    await waitFor(() => genPuts.length === 2 && saveState(w) === 'saved')
    expect(generationDefaults.voiceId).toBe('nova')
    expect(section(w).find('[data-test="gen-default-voice"]').text()).toContain('Nova')
  })

  describe('on /generate', () => {
    const GenerateHost = defineComponent({
      setup: () => () => h(UApp, null, { default: () => h(GeneratePage) }),
    })
    async function mountGenerate() {
      wrapper = await mountSuspended(GenerateHost)
      for (let i = 0; i < 6; i++) await flushPromises()
      return wrapper
    }
    async function addItem(w: VueWrapper) {
      const box = w.find('[data-test="add-text-input"]')
      await box.setValue('Szia!')
      await box.trigger('keydown', { key: 'Enter', metaKey: true })
      await flushPromises()
      const panel = w.findComponent({ name: 'QueuePanel' })
      return (panel.props('items') as { metadata: Metadata }[]).at(-1)!
    }
    const composer = (w: VueWrapper) => w.findComponent({ name: 'Composer' })

    async function changeDefaults() {
      const w = await mountPage()
      const album = section(w).find('[data-test="default-album"]')
      await album.setValue('B1 leckék')
      await album.trigger('blur')
      await choose(w, 'gen-default-voice', 'nova')
      await choose(w, 'gen-default-format', 'wav')
      await waitFor(() => tagPuts.length === 1 && genPuts.length === 2 && saveState(w) === 'saved')
      w.unmount()
      wrapper = undefined
    }

    it('prefills the next new Queue item with the changed defaults', async () => {
      await changeDefaults()
      const g = await mountGenerate()
      expect(composer(g).props('voiceId')).toBe('nova')
      expect(composer(g).props('format')).toBe('wav')
      const item = await addItem(g)
      expect(item.metadata).toMatchObject({ artist: 'EchoRecall', album: 'B1 leckék', genre: 'Speech', languages: ['hun', 'eng'] })
    })

    it('keeps the last-used voice settings over the changed defaults; the Tags still prefill', async () => {
      localStorage.setItem('echorecall:viewprefs:genSettings', JSON.stringify({ voiceId: 'omni-anna', format: 'mp3' }))
      await changeDefaults()
      const g = await mountGenerate()
      expect(composer(g).props('voiceId')).toBe('omni-anna')
      expect(composer(g).props('format')).toBe('mp3')
      const item = await addItem(g)
      expect(item.metadata).toMatchObject({ album: 'B1 leckék' })
    })
  })
})
