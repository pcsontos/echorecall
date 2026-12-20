import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { selectMenu } from './select-menu'

// #229: any valid voice id can be typed into the Voice menu on Generate, whichever list is
// shown; an invalid one is not offered. Tested at the page seam, faking only the HTTP API.

registerEndpoint('/api/tts/catalog', () => ({
  voices: [{ id: 'coral', label: 'Coral', source: 'builtin' }],
  models: [{ id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' }],
  voicesByModel: {},
  rates: {},
}))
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
  it('uses a typed id for generating and keeps it after a reload', async () => {
    const w = await mountPage()
    expect(await typeVoice(w, '  my-provider/voice_1 ')).toBe(true)
    expect(voice(w)).toBe('my-provider/voice_1')

    await w.find('[data-test="add-text-input"]').setValue('Hello')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await flushPromises()
    expect(w.findComponent({ name: 'QueuePanel' }).props('items')).toMatchObject([{ voiceId: 'my-provider/voice_1' }])

    w.unmount()
    const again = await mountPage()
    expect(voice(again)).toBe('my-provider/voice_1')
  })

  it('does not accept an invalid id', async () => {
    const w = await mountPage()
    expect(await typeVoice(w, 'bad voice!')).toBe(false)
    expect(voice(w)).toBe('coral')
  })
})
