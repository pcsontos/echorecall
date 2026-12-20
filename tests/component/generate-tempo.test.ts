import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { defineEventHandler, readBody } from 'h3'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption } from './select-menu'

// The Tempo pill (pcsontos/issue-tracker#200), tested at the page seam (#113): mount
// /generate and fake only the HTTP API.

registerEndpoint('/api/tts/catalog', () => ({
  voices: [{ id: 'nova', label: 'Nova', source: 'builtin' }],
  models: [
    { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' },
    { id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' },
  ],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
// When set, GET /api/settings/generation-defaults waits until the test releases it.
let configuredGate: Promise<void> | undefined
registerEndpoint('/api/settings/generation-defaults', async () => {
  await configuredGate
  return { generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' } }
})
let posted: { text: string; speed?: number }[] = []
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
  configuredGate = undefined
  posted = []
  vi.restoreAllMocks()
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

/** Click a button by its data-test, found through this wrapper (the popover teleports). */
async function click(w: VueWrapper, dataTest: string) {
  await w.findAllComponents({ name: 'UButton' }).find((b) => b.attributes('data-test') === dataTest)!.trigger('click')
  await settle()
}

async function addText(w: VueWrapper, text: string) {
  await w.find('[data-test="add-text-input"]').setValue(text)
  await click(w, 'add-text-submit')
}

const pill = (w: VueWrapper) => w.find('[data-test="tempo"]')
const slider = (w: VueWrapper) => w.findComponent({ name: 'TempoPill' }).findComponent({ name: 'SliderThumb' })
const metas = (w: VueWrapper) => w.findAll('[data-test="queue-row-meta"]').map((p) => p.text())

async function pickTempo(w: VueWrapper, preset: string) {
  await click(w, 'tempo')
  await click(w, `tempo-preset-${preset}`)
  await click(w, 'tempo') // close
}

describe('Generate: Tempo', () => {
  it('a changed Tempo reaches only new Queue items, which show it and send it', async () => {
    const w = await mountPage()
    expect(pill(w).text()).toBe('1×')
    expect(pill(w).attributes('data-changed')).toBe('false')
    await addText(w, 'first')
    await pickTempo(w, '1.25')
    expect(pill(w).text()).toBe('1.25×')
    expect(pill(w).attributes('data-changed')).toBe('true')
    await addText(w, 'second')

    expect(metas(w)[0]).toMatch(/^Nova · mp3 · \$/)
    expect(metas(w)[1]).toMatch(/^Nova · mp3 · 1\.25× · \$/)

    await click(w, 'action-generate')
    expect(posted.map((b) => b.text)).toEqual(['first', 'second'])
    expect(posted[0]).not.toHaveProperty('speed')
    expect(posted[1]!.speed).toBe(1.25)
  })

  it('"Apply voice bar" writes the Tempo to the selected items only', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await pickTempo(w, '0.75')
    await w.findAll('[data-test="queue-row-checkbox"]')[1]!.trigger('click')
    await settle()
    await click(w, 'queue-apply-voice-bar')

    expect(metas(w)[0]).not.toContain('×')
    expect(metas(w)[1]).toContain('0.75×')
  })

  it('the slider runs from 0.25× to 4× with 1× in the middle, and speaks the Tempo', async () => {
    const w = await mountPage()
    await click(w, 'tempo')
    const thumb = slider(w)
    expect(thumb.attributes('aria-label')).toBe('Tempó')
    expect(thumb.attributes('aria-valuetext')).toBe('1×')
    const at = (name: string) => Number(thumb.attributes(`aria-value${name}`))
    expect(at('now')).toBe((at('min') + at('max')) / 2)

    await thumb.trigger('keydown', { key: 'Home' })
    await settle()
    expect(pill(w).text()).toBe('0.25×')
    expect(thumb.attributes('aria-valuetext')).toBe('0.25×')

    // Every arrow press moves the Tempo: rounding never leaves the thumb stuck.
    let previous = 0.25
    while (previous < 4) {
      await thumb.trigger('keydown', { key: 'ArrowRight' })
      await flushPromises()
      const next = Number.parseFloat(pill(w).text())
      expect(next).toBeGreaterThan(previous)
      previous = next
    }
    expect(pill(w).text()).toBe('4×')

    await click(w, 'tempo-reset')
    expect(pill(w).text()).toBe('1×')
  })

  it('remembers the last Tempo in this browser', async () => {
    let w = await mountPage()
    await pickTempo(w, '1.5')
    w.unmount()

    w = await mountPage()
    expect(pill(w).text()).toBe('1.5×')
  })

  it('gives an item added while the settings are still loading the remembered Tempo', async () => {
    localStorage.setItem('echorecall:viewprefs:genSettings', JSON.stringify({ speed: 1.5 }))
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    const w = await mountPage()
    await addText(w, 'early')
    release()
    await settle()
    expect(metas(w)[0]).toContain('1.5×')
  })

  it('is disabled with an explanation for gpt-4o-mini-tts, which is sent no speed', async () => {
    const w = await mountPage()
    await pickTempo(w, '1.5')
    await pickOption(w, 'model', 'gpt-4o-mini-tts')
    await settle()

    expect(pill(w).text()).toBe('1×')
    expect(pill(w).attributes('aria-disabled')).toBe('true')
    await click(w, 'tempo')
    expect(slider(w).exists()).toBe(false)
    // Focusable, so the keyboard reaches the explanation too.
    expect(pill(w).attributes('disabled')).toBeUndefined()
    await pill(w).trigger('focus')
    await settle()
    expect(document.body.querySelector('[role="tooltip"]')!.textContent).toContain('utasításból')

    await addText(w, 'mini')
    expect(metas(w)[0]).not.toContain('×')
    await click(w, 'action-generate')
    expect(posted[0]).not.toHaveProperty('speed')

    // The Tempo is back with a model that takes it.
    await click(w, 'progress-close')
    await pickOption(w, 'model', 'tts-1')
    await settle()
    expect(pill(w).text()).toBe('1.5×')
  })

  it('a saved Queue keeps each Tempo, and an older file loads with 1×', async () => {
    const w = await mountPage()
    const item = { text: 'x', voiceId: 'nova', model: 'tts-1', format: 'mp3', metadata: {}, source: 'text' }
    const load = async (items: unknown[]) => {
      const input = w.find('[data-test="queue-file-input"]')
      const file = new File([JSON.stringify({ schema: 'echorecall.queue', version: 1, items })], 'q.json')
      Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
      await input.trigger('change')
      await settle()
    }
    await pickTempo(w, '1.5') // the voice bar's Tempo must not reach loaded items
    await load([{ ...item, speed: 0.75 }, item])
    expect(metas(w)[0]).toContain('0.75×')
    expect(metas(w)[1]).not.toContain('×')

    let href = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      href = this.href
    })
    w.findComponent({ name: 'QueuePanel' }).vm.$emit('save-queue')
    const saved = JSON.parse(decodeURIComponent(href.split(',')[1]!))
    expect(saved.items.map((i: { speed?: number }) => i.speed)).toEqual([0.75, 1])
  })

  it('a batch file without speed takes the voice bar Tempo; its own speed wins', async () => {
    const w = await mountPage()
    await pickTempo(w, '1.5')
    const input = w.find('[data-test="batch-file-input"]')
    const file = new File([JSON.stringify({
      schema: 'echorecall.batch', version: 1, items: [{ text: 'a' }, { text: 'b', speed: 0.5 }],
    })], 'b.json')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
    await input.trigger('change')
    await settle()
    await click(w, 'batch-preview-confirm')
    expect(metas(w)[0]).toContain('1.5×')
    expect(metas(w)[1]).toContain('0.5×')
  })
})
