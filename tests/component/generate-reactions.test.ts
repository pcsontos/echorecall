import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineEventHandler, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption } from './select-menu'

// The Reactions menu (pcsontos/issue-tracker#207), tested at the page seam (#113): mount
// /generate and fake only the HTTP API.

const OMNIVOICE = 'VoiceStudio-OmniVoice'

registerEndpoint('/api/tts/catalog', () => ({
  voices: [{ id: 'nova', label: 'Nova', source: 'builtin' }],
  models: [
    { id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' },
    { id: OMNIVOICE, label: OMNIVOICE, source: 'gateway' },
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

async function mountPage(model?: string) {
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  if (model) await pickOption(wrapper, 'model', model)
  return wrapper
}

const trigger = (w: VueWrapper) => w.find('[data-test="reactions"]')
const input = (w: VueWrapper) => w.find<HTMLTextAreaElement>('[data-test="add-text-input"]')

/** Open the menu and return its items (it teleports, so reach it through this wrapper). */
async function openMenu(w: VueWrapper) {
  await trigger(w).trigger('keydown', { key: 'Enter' })
  await settle()
  return w.findComponent({ name: 'ReactionsMenu' }).findComponent({ name: 'DropdownMenuContent' })
    .findAll<HTMLElement>('[role="menuitem"]')
}

describe('Generate: Reactions', () => {
  it('lists all 13 Reactions with a name and the exact spelling', async () => {
    const w = await mountPage(OMNIVOICE)
    const rows = (await openMenu(w)).map((i) => i.text())
    expect(rows.map((r) => r.match(/\[.*\]$/)?.[0])).toEqual([
      '[laughter]', '[sigh]', '[confirmation-en]', '[dissatisfaction-hnn]',
      '[question-en]', '[question-ah]', '[question-oh]', '[question-ei]', '[question-yi]',
      '[surprise-ah]', '[surprise-oh]', '[surprise-wa]', '[surprise-yo]',
    ])
    expect(rows[0]).toMatch(/^Nevetés/)
    expect(rows.join()).not.toContain('shell.') // no missing translation
  })

  it('inserts the chosen Reaction at the cursor, keeps a selection, and returns focus to the text', async () => {
    const w = await mountPage(OMNIVOICE)
    await input(w).setValue('Jó napot!')
    input(w).element.setSelectionRange(0, 2)
    ;(await openMenu(w))[1]!.element.click()
    await settle()

    expect(input(w).element.value).toBe('Jó[sigh] napot!')
    expect(document.activeElement).toBe(input(w).element)
    // Not checked: the caret lands after the Reaction. happy-dom's setRangeText('end') misplaces it.
    expect(w.find('[data-test="script-charcount"]').text()).toMatch(/^15 /)
  })

  it('is disabled with a reason unless the model id contains "omnivoice"', async () => {
    const w = await mountPage()
    expect(trigger(w).attributes('aria-disabled')).toBe('true')
    await trigger(w).trigger('keydown', { key: 'Enter' })
    await trigger(w).trigger('focus')
    await settle()
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('OmniVoice')

    await pickOption(w, 'model', OMNIVOICE)
    expect(trigger(w).attributes('aria-disabled')).toBeUndefined()
  })

  it('sends a hand-typed Reaction unchanged to any model, and leaves it out of the title', async () => {
    const w = await mountPage()
    await input(w).setValue('Szia [laughter] világ')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()
    expect(posted[0]!.text).toBe('Szia [laughter] világ')
    expect(posted[0]!.metadata.title).toBe('Szia világ')
  })
})
