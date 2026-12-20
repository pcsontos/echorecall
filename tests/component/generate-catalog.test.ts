import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { createError, defineEventHandler } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { selectMenu } from './select-menu'

// The Gateway discovery notice on Generate (#154): when the speech catalog could not
// load the Gateway voices and models, a non-blocking notice says the built-in list is in
// use. Tested at the page seam, faking only the HTTP API.

const builtinOnly = {
  voices: [
    { id: 'coral', label: 'Coral', source: 'builtin' },
    { id: 'nova', label: 'Nova', source: 'builtin' },
  ],
  models: [{ id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' }],
  voicesByModel: {},
  rates: {},
}
const withGateway = {
  ...builtinOnly,
  models: [
    ...builtinOnly.models,
    { id: 'voicestudio-omnivoice', label: 'voicestudio-omnivoice', source: 'gateway', provider: 'gateway' },
  ],
}

// What GET /api/tts/catalog answers: a payload, or a failed request.
let catalogResponse: Record<string, unknown> | 'fail' = withGateway

registerEndpoint('/api/tts/catalog', defineEventHandler(() => {
  if (catalogResponse === 'fail') throw createError({ statusCode: 500, statusMessage: 'boom' })
  return catalogResponse
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({ generationDefaults: {} }))

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  catalogResponse = withGateway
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

const notice = (w: VueWrapper) => w.find('[data-test="catalog-notice"]')
const status = (w: VueWrapper) => w.find('[data-test="catalog-status"]')
const menuIds = (w: VueWrapper, select: 'voice' | 'model') =>
  (selectMenu(w, select).props('items') as { id: string }[]).map((i) => i.id)

describe('Generate: Gateway discovery notice', () => {
  it('says so when the Gateway rejected the key, and the built-ins stay selectable', async () => {
    catalogResponse = { ...builtinOnly, catalogError: 'UNAUTHORIZED' }
    const w = await mountPage()

    expect(notice(w).exists()).toBe(true)
    // Screen readers hear the text once, from the status region, not from the notice too.
    expect(notice(w).attributes('aria-hidden')).toBe('true')
    // The status region is always on the page, so screen readers announce the notice.
    expect(status(w).attributes('role')).toBe('status')
    expect(status(w).text()).toContain('A beszédátjáró elutasította az API-kulcsot')
    expect(menuIds(w, 'voice')).toEqual(['coral', 'nova'])
    expect(menuIds(w, 'model')).toEqual(['gpt-4o-mini-tts'])
    // Non-blocking: the page is not inert and the Composer still takes text.
    expect(w.find('[data-test="generate"]').attributes('inert')).toBeUndefined()
    await w.find('[data-test="add-text-input"]').setValue('Szia!')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await flushPromises()
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(1)
  })

  it('says so when the catalog request itself fails', async () => {
    catalogResponse = 'fail'
    const w = await mountPage()

    expect(notice(w).exists()).toBe(true)
    expect(status(w).text()).toContain('A beszédátjáró extra hangjai és modelljei nem tölthetők be')
    expect(menuIds(w, 'voice')).toContain('coral')
    expect(menuIds(w, 'model')).toContain('gpt-4o-mini-tts')
  })

  it('shows no notice when discovery succeeds', async () => {
    const w = await mountPage()

    expect(notice(w).exists()).toBe(false)
    expect(status(w).text()).toBe('')
    expect(menuIds(w, 'model')).toContain('voicestudio-omnivoice')
  })
})
