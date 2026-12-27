import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody, setResponseStatus } from 'h3'
import App from '~/app.vue'
import { useRouter, useToast } from '#imports'
import { pickOption } from './select-menu'

// pcsontos/issue-tracker#261: the Voice bar's button previews the Composer's text. Tested on the
// whole app, since a Preview survives a page switch. Faked: the HTTP API, and the media element,
// which happy-dom cannot play; the fake keeps `paused` and sends the events a browser sends.

const builtin = (id: string, label = id) => ({ id, label, source: 'builtin' as const })
const fullCatalog = () => ({
  voices: [builtin('nova', 'Nova'), builtin('coral', 'Coral')],
  models: [{ ...builtin('tts-1'), provider: 'openai' }, { ...builtin('gpt-4o-mini-tts'), provider: 'openai' }],
  voicesByModel: {},
  rates: {},
})
let catalog: ReturnType<typeof fullCatalog> & { catalogError?: string }
// When set, the Gateway's lists wait until the test releases them.
let catalogGate: Promise<void> | undefined
registerEndpoint('/api/tts/catalog', async () => {
  await catalogGate
  return catalog
})
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' },
}))

let requested: Record<string, unknown>[]
/** When set, a Preview's request waits until the test releases it. */
let gate: Promise<void> | undefined
/** When set, the Gateway refuses the Preview with this message. */
let refusal: string | undefined
registerEndpoint('/api/previews', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    requested.push(await readBody(event))
    await gate
    if (refusal === undefined) return 'the-audio'
    setResponseStatus(event, 502)
    return { error: { code: 'PROVIDER_UNAVAILABLE', message: refusal } }
  }),
})
let generated: Record<string, unknown>[]
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    generated.push(await readBody(event))
    return { id: `gen-${generated.length}` }
  }),
})
registerEndpoint('/api/generations', {
  method: 'GET',
  handler: () => ({
    generations: [{ id: 'old', filename: 'old.mp3', audioUrl: '/api/generations/old/audio', createdAt: '2026-12-10T08:00:00.000Z' }],
    total: 1, page: 1, pageSize: 5,
  }),
})

/** The elements sounding now. */
const sounding = new Set<HTMLMediaElement>()
/** When set, the browser refuses to start a sound. */
let playRefused: boolean
let starts: number
let blobs: Blob[]

let w: VueWrapper
beforeEach(async () => {
  catalog = fullCatalog()
  catalogGate = undefined
  requested = []
  generated = []
  gate = undefined
  refusal = undefined
  playRefused = false
  starts = 0
  blobs = []
  sounding.clear()
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return !sounding.has(this)
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    if (playRefused) throw new DOMException('no gesture', 'NotAllowedError')
    starts++
    sounding.add(this)
    this.dispatchEvent(new Event('play'))
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (sounding.delete(this)) this.dispatchEvent(new Event('pause'))
  })
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return `blob:preview-${blobs.length}`
  })
  localStorage.clear()
  useToast().clear()
  w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
  await settle()
})
afterEach(async () => {
  await settle()
  w.unmount()
  vi.restoreAllMocks()
})

async function settle() {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 2))
  }
}
async function goTo(path: string) {
  await useRouter().push(path)
  await settle()
}
const get = (test: string) => w.find(`[data-test="${test}"]`)
const all = (test: string) => w.findAll(`[data-test="${test}"]`)
async function click(test: string, index = 0) {
  await all(test)[index]!.trigger('click')
  await settle()
}
async function type(text: string) {
  await get('add-text-input').setValue(text)
  await settle()
}
async function pick(menu: string, option: string) {
  await pickOption(w, menu, option)
  await settle()
}
/** What the button offers now, by its accessible name. */
const button = () => ({
  'Előhallgatás': 'generate',
  'Az előhallgatás készül': 'loading',
  'Előhallgatás lejátszása': 'play',
  'Előhallgatás leállítása': 'stop',
})[get('voice-preview').attributes('aria-label')!]
const press = () => click('voice-preview')
async function setTempo(speed: number) {
  w.findComponent({ name: 'TempoPill' }).vm.$emit('update:speed', speed)
  await settle()
}
/** Hold the next Preview back; the returned function lets it through. */
function hold() {
  let release!: () => void
  gate = new Promise((resolve) => (release = resolve))
  return async () => {
    release()
    gate = undefined
    await settle()
  }
}

describe('Generate: Preview (pcsontos/issue-tracker#261)', () => {
  it('generates and plays with one press, stops with the next, then replays without a request', async () => {
    await type('  Jó napot!  ')
    expect(button()).toBe('generate')

    await press()
    expect(requested).toEqual([{ text: 'Jó napot!', voiceId: 'nova', model: 'tts-1', format: 'mp3' }])
    expect(button()).toBe('stop')
    expect(sounding.size).toBe(1)

    await press()
    expect(button()).toBe('play')
    expect(sounding.size).toBe(0)

    await press()
    expect(button()).toBe('stop')
    expect(starts).toBe(2)
    expect(requested).toHaveLength(1)
  })

  it('waits in the play state when the browser refuses to start the sound', async () => {
    playRefused = true
    await type('Jó napot!')
    await press()
    expect(button()).toBe('play')

    playRefused = false
    await press()
    expect(button()).toBe('stop')
    expect(requested).toHaveLength(1)
  })

  it('goes back to play when the sound ends', async () => {
    await type('Jó napot!')
    await press()
    sounding.clear()
    await get('preview-player').trigger('ended')
    expect(button()).toBe('play')
  })

  it.each<[string, () => Promise<void>, () => Promise<void>]>([
    ['text', () => type('Jó estét!'), () => type('Jó napot! ')],
    ['Voice', () => pick('voice', 'coral'), () => pick('voice', 'nova')],
    ['Model', () => pick('model', 'gpt-4o-mini-tts'), () => pick('model', 'tts-1')],
    ['Format', () => pick('format', 'wav'), () => pick('format', 'mp3')],
    ['Tempo', () => setTempo(1.25), () => setTempo(1)],
  ])('belongs to its %s: a change stops it, setting it back makes it playable again', async (_name, change, back) => {
    await type('Jó napot!')
    await press()

    await change()
    expect(button()).toBe('generate')
    expect(sounding.size).toBe(0)

    await back()
    expect(button()).toBe('play')
    expect(requested).toHaveLength(1)
  })

  it('ignores a Tempo the Model does not use, and Tags', async () => {
    await type('Jó napot!')
    await pick('model', 'gpt-4o-mini-tts')
    await press()
    await setTempo(1.25)
    await get('meta-artist').setValue('Me')
    await settle()
    expect(button()).toBe('stop')
  })

  it('sends one request while generating, and does not start once a value has changed', async () => {
    const release = hold()
    await type('Jó napot!')
    await press()
    expect(button()).toBe('loading')
    expect(get('voice-preview').attributes('aria-disabled')).toBe('true')
    await press()
    expect(requested).toHaveLength(1)

    await type('Jó estét!')
    await release()
    expect(button()).toBe('generate')
    expect(starts).toBe(0)

    await type('Jó napot!')
    expect(button()).toBe('play')
  })

  it('leaves the text, the Tags, the Queue and the Library as they are', async () => {
    await type('Jó napot!')
    await get('meta-artist').setValue('Me')
    await press()
    expect((get('add-text-input').element as HTMLTextAreaElement).value).toBe('Jó napot!')
    expect((get('meta-artist').element as HTMLInputElement).value).toBe('Me')
    expect(all('queue-row')).toHaveLength(0)
    expect(generated).toHaveLength(0)
  })

  it.each([
    ['empty', '[pause 1s]'],
    ['too long', 'x'.repeat(4097)],
    ['too heavily marked-up', `hi${' [pause 1s]'.repeat(51)}`],
  ])('shows the same error as on adding for a text that is %s', async (_name, text) => {
    await type(text)
    await press()
    const shown = get('add-text-error').text()
    expect(requested).toHaveLength(0)

    await type('fine')
    expect(get('add-text-error').exists()).toBe(false)
    await type(text)
    await click('add-text-submit')
    expect(get('add-text-error').text()).toBe(shown)
  })

  it('shows a Gateway error among the warnings until the next attempt or change', async () => {
    refusal = 'rate limit'
    await type('Jó napot!')
    await press()
    expect(button()).toBe('generate')
    expect(get('markup-warnings').attributes('aria-live')).toBe('polite')
    expect(get('markup-warnings').text()).toContain('Az előhallgatás nem sikerült: rate limit')

    await type('Jó estét!')
    expect(get('preview-error').exists()).toBe(false)

    await press()
    expect(get('preview-error').exists()).toBe(true)
    refusal = undefined
    const release = hold()
    await press()
    expect(get('preview-error').exists()).toBe(false)
    await release()
    expect(button()).toBe('stop')
  })

  it('says nothing about a failure once the text has changed', async () => {
    refusal = 'rate limit'
    const release = hold()
    await type('Jó napot!')
    await press()
    await type('Jó estét!')
    await release()
    expect(button()).toBe('generate')
    expect(get('preview-error').exists()).toBe(false)
  })

  it('keeps a failure for the unsent text while a Queue item is edited', async () => {
    await type('tétel')
    await click('add-text-submit')
    refusal = 'rate limit'
    const release = hold()
    await type('Jó napot!')
    await press()
    await click('queue-row-text')
    await release()
    expect(get('preview-error').exists()).toBe(false)
    await click('edit-cancel')
    expect(get('preview-error').exists()).toBe(true)
  })

  it('cannot be pressed until the voice settings are in', async () => {
    w.unmount()
    let release!: () => void
    catalogGate = new Promise((resolve) => (release = resolve))
    w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
    await settle()
    await type('Jó napot!')
    expect(get('voice-preview').attributes('disabled')).toBeDefined()
    await press()
    expect(requested).toHaveLength(0)

    release()
    await settle()
    await press()
    expect(requested).toMatchObject([{ voiceId: 'nova', model: 'tts-1' }])
    expect(button()).toBe('stop')
  })

  it('plays PCM as WAV', async () => {
    await type('Jó napot!')
    await pick('format', 'pcm')
    await press()
    expect(button()).toBe('stop')
    expect(blobs[0]!.type).toBe('audio/wav')
    const bytes = await blobs[0]!.text()
    expect(bytes.slice(0, 4)).toBe('RIFF')
    expect(bytes.slice(-'the-audio'.length)).toBe('the-audio')
  })

  it('still plays a finished Preview without a usable Gateway, but makes no new one', async () => {
    await type('Jó napot!')
    await press()
    catalog = { ...fullCatalog(), models: [], catalogError: 'NO_KEY' }
    await goTo('/settings')
    await goTo('/generate')
    expect(button()).toBe('play')
    await press()
    expect(button()).toBe('stop')

    await type('Jó estét!')
    expect(button()).toBe('generate')
    expect(get('voice-preview').attributes('disabled')).toBeDefined()
  })

  it('previews a Queue item being edited with its own values; the unsent Preview is back afterwards', async () => {
    const batch = JSON.stringify({ schema: 'echorecall.batch', version: 1, items: [
      { text: 'tétel', voiceId: 'coral', model: 'gpt-4o-mini-tts', format: 'wav', instructions: 'Speak clearly' },
    ] })
    Object.defineProperty(get('batch-file-input').element, 'files', { configurable: true, value: [new File([batch], 'batch.json')] })
    await get('batch-file-input').trigger('change')
    await settle()
    document.body.querySelector<HTMLElement>('[data-test="batch-preview-confirm"]')!.click()
    await settle()
    await type('Jó napot!')
    await press()

    await click('queue-row-text')
    expect(button()).toBe('generate')
    expect(sounding.size).toBe(0)
    await press()
    expect(requested.at(-1)).toEqual({
      text: 'tétel', voiceId: 'coral', model: 'gpt-4o-mini-tts', format: 'wav', instructions: 'Speak clearly',
    })
    expect(button()).toBe('stop')

    await click('edit-cancel')
    expect(sounding.size).toBe(0)
    expect(button()).toBe('play')
    expect(requested).toHaveLength(2)
  })

  it('forgets the Preview of a Queue item, its error too, when the editing ends', async () => {
    await type('tétel')
    await click('add-text-submit')
    refusal = 'rate limit'
    await click('queue-row-text')
    await press()
    expect(get('preview-error').exists()).toBe(true)
    await click('edit-cancel')
    expect(get('preview-error').exists()).toBe(false)
    await click('queue-row-text')
    expect(get('preview-error').exists()).toBe(false)
  })

  it('and "Recently generated" stop each other', async () => {
    await type('Jó napot!')
    await press()
    await click('recent-play')
    expect(sounding.size).toBe(1)
    expect(button()).toBe('play')

    await press()
    expect(sounding.size).toBe(1)
    expect(button()).toBe('stop')
    expect(get('recent-play').attributes('aria-label')).toContain('lejátszása')
  })

  it('stops when the page is left; one that finishes meanwhile waits', async () => {
    await type('Jó napot!')
    await press()
    await goTo('/settings')
    expect(sounding.size).toBe(0)
    await goTo('/generate')
    expect(button()).toBe('play')

    const release = hold()
    await type('Jó estét!')
    await press()
    await goTo('/settings')
    await release()
    expect(sounding.size).toBe(0)
    await goTo('/generate')
    expect(button()).toBe('play')
    expect(starts).toBe(1)
  })

  it('stops when a run starts; one that finishes during it waits', async () => {
    await type('első')
    await click('add-text-submit')
    await type('Jó napot!')
    await press()
    await click('action-generate')
    expect(generated).toHaveLength(1)
    expect(sounding.size).toBe(0)
    document.body.querySelector<HTMLElement>('[data-test="progress-close"]')!.click()
    await settle()
    expect(button()).toBe('play')

    await type('második')
    await click('add-text-submit')
    const release = hold()
    await type('Jó estét!')
    await press()
    await click('action-generate')
    await release()
    expect(sounding.size).toBe(0)
    expect(button()).toBe('play')
  })

  it('stops when the text is added to the Queue', async () => {
    await type('Jó napot!')
    await press()
    await click('add-text-submit')
    expect(all('queue-row')).toHaveLength(1)
    expect(sounding.size).toBe(0)
    expect(button()).toBe('generate')
  })
})
