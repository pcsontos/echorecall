import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineEventHandler, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption, selectMenu } from './select-menu'

// #229: any valid voice id can be typed into the Voice menu on Generate, whichever list is
// shown; an invalid one is not offered. Tested at the page seam, faking only the HTTP API.

registerEndpoint('/api/tts/catalog', () => ({
  voices: [{ id: 'coral', label: 'Coral', source: 'builtin' }],
  models: [
    { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' },
    { id: 'voicestudio-omnivoice', label: 'voicestudio-omnivoice', source: 'gateway', provider: 'gateway' },
  ],
  voicesByModel: { 'voicestudio-omnivoice': [{ id: '9c0d6e10', label: 'Magyar próba', source: 'gateway' }] },
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({ generationDefaults: {} }))
let posted: { voiceId: string; model: string }[] = []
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
  posted = []
  localStorage.clear()
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(GeneratePage) }),
})

async function mountPage() {
  wrapper = await mountSuspended(Host)
  for (let i = 0; i < 6; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 1))
  }
  return wrapper
}

const voice = (w: VueWrapper) => w.findComponent({ name: 'Composer' }).props('voiceId')

/** Type into the Voice menu's search field, then take the "Use …" item if it is offered. */
async function typeVoice(w: VueWrapper, typed: string) {
  const menu = selectMenu(w, 'voice')
  menu.vm.$emit('update:searchTerm', typed)
  await flushPromises()
  const offered = Boolean(selectMenu(w, 'voice').props('createItem'))
  if (offered) selectMenu(w, 'voice').vm.$emit('create', typed)
  await flushPromises()
  return offered
}

describe('Generate: type in any voice id', () => {
  it('generates with a typed id over a model\'s list and keeps it after a reload', async () => {
    const w = await mountPage()
    await pickOption(w, 'model', 'voicestudio-omnivoice')
    expect(await typeVoice(w, '  my-voice/v_1 ')).toBe(true)
    expect(voice(w)).toBe('my-voice/v_1')

    await w.find('[data-test="add-text-input"]').setValue('Hello')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await flushPromises()
    await w.find('[data-test="action-generate"]').trigger('click')
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(posted).toMatchObject([{ voiceId: 'my-voice/v_1', model: 'voicestudio-omnivoice' }])

    w.unmount()
    const again = await mountPage()
    expect(voice(again)).toBe('my-voice/v_1')
  })

  it('does not accept an invalid id', async () => {
    const w = await mountPage()
    expect(await typeVoice(w, 'bad voice!')).toBe(false)
    expect(voice(w)).toBe('coral')
  })

  it('does not offer a listed voice\'s id or name in other case', async () => {
    const w = await mountPage()
    expect(await typeVoice(w, 'Coral')).toBe(false)
    expect(await typeVoice(w, 'CORAL')).toBe(false)
    expect(voice(w)).toBe('coral')
  })
})
