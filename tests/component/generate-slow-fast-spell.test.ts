import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineEventHandler, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption } from './select-menu'

// Slow, fast and spell on Generate (pcsontos/issue-tracker#211), tested at the page seam (#113): mount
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


const button = (w: VueWrapper, name: string) => w.find<HTMLButtonElement>(`[data-test="wrap-${name}"]`)
async function press(w: VueWrapper, name: string) {
  button(w, name).element.focus()
  await button(w, name).trigger('click')
  await settle()
}
const selected = ({ element: el }: { element: HTMLTextAreaElement }) => el.value.slice(el.selectionStart, el.selectionEnd)

describe('Generate: slow, fast and spell', () => {
  it.each([
    ['slow', 'Lassú'],
    ['fast', 'Gyors'],
    ['spell', 'Betűzés'],
  ])('wraps the selection, keeps it and returns the focus to the text: %s', async (tag, label) => {
    const w = await mountPage()
    await input(w).setValue('Egy kettő három')
    input(w).element.setSelectionRange(4, 9)
    expect(button(w, tag).text()).toBe(label)
    await press(w, tag)

    expect(input(w).element.value).toBe(`Egy [${tag}]kettő[/${tag}] három`)
    expect(selected(input(w))).toBe('kettő')
    expect(document.activeElement).toBe(input(w).element)
  })

  it('puts the cursor between the tags when nothing is selected', async () => {
    const w = await mountPage()
    await input(w).setValue('Egy ')
    input(w).element.setSelectionRange(4, 4)
    await press(w, 'slow')
    expect(input(w).element.value).toBe('Egy [slow][/slow]')
    expect(input(w).element.selectionStart).toBe(10)
    expect(input(w).element.selectionEnd).toBe(10)
  })

  it('disables slow and fast, but not spell, for gpt-4o-mini-tts and says why', async () => {
    const w = await mountPage()
    await pickOption(w, 'model', 'gpt-4o-mini-tts')
    await input(w).setValue('A')
    for (const tag of ['slow', 'fast']) {
      expect(button(w, tag).attributes('aria-disabled')).toBe('true')
      await button(w, tag).trigger('click')
      expect(input(w).element.value).toBe('A')
      // Focusable, so the keyboard reaches the explanation too.
      expect(button(w, tag).attributes('disabled')).toBeUndefined()
      await button(w, tag).trigger('focus')
      await settle()
      expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('utasításból')
      await button(w, tag).trigger('blur')
      await settle()
    }
    expect(button(w, 'spell').attributes('aria-disabled')).toBeUndefined()

    await input(w).setValue('[slow]A[/slow] B')
    expect(w.findAll('[data-test="markup-warning"]').map((li) => li.text())).toEqual([
      '[slow] – ennél a modellnél nincs hatása, kimarad a szövegből.',
    ])

    await pickOption(w, 'model', 'tts-1')
    expect(button(w, 'slow').attributes('aria-disabled')).toBeUndefined()
    expect(w.findAll('[data-test="markup-warning"]')).toHaveLength(0)
  })

  it('sends the text with its Markup, under a title without it', async () => {
    const w = await mountPage()
    await add(w, 'A [spell]TV[/spell]-ben [slow]lassan[/slow].')
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()
    expect(posted[0]!.text).toBe('A [spell]TV[/spell]-ben [slow]lassan[/slow].')
    expect(posted[0]!.metadata.title).toBe('A TV-ben lassan.')
  })
})
