import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, readBody, setResponseHeader, setResponseStatus } from 'h3'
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
/** The audio the Gateway makes. */
let audio: string
/** When set, a Preview's request waits until the test releases it. */
let gate: Promise<void> | undefined
/** When set, the Gateway refuses the Preview with this message. */
let refusal: string | undefined
/** When set, a new take is the current Preview again: the server stores nothing and answers with its id. */
let sameTake: boolean
/** The id of the current Preview each request came with. */
let currentIds: unknown[]
registerEndpoint('/api/previews', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    const { itemId, currentId, ...request } = await readBody(event)
    currentIds.push(currentId)
    requested.push(request)
    await gate
    if (refusal === undefined) {
      if (sameTake && currentId) setResponseHeader(event, 'X-Preview-Id', currentId)
      else if (storing) {
        const id = uuid(stored.length + 1)
        stored.push({ id, itemId, createdAt: new Date().toISOString(), ...request })
        setResponseHeader(event, 'X-Preview-Id', id)
      }
      return audio
    }
    setResponseStatus(event, 502)
    return { error: { code: 'PROVIDER_UNAVAILABLE', message: refusal } }
  }),
})
/** The Previews listed, as the server does; made later means newer. */
let listFails: boolean
/** When set, the next page of all the Previews waits until the test releases it. */
let pageGate: Promise<void> | undefined
registerEndpoint('/api/previews', {
  method: 'GET',
  handler: defineEventHandler(async (event) => {
    if (listFails) {
      setResponseStatus(event, 500)
      return {}
    }
    const { itemId, carriedId, beforeId } = getQuery(event)
    const newest = stored.toReversed()
    const total = stored.length
    if (itemId !== undefined) return { previews: newest.filter((p) => p.itemId === itemId || [carriedId].flat().includes(p.id as string)), total, more: false }
    const rest = beforeId === undefined ? newest : newest.slice(newest.findIndex((p) => p.id === beforeId) + 1)
    if (beforeId !== undefined) await pageGate
    return { previews: rest.slice(0, 50), total, more: rest.length > 50 }
  }),
})
/** Whether the server can store Previews; the ones it has, and the ids it was asked about. */
let storing: boolean
let stored: Record<string, unknown>[]
let lookups: string[][]
let lookupFails: boolean
/** When set, the server's answer about its Previews, or its saving, waits until the test releases it. */
let lookupGate: Promise<void> | undefined
let saveGate: Promise<void> | undefined
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
registerEndpoint('/api/previews/lookup', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    const { ids, request } = await readBody(event)
    lookups.push(ids)
    await lookupGate
    if (lookupFails) {
      setResponseStatus(event, 500)
      return {}
    }
    const fields = ['text', 'voiceId', 'model', 'format', 'speed', 'instructions']
    return {
      previews: stored.filter((p) => ids.includes(p.id)),
      ...(request && { requestStored: stored.some((p) => fields.every((f) => p[f] === request[f])) }),
    }
  }),
})
/** The Previews reported as generated, per run. With the switch on the server deletes them. */
let reported: string[][]
let deleting: boolean
/** When set, that report waits until the test releases it. */
let reportGate: Promise<void> | undefined
registerEndpoint('/api/previews/generated', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    const { ids } = await readBody(event)
    reported.push(ids)
    await reportGate
    if (deleting) stored = stored.filter((p) => !ids.includes(p.id))
    return { deleted: deleting }
  }),
})
/** The requests to save a Recording; `audio` is the text of the audio that came along, if any. */
let generated: Record<string, unknown>[]
/** When set, saving fails with this message. */
let saveRefusal: string | undefined
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    // The test's fetch hands a form over as it is, instead of sending it as multipart.
    const form = (event.node.req as unknown as { body: unknown }).body
    if (form instanceof FormData) {
      generated.push({ ...JSON.parse(form.get('request') as string), audio: await (form.get('audio') as File).text() })
    } else {
      const body = await readBody(event)
      generated.push(body)
      if (body.previewId && !stored.some((p) => p.id === body.previewId)) {
        setResponseStatus(event, 404)
        return { error: { code: 'PREVIEW_NOT_FOUND', message: 'The Preview is no longer available.' } }
      }
    }
    await saveGate
    if (saveRefusal === undefined) return { id: `gen-${generated.length}` }
    setResponseStatus(event, 502)
    return { error: { code: 'TAGGING_FAILED', message: saveRefusal } }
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
/** When set, the browser cannot load the sound. */
let playError: string | undefined
let blobs: Blob[]

// Vue leaves a browser's Blob as it is; happy-dom's has no tag to be told by, and would be proxied.
Object.defineProperty(Blob.prototype, Symbol.toStringTag, { configurable: true, value: 'Blob' })

let w: VueWrapper
beforeEach(async () => {
  catalog = fullCatalog()
  catalogGate = undefined
  requested = []
  storing = false
  stored = []
  lookups = []
  reported = []
  deleting = false
  reportGate = undefined
  lookupFails = false
  listFails = false
  pageGate = undefined
  lookupGate = undefined
  saveGate = undefined
  playError = undefined
  audio = 'the-audio'
  generated = []
  gate = undefined
  refusal = undefined
  sameTake = false
  currentIds = []
  saveRefusal = undefined
  playRefused = false
  starts = 0
  blobs = []
  sounding.clear()
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return !sounding.has(this)
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    if (playRefused) throw new DOMException('no gesture', 'NotAllowedError')
    if (playError) throw new DOMException('no source', playError)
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

describe('Queue: a Queue item with the audio of its Preview (pcsontos/issue-tracker#262)', () => {
  async function run() {
    await click('action-generate')
    document.body.querySelector<HTMLElement>('[data-test="progress-close"]')!.click()
    await settle()
  }

  it('saves the audio heard, with the Tags, without asking the Gateway again', async () => {
    await type(' Jó napot! ')
    await get('meta-artist').setValue('Me')
    await press()
    await click('add-text-submit')
    expect((get('add-text-input').element as HTMLTextAreaElement).value).toBe('')
    expect(sounding.size).toBe(0)

    await run()
    expect(requested).toHaveLength(1)
    expect(generated).toEqual([{
      text: 'Jó napot!', voiceId: 'nova', model: 'tts-1', format: 'mp3', audio: 'the-audio',
      metadata: expect.objectContaining({ artist: 'Me', title: 'Jó napot!', track: '1' }),
    }])
    expect(all('queue-row')).toHaveLength(0)
  })

  /** Add a text with its Preview to the Queue. */
  async function addPreviewed(text: string) {
    await type(text)
    await press()
    await click('add-text-submit')
  }
  const audios = () => generated.map((g) => g.audio)
  const costs = () => all('queue-row-cost').map((c) => c.text())
  const marks = () => all('queue-row').map((row) => row.find('[data-test="queue-row-audio"]').exists())

  it('generates an item whose values differ from the Preview, in one run with one that has audio', async () => {
    await addPreviewed('első')
    await type('második')
    await press()
    await pick('voice', 'coral')
    await click('add-text-submit')
    expect(marks()).toEqual([true, false])

    await run()
    expect(generated).toMatchObject([{ text: 'első' }, { text: 'második', voiceId: 'coral' }])
    expect(audios()).toEqual(['the-audio', undefined])
  })

  it('marks the item, for screen readers too, and counts it as 0', async () => {
    await type('fizetős szöveg')
    await click('add-text-submit')
    const paid = costs()[0]!
    await addPreviewed('kész szöveg')
    expect(costs()).toEqual([paid, '$0.00'])
    expect(all('queue-row')[1]!.find('[data-test="queue-row-audio"][role="img"]').attributes('aria-label')).toBe('Kész hanggal')
    expect(get('queue-total-cost').text()).toBe(paid)

    await click('queue-row-checkbox', 1)
    expect(get('queue-total-cost').text()).toBe('$0.00')
  })

  it('counts an item with audio as 0 even if its Model has no known price', async () => {
    w.findComponent({ name: 'Composer' }).vm.$emit('update:model', 'unpriced')
    await settle()
    await addPreviewed('Jó napot!')
    expect(costs()).toEqual(['$0.00'])
    expect(get('queue-unavailable-note').exists()).toBe(false)
  })

  it('keeps the audio when saving fails, for a Retry without the Gateway', async () => {
    saveRefusal = 'disk full'
    await addPreviewed('Jó napot!')
    await run()
    expect(get('queue-row-error').text()).toBe('disk full')
    expect(marks()).toEqual([true])

    saveRefusal = undefined
    await click('queue-row-retry')
    expect(audios()).toEqual(['the-audio', 'the-audio'])
    expect(requested).toHaveLength(1)
  })

  it('sends PCM as the Gateway gave it, without the WAV header it is played with', async () => {
    await pick('format', 'pcm')
    await addPreviewed('Jó napot!')
    await run()
    expect(audios()).toEqual(['the-audio'])
  })

  it('plays the audio of the item loaded into the Composer', async () => {
    await addPreviewed('Jó napot!')
    await click('queue-row-text')
    expect(button()).toBe('play')
    expect(sounding.size).toBe(0)
    await press()
    expect(button()).toBe('stop')
    expect(await blobs.at(-1)!.text()).toBe('the-audio')
    expect(requested).toHaveLength(1)
  })

  describe('while editing', () => {
    beforeEach(async () => {
      await addPreviewed('Jó napot!')
      await click('queue-row-text')
      audio = 'new-audio'
    })

    it.each(['edit-save', 'edit-add-new'])('%s takes a new Preview', async (button) => {
      await type('Jó estét!')
      await press()
      await click(button)
      await run()
      expect(audios()).toEqual(button === 'edit-save' ? ['new-audio'] : ['the-audio', 'new-audio'])
    })

    it.each<[string, () => Promise<void>]>([
      ['text', () => type('Jó estét!')],
      ['Voice', () => pick('voice', 'coral')],
      ['Model', () => pick('model', 'gpt-4o-mini-tts')],
      ['Format', () => pick('format', 'wav')],
      ['Tempo', () => setTempo(1.25)],
    ])('a changed %s without a new Preview drops the audio, and only that of the item saved', async (_name, change) => {
      await change()
      await click('edit-add-new')
      expect(marks()).toEqual([true, false])

      await click('queue-row-text')
      await change()
      await click('edit-save')
      expect(marks()).toEqual([false, false])
    })

    it('changed Tags alone keep the audio, also for a new item', async () => {
      await get('meta-artist').setValue('Me')
      await click('edit-add-new')
      await click('queue-row-text')
      await get('meta-artist').setValue('You')
      await click('edit-save')
      await run()
      expect(audios()).toEqual(['the-audio', 'the-audio'])
      expect(generated).toMatchObject([{ metadata: { artist: 'You' } }, { metadata: { artist: 'Me' } }])
    })

    it('plays the item\'s own audio again once its values are set back, even after a new Preview', async () => {
      await type('Jó estét!')
      await press()
      await type('Jó napot!')
      expect(button()).toBe('play')
      await press()
      expect(await blobs.at(-1)!.text()).toBe('the-audio')
      expect(requested).toHaveLength(2)

      await click('edit-save')
      await run()
      expect(audios()).toEqual(['the-audio'])
    })

    it('Cancel changes nothing, even after a new Preview', async () => {
      await type('Jó estét!')
      await press()
      await click('edit-cancel')
      await run()
      expect(generated).toMatchObject([{ text: 'Jó napot!', audio: 'the-audio' }])
    })
  })

  it('asks before an unsaved new Preview of the edited item is lost, also while it is being made', async () => {
    const question = () => document.body.querySelector('[data-test="confirm-dialog"]')
    await type('első')
    await click('add-text-submit')
    await type('második')
    await click('add-text-submit')
    await click('queue-row-text')
    await click('queue-row-text', 1)
    expect(question()).toBeNull()

    const release = hold()
    await press()
    await click('queue-row-text')
    expect(question()).not.toBeNull()
    document.body.querySelector<HTMLElement>('[data-test="confirm-cancel"]')!.click()
    await settle()
    expect(question()).toBeNull()

    await release()
    await click('queue-row-text')
    expect(question()).not.toBeNull()
  })

  it('"Apply voice bar" drops the audio only of the items it changes', async () => {
    await addPreviewed('első')
    await click('queue-row-checkbox')
    await click('queue-apply-voice-bar')
    expect(marks()).toEqual([true])
    await pick('voice', 'coral')
    await addPreviewed('második')
    await click('queue-apply-voice-bar')
    expect(marks()).toEqual([false, true])
  })

  it('writes nothing about a Preview that could not be stored into a saved queue file; its item loads without', async () => {
    await addPreviewed('Jó napot!')
    let href = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      href = this.href
    })
    w.findComponent({ name: 'QueuePanel' }).vm.$emit('save-queue')
    await settle()
    const file = decodeURIComponent(href.split(',')[1]!)
    expect(Object.keys(JSON.parse(file).items[0]).sort()).toEqual(['format', 'id', 'metadata', 'model', 'source', 'speed', 'text', 'voiceId'])

    w.findComponent({ name: 'QueuePanel' }).vm.$emit('clear')
    await settle()
    Object.defineProperty(get('queue-file-input').element, 'files', { configurable: true, value: [new File([file], 'queue.json')] })
    await get('queue-file-input').trigger('change')
    await settle()
    expect(marks()).toEqual([false])
  })
})

describe('Queue file: Previews stored on the server (pcsontos/issue-tracker#276)', () => {
  beforeEach(() => {
    storing = true
  })

  const panel = () => w.findComponent({ name: 'QueuePanel' })
  async function emit(event: string) {
    panel().vm.$emit(event)
    await settle()
  }
  async function add(text: string, preview = true) {
    await type(text)
    if (preview) await press()
    await click('add-text-submit')
  }
  /** Save the Queue; returns the file's items. */
  async function save(): Promise<Record<string, unknown>[]> {
    let href = ''
    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      href = this.href
    })
    await emit('save-queue')
    spy.mockRestore()
    return JSON.parse(decodeURIComponent(href.split(',')[1]!)).items
  }
  async function load(items: Record<string, unknown>[]) {
    const file = new File([JSON.stringify({ schema: 'echorecall.queue', version: 1, items })], 'queue.json')
    Object.defineProperty(get('queue-file-input').element, 'files', { configurable: true, value: [file] })
    await get('queue-file-input').trigger('change')
    await settle()
  }
  /** Reload the page: nothing is left in the browser. */
  async function reload() {
    w.unmount()
    useToast().clear()
    w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
    await settle()
  }
  async function run() {
    await click('action-generate')
    document.body.querySelector<HTMLElement>('[data-test="progress-close"]')!.click()
    await settle()
  }
  const marks = () => all('queue-row').map((row) => row.find('[data-test="queue-row-audio"]').exists())
  const toasts = () => useToast().toasts.value.map((toast) => `${toast.title} | ${toast.description}`)

  it('gives a loaded item its audio back: one Gateway request in all, no audio transferred', async () => {
    await add('Jó napot!')
    const file = await save()
    expect(file).toMatchObject([{ id: stored[0]!.itemId, previewId: uuid(1) }])
    await reload()
    await load(file)
    expect(lookups).toEqual([[uuid(1)]])
    expect(marks()).toEqual([true])
    expect(get('queue-row-cost').text()).toBe('$0.00')
    expect(toasts()).toEqual([])
    expect(blobs).toHaveLength(1)

    await click('queue-row-text')
    expect(button()).toBe('play')
    await press()
    expect(button()).toBe('stop')
    expect(get('preview-player').attributes('src')).toBe(`/api/previews/${uuid(1)}/audio`)
    await click('edit-cancel')

    await run()
    expect(requested).toHaveLength(1)
    expect(generated).toMatchObject([{ text: 'Jó napot!', previewId: uuid(1) }])
    expect(all('queue-row')).toHaveLength(0)
  })

  it('makes a Preview for the item the text becomes, and for the one being edited', async () => {
    await add('első')
    await add('második')
    await click('queue-row-text')
    await type('első, másképp')
    await press()
    await click('edit-save')
    const [first, second] = await save()
    expect(first!.id).not.toBe(second!.id)
    expect(stored.map((p) => p.itemId)).toEqual([first!.id, second!.id, first!.id])
    expect(first!.previewId).toBe(uuid(3))
  })

  it('keeps the ids over saving and loading, but never gives two items the same one', async () => {
    await add('első')
    const [item] = await save()
    await emit('clear')
    await load([item!, item!, { ...item, id: '../x' }])
    const again = await save()
    expect(again[0]!.id).toBe(item!.id)
    expect(new Set(again.map((i) => i.id)).size).toBe(3)
    expect(marks()).toEqual([true, true, true])
  })

  it('loads items whose Preview is missing or does not match without audio, and says so once', async () => {
    await add('első')
    await add('második')
    await add('harmadik')
    await add('negyedik', false)
    const file = await save()
    await emit('clear')
    stored.shift()
    file[1]!.voiceId = 'coral'
    await load(file)
    expect(marks()).toEqual([false, false, true, false])
    expect(toasts().at(-1)).toBe('4 tétel betöltve | 2 tétel hangja nem érhető el. Ezek generáláskor újra elkészülnek.')

    await run()
    expect(generated.map((g) => g.previewId)).toEqual([undefined, undefined, uuid(3), undefined])
  })

  it('loads the items without audio when the server cannot answer, or an id is malformed', async () => {
    await add('első')
    const file = await save()
    await emit('clear')
    lookupFails = true
    await load(file)
    expect(marks()).toEqual([false])
    expect(toasts().at(-1)).toContain('1 tétel hangja nem érhető el.')

    lookupFails = false
    await emit('clear')
    await load([{ ...file[0], previewId: { id: 5 } }])
    expect(marks()).toEqual([false])
  })

  it('loads a file without Preview ids as before: no question to the server, no notification', async () => {
    await load([{ text: 'régi', voiceId: 'nova', model: 'tts-1', format: 'mp3', speed: 1, metadata: {}, source: 'text' }])
    expect(marks()).toEqual([false])
    expect(lookups).toEqual([])
    expect(toasts()).toEqual([])
  })

  it('says it only once the Queue is really replaced', async () => {
    await add('első')
    const file = await save()
    stored = []
    await load(file)
    expect(toasts().join()).not.toContain('nem érhető el')
    document.body.querySelector<HTMLElement>('[data-test="confirm-ok"]')!.click()
    await settle()
    expect(toasts().join()).toContain('nem érhető el')
    expect(marks()).toEqual([false])
  })

  it('fails an item whose Preview disappeared after loading; it then shows its price and Retry generates it', async () => {
    await add('Jó napot!')
    const file = await save()
    await emit('clear')
    await load(file)
    stored = []
    await run()
    expect(generated).toHaveLength(1)
    expect(get('queue-row-error').text()).toBe('Az előhallgatás már nem érhető el.')
    expect(marks()).toEqual([false])
    expect(get('queue-row-cost').text()).not.toBe('$0.00')

    await click('queue-row-retry')
    expect(generated).toHaveLength(2)
    expect(generated[1]).not.toHaveProperty('previewId')
  })

  it('sends the audio still in the browser if the stored one disappeared', async () => {
    await add('Jó napot!')
    stored = []
    await run()
    expect(generated).toMatchObject([{ previewId: uuid(1) }, { audio: 'the-audio' }])
    expect(all('queue-row')).toHaveLength(0)
    expect(requested).toHaveLength(1)
  })

  it('offers a new Preview when the stored one turns out to be gone on playing', async () => {
    await add('Jó napot!')
    const file = await save()
    await emit('clear')
    await load(file)
    await click('queue-row-text')
    playError = 'NotSupportedError'
    // The server is only out of reach: the audio is not given up.
    lookupFails = true
    await press()
    expect(button()).toBe('play')
    expect(get('preview-error').exists()).toBe(true)

    lookupFails = false
    stored = []
    await press()
    expect(button()).toBe('generate')
    expect(get('preview-error').text()).toContain('Az előhallgatás már nem érhető el.')
    expect(marks()).toEqual([false])
  })

  it('replaces the Queue only after a run that started meanwhile, and only with the last file picked', async () => {
    await add('Jó napot!')
    const file = await save()
    let answer!: () => void
    lookupGate = new Promise((resolve) => (answer = resolve))
    await load([{ ...file[0], text: 'elavult' }])
    await load(file)
    let finish!: () => void
    saveGate = new Promise((resolve) => (finish = resolve))
    await click('action-generate')
    answer()
    await settle()
    expect(document.body.querySelector('[data-test="confirm-dialog"]')).toBeNull()
    expect(generated).toHaveLength(1)

    finish()
    await settle()
    expect(all('queue-row')).toHaveLength(0)
    document.body.querySelector<HTMLElement>('[data-test="progress-close"]')!.click()
    await settle()
    expect(all('queue-row-text').map((row) => row.text())).toEqual(['Jó napot!'])
    expect(marks()).toEqual([true])
  })

  // pcsontos/issue-tracker#278
  it('reports the Previews of the generated items when the run ends, not those of failed ones or without audio', async () => {
    await add('egy')
    await add('kettő', false)
    saveRefusal = 'betelt'
    await run()
    expect(reported).toEqual([])
    saveRefusal = undefined
    await run()
    expect(reported).toEqual([[uuid(1)]])
  })

  it('does not report the Previews of items a stopped run has not reached', async () => {
    await add('egy')
    await add('kettő')
    let finish!: () => void
    saveGate = new Promise((resolve) => (finish = resolve))
    await click('action-generate')
    for (const button of ['close', 'cancel-confirm-yes']) {
      document.body.querySelector<HTMLElement>(`[data-test="progress-${button}"]`)!.click()
      await settle()
    }
    finish()
    await settle()
    expect(all('queue-row-text').map((row) => row.text())).toEqual(['kettő'])
    expect(reported).toEqual([[uuid(1)]])
  })

  it('keeps a Preview that an item still in the Queue carries', async () => {
    await add('Jó napot!')
    const [row] = await save()
    await emit('clear')
    await load([row!, { ...row, id: undefined }])
    expect(marks()).toEqual([true, true])
    await all('queue-row')[0]!.find('[role="checkbox"]').trigger('click')
    await run()
    expect(marks()).toEqual([true])
    expect(reported).toEqual([])
    await run()
    expect(reported).toEqual([[uuid(1)]])
  })

  it.each([[true, undefined], [false, uuid(1)]])('the same text again has the audio of the browser, and the id only if it is still stored (deleting: %s)', async (on, previewId) => {
    deleting = on
    await add('Jó napot!')
    await run()
    await type('Jó napot!')
    expect(button()).toBe('play')
    await click('add-text-submit')
    expect(marks()).toEqual([true])
    expect((await save())[0]!.previewId).toBe(previewId)
    await run()
    expect(requested).toHaveLength(1)
    expect(all('queue-row')).toHaveLength(0)
  })

  it('a queue file loaded during a run knows what the run has deleted', async () => {
    deleting = true
    await add('Jó napot!')
    const file = await save()
    let finish!: () => void
    saveGate = new Promise((resolve) => (finish = resolve))
    let deleted!: () => void
    reportGate = new Promise((resolve) => (deleted = resolve))
    await click('action-generate')
    await load(file)
    finish()
    await settle()
    // The run is not over until the server has answered.
    expect(document.body.querySelector('[data-test="progress-summary"]')).toBeNull()
    deleted()
    await settle()
    document.body.querySelector<HTMLElement>('[data-test="progress-close"]')!.click()
    await settle()
    expect(marks()).toEqual([false])
    expect(toasts().at(-1)).toContain('1 tétel hangja nem')
  })

  it('says nothing about a lost Preview once the text has changed', async () => {
    await add('Jó napot!')
    const file = await save()
    await emit('clear')
    await load(file)
    await click('queue-row-text')
    stored = []
    playError = 'NotSupportedError'
    let answer!: () => void
    lookupGate = new Promise((resolve) => (answer = resolve))
    await press()
    await type('Jó estét!')
    answer()
    await settle()
    expect(get('preview-error').exists()).toBe(false)
    expect(marks()).toEqual([false])
  })
})

describe('Composer: adding waits for the Preview being made (pcsontos/issue-tracker#276)', () => {
  const waits = (test: string) => get(test).attributes('aria-disabled') === 'true'
  const shortcut = async () => {
    await get('add-text-input').trigger('keydown', { key: 'Enter', metaKey: true })
    await settle()
  }

  it('holds back the button and the shortcut, then the item takes the audio', async () => {
    await type('Jó napot!')
    const release = hold()
    await press()
    expect(waits('add-text-submit')).toBe(true)
    await click('add-text-submit')
    await shortcut()
    expect(all('queue-row')).toHaveLength(0)
    expect((get('add-text-input').element as HTMLTextAreaElement).value).toBe('Jó napot!')

    await release()
    expect(waits('add-text-submit')).toBe(false)
    await shortcut()
    expect(get('queue-row-audio').exists()).toBe(true)
  })

  it('does not wait for the Preview of another text, nor after a failure', async () => {
    await type('Jó napot!')
    const release = hold()
    await press()
    await type('Jó estét!')
    expect(waits('add-text-submit')).toBe(false)
    await type('Jó napot!')
    expect(waits('add-text-submit')).toBe(true)

    refusal = 'rate limit'
    await release()
    expect(waits('add-text-submit')).toBe(false)
    await click('add-text-submit')
    expect(all('queue-row')).toHaveLength(1)
  })

  it('holds back "Add as new item" while editing, but not Save', async () => {
    await type('tétel')
    await click('add-text-submit')
    await click('queue-row-text')
    await type('másik')
    const release = hold()
    await press()
    expect(waits('edit-add-new')).toBe(true)
    await click('edit-add-new')
    expect(all('queue-row')).toHaveLength(1)

    await shortcut()
    await release()
    expect(get('queue-row-text').text()).toBe('másik')
    expect(get('queue-row-audio').exists()).toBe(true)
  })
})

describe('Composer: the earlier Previews (pcsontos/issue-tracker#280)', () => {
  beforeEach(() => {
    storing = true
  })

  // The list is in <body>, outside the page.
  const inList = (test: string) => [...document.body.querySelectorAll<HTMLElement>(`[data-test="${test}"]`)]
  async function clickIn(test: string, index = 0) {
    inList(test)[index]!.click()
    await settle()
  }
  const toggleList = () => click('earlier-previews')
  const rows = () => inList('earlier-row').map((row) => row.querySelector('[data-test="earlier-text"]')!.textContent!.trim())
  /** Which rows are marked as the current one, and which one sounds. */
  const current = () => inList('earlier-row').map((row) => row.getAttribute('aria-current') === 'true')
  const stopping = () => inList('earlier-play').map((b) => b.getAttribute('aria-label')!.startsWith('Leállítás'))
  const source = () => get('preview-player').attributes('src')
  const count = () => get('earlier-previews').text()
  const newTake = () => clickIn('earlier-new-take')

  it('makes a new take of the same text: both are in the list and play their own audio', async () => {
    await type('Jó napot!')
    expect(count()).toBe('')
    await press()
    expect(count()).toBe('1')
    await toggleList()
    expect(rows()).toEqual(['Jó napot!'])
    expect(current()).toEqual([true])

    audio = 'another-audio'
    await newTake()
    expect(requested).toHaveLength(2)
    expect(requested[1]).toEqual(requested[0])
    expect(rows()).toEqual(['Jó napot!', 'Jó napot!'])
    expect(current()).toEqual([true, false])
    expect(stopping()).toEqual([true, false])
    expect(await blobs.at(-1)!.text()).toBe('another-audio')
    expect(count()).toBe('2')

    await clickIn('earlier-play', 1)
    expect(stopping()).toEqual([false, true])
    expect(source()).toBe(`/api/previews/${uuid(1)}/audio`)
    expect(sounding.size).toBe(1)
    // The Composer goes on having the new one.
    expect(button()).toBe('play')
    await clickIn('earlier-play', 1)
    expect(sounding.size).toBe(0)
  })

  /** Previews stored earlier, as those of some other item. */
  function storedBefore(count: number, itemId = uuid(900)) {
    for (let i = 0; i < count; i++) {
      stored.push({
        id: uuid(stored.length + 1), itemId, text: `régi ${stored.length + 1}`, voiceId: 'nova', model: 'tts-1', format: 'mp3',
        createdAt: new Date(2026, 0, 1, 9, 0, stored.length).toISOString(),
      })
    }
  }
  const error = () => inList('earlier-error')[0]?.textContent!.trim()
  const disabled = () => inList('earlier-new-take')[0]!.getAttribute('aria-disabled') === 'true'

  it('keeps the Preview before when a new take fails, and says why in the list', async () => {
    await type('Jó napot!')
    await press()
    await press()
    await toggleList()
    refusal = 'rate limit'
    await newTake()
    expect(error()).toBe('Az új változat nem készült el: rate limit')
    expect(rows()).toEqual(['Jó napot!'])
    expect(current()).toEqual([true])
    expect(button()).toBe('play')

    refusal = undefined
    await newTake()
    expect(error()).toBeUndefined()
    expect(rows()).toHaveLength(2)
  })

  describe('a new take that is the same audio again (pcsontos/issue-tracker#284)', () => {
    const same = () => inList('earlier-same-take')[0]?.textContent!.trim()

    it('is said in the list as information; nothing is added or started, and the current one still plays', async () => {
      await type('Jó napot!')
      await press()
      await press()
      await toggleList()
      sameTake = true
      await newTake()
      expect(currentIds).toEqual([undefined, uuid(1)])
      expect(same()).toBe('Ez a hang ugyanígy olvasta fel újra. Másik változathoz válassz másik hangot, vagy módosíts a szövegen.')
      expect(inList('earlier-same-take')[0]!.closest('[role="status"]')).not.toBeNull()
      expect(error()).toBeUndefined()
      expect(rows()).toEqual(['Jó napot!'])
      expect(current()).toEqual([true])
      expect(count()).toBe('1')
      expect(sounding.size).toBe(0)
      expect(disabled()).toBe(false)
      await press()
      expect(sounding.size).toBe(1)
      expect(await blobs.at(-1)!.text()).toBe('the-audio')
    })

    it('is no longer said once another take is asked for, or the list was closed', async () => {
      await type('Jó napot!')
      await press()
      await toggleList()
      sameTake = true
      await newTake()
      const release = hold()
      await newTake()
      expect(same()).toBeUndefined()
      await release()
      expect(same()).toBeDefined()
      await toggleList()
      await toggleList()
      expect(same()).toBeUndefined()

      sameTake = false
      await newTake()
      expect(same()).toBeUndefined()
      expect(rows()).toHaveLength(2)
    })

    it('is said beside the error of a list that could not be loaded again', async () => {
      await type('Jó napot!')
      await press()
      listFails = true
      await toggleList()
      expect(error()).toBeDefined()
      sameTake = true
      await newTake()
      expect(same()).toBeDefined()
      expect(error()).toBeDefined()
    })

    it('is not said of a text that has changed meanwhile', async () => {
      await type('Jó napot!')
      await press()
      await toggleList()
      sameTake = true
      const release = hold()
      await newTake()
      await type('Jó estét!')
      await release()
      expect(same()).toBeUndefined()
      expect(button()).toBe('generate')
    })
  })

  it('lists the 8 Previews of an item, also from a loaded queue file, and all of them under "Összes"', async () => {
    storedBefore(2)
    await type('tétel')
    await press()
    await toggleList()
    for (let i = 0; i < 7; i++) await newTake()
    await toggleList()
    await click('add-text-submit')
    expect(count()).toBe('')
    const [last] = stored.slice(-1)
    w.unmount()
    w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
    await settle()
    const file = new File([JSON.stringify({ schema: 'echorecall.queue', version: 1, items: [
      { id: last!.itemId, previewId: last!.id, text: 'tétel', voiceId: 'nova', model: 'tts-1', format: 'mp3', metadata: {} },
    ] })], 'queue.json')
    Object.defineProperty(get('queue-file-input').element, 'files', { configurable: true, value: [file] })
    await get('queue-file-input').trigger('change')
    await settle()
    await click('queue-row-text')
    expect(count()).toBe('8')
    await toggleList()
    expect(rows()).toEqual(Array(8).fill('tétel'))
    expect(current()).toEqual([true, ...Array(7).fill(false)])
    expect(inList('earlier-view-own')[0]!.textContent!.trim()).toBe('Ez a tétel')

    await clickIn('earlier-view-all')
    expect(rows()).toEqual([...Array(8).fill('tétel'), 'régi 2', 'régi 1'])
  })

  it('lists the Preview an item added with "add as new" carries', async () => {
    await type('tétel')
    await press()
    await click('add-text-submit')
    await click('queue-row-text')
    await click('edit-add-new')
    await click('queue-row-text', 1)
    expect(stored).toHaveLength(1)
    expect(count()).toBe('1')
    await toggleList()
    expect(rows()).toEqual(['tétel'])
    expect(current()).toEqual([true])
  })

  it('shows 50 of all, and the next ones with "Továbbiak", without a repeat or a gap', async () => {
    storedBefore(120)
    await type('Jó napot!')
    await toggleList()
    await clickIn('earlier-view-all')
    expect(rows()).toHaveLength(50)
    // A take made meanwhile goes on top.
    await newTake()
    expect(rows()).toHaveLength(51)
    await clickIn('earlier-more')
    expect(document.activeElement).toBe(inList('earlier-play')[51])
    await clickIn('earlier-more')
    expect(inList('earlier-more')).toHaveLength(0)
    expect(rows()).toEqual(['Jó napot!', ...Array.from({ length: 120 }, (_, i) => `régi ${120 - i}`)])
  })

  it('says how many there are under "Összes" when the text has none, and opens them', async () => {
    storedBefore(12)
    await toggleList()
    const empty = () => inList('earlier-empty')[0]?.textContent
    expect(empty()).toContain('Ehhez a szöveghez még nincs előhallgatás')
    expect(inList('earlier-view-own')[0]!.textContent!.trim()).toBe('Ez a szöveg')
    expect(inList('earlier-show-all')[0]!.textContent!.trim()).toBe('Mind a(z) 12 korábbi megnyitása')
    await clickIn('earlier-show-all')
    expect(rows()).toHaveLength(12)
    expect(document.body.querySelector('[data-test="earlier-popover"]')!.contains(document.activeElement)).toBe(true)

    // The next opening starts with the own ones again.
    await toggleList()
    await toggleList()
    expect(empty()).toBeDefined()
  })

  it('has no button to an empty "Összes"', async () => {
    await toggleList()
    expect(inList('earlier-empty')).toHaveLength(1)
    expect(inList('earlier-show-all')).toHaveLength(0)
    await clickIn('earlier-view-all')
    expect(inList('earlier-empty')[0]!.textContent).toContain('Még nincs előhallgatás')
  })

  it.each<[string, () => Promise<void>, () => Promise<void>]>([
    ['text', () => type('Jó estét!'), () => type('Jó napot!')],
    ['Tempo', () => setTempo(1.25), () => setTempo(1)],
  ])('marks no row as the current one once the %s is changed', async (_name, change, back) => {
    await type('Jó napot!')
    await press()
    await change()
    await toggleList()
    expect(current()).toEqual([false])
    await back()
    expect(current()).toEqual([true])
  })

  it('shows when, with which Voice and Model, and how fast each was made', async () => {
    const now = new Date()
    const at = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 9, 5).toISOString()
    storedBefore(3)
    Object.assign(stored[0]!, { createdAt: new Date(2025, 2, 4, 18, 20).toISOString(), voiceId: 'unknown' })
    Object.assign(stored[1]!, { createdAt: at(1), speed: 1.25 })
    Object.assign(stored[2]!, { createdAt: at(0), voiceId: 'coral' })
    await toggleList()
    await clickIn('earlier-view-all')
    expect(inList('earlier-details').map((d) => d.textContent)).toEqual([
      'ma 09:05 · Coral · tts-1 · 1×', 'tegnap 09:05 · Nova · tts-1 · 1.25×', '2025-03-04 18:20 · unknown · tts-1 · 1×',
    ])
  })

  it('plays one sound at a time, and stops it when the list is closed', async () => {
    storedBefore(1)
    await type('Jó napot!')
    await press()
    await click('recent-play')
    await toggleList()
    await clickIn('earlier-view-all')
    await clickIn('earlier-play', 1)
    expect(sounding.size).toBe(1)
    expect(source()).toBe(`/api/previews/${uuid(1)}/audio`)
    await toggleList()
    expect(sounding.size).toBe(0)

    // One started from the Composer goes on.
    await press()
    await toggleList()
    await toggleList()
    expect(button()).toBe('stop')
  })

  it('says so when a Preview was deleted meanwhile, removes its row, and leaves the Composer alone', async () => {
    storedBefore(2)
    await type('Jó napot!')
    await toggleList()
    await clickIn('earlier-view-all')
    stored = stored.filter((p) => p.id !== uuid(2))
    playError = 'NotSupportedError'
    await clickIn('earlier-play', 0)
    expect(error()).toBe('Az előhallgatás már nem érhető el.')
    expect(rows()).toEqual(['régi 1'])
    expect(get('preview-error').exists()).toBe(false)
    expect((get('add-text-input').element as HTMLTextAreaElement).value).toBe('Jó napot!')

    // Not deleted, only unplayable: the row stays.
    await clickIn('earlier-play', 0)
    expect(rows()).toEqual(['régi 1'])
    expect(error()).not.toBe('Az előhallgatás már nem érhető el.')
  })

  it('opens and plays without a usable Gateway, but makes no new take', async () => {
    storedBefore(1)
    catalog = { ...fullCatalog(), models: [], catalogError: 'NO_KEY' }
    w.unmount()
    w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
    await settle()
    await type('Jó napot!')
    await toggleList()
    await clickIn('earlier-view-all')
    expect(disabled()).toBe(true)
    await newTake()
    expect(requested).toEqual([])
    await clickIn('earlier-play')
    expect(sounding.size).toBe(1)
  })

  it('makes no new take without a text, nor while a Preview is being made', async () => {
    storedBefore(1)
    await toggleList()
    await clickIn('earlier-view-all')
    expect(disabled()).toBe(true)
    await newTake()
    expect(requested).toEqual([])

    await type('Jó napot!')
    expect(disabled()).toBe(false)
    const release = hold()
    await newTake()
    expect(disabled()).toBe(true)
    await newTake()
    // An earlier one can be heard meanwhile.
    await clickIn('earlier-play')
    expect(sounding.size).toBe(1)
    await release()
    expect(requested).toHaveLength(1)
    expect(stopping()).toEqual([true, false])
  })

  it('asks before an edited item is left while its new take is being made, even if its Preview sounds', async () => {
    await type('első')
    await press()
    await click('add-text-submit')
    await type('második')
    await click('add-text-submit')
    await click('queue-row-text')
    await toggleList()
    const release = hold()
    await newTake()
    await clickIn('earlier-play')
    expect(button()).toBe('stop')
    await click('queue-row-text', 1)
    expect(document.body.querySelector('[data-test="confirm-dialog"]')).not.toBeNull()
    await release()
  })

  it('says when the list cannot be loaded', async () => {
    listFails = true
    await toggleList()
    expect(error()).toBe('A korábbi előhallgatások nem tölthetők be.')
    expect(inList('earlier-empty')).toHaveLength(0)
  })

  it('stops its sound with the Composer\'s button too, and stays open', async () => {
    await type('Jó napot!')
    await press()
    await press()
    await toggleList()
    await clickIn('earlier-play')
    expect(button()).toBe('stop')

    // A real press: the list hears the pointer and the focus before the button is clicked.
    const stop = get('voice-preview').element as HTMLElement
    stop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    await settle()
    stop.focus()
    await settle()
    await press()
    expect(sounding.size).toBe(0)
    expect(rows()).toEqual(['Jó napot!'])
  })

  it('keeps the Preview made for another item in the own list after a new take', async () => {
    await type('tétel')
    await press()
    await click('add-text-submit')
    await type('tétel')
    await toggleList()
    expect(count()).toBe('1')
    await newTake()
    expect(rows()).toHaveLength(2)
    expect(current()).toEqual([true, false])

    // Also once the text was changed and set back.
    await type('más')
    await type('tétel')
    expect(rows()).toHaveLength(2)
  })

  it('keeps the Preview an item carried once a new take is saved into it', async () => {
    await type('tétel')
    await press()
    await click('add-text-submit')
    await click('queue-row-text')
    await click('edit-add-new')
    await click('queue-row-text', 1)
    await toggleList()
    await newTake()
    expect(rows()).toHaveLength(2)
    await click('edit-save')
    expect(rows()).toHaveLength(2)
  })

  it('repeats no row under "Összes" when some were deleted before a new take', async () => {
    storedBefore(60)
    await type('Jó napot!')
    await toggleList()
    await clickIn('earlier-view-all')
    stored = stored.filter((p) => ![uuid(60), uuid(59), uuid(58)].includes(p.id as string))
    await newTake()
    await clickIn('earlier-more')
    expect(rows()).toEqual(['Jó napot!', ...Array.from({ length: 60 }, (_, i) => `régi ${60 - i}`)])
  })

  it('loses neither the next page nor a new take when both come at once', async () => {
    storedBefore(60)
    await type('Jó napot!')
    await toggleList()
    await clickIn('earlier-view-all')
    let release!: () => void
    pageGate = new Promise((resolve) => (release = resolve))
    await clickIn('earlier-more')
    await newTake()
    release()
    await settle()
    expect(rows()).toEqual(['Jó napot!', ...Array.from({ length: 60 }, (_, i) => `régi ${60 - i}`)])
    expect(document.activeElement).toBe(inList('earlier-play')[51])
  })

  it('loads the own list again on going back to it, if it could not be loaded', async () => {
    listFails = true
    w.unmount()
    w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
    await settle()
    await toggleList()
    listFails = false
    storedBefore(1)
    await clickIn('earlier-view-all')
    expect(error()).toBeUndefined()
    await clickIn('earlier-view-own')
    expect(error()).toBeUndefined()
    expect(inList('earlier-empty')).toHaveLength(1)
  })

  describe('Restore (pcsontos/issue-tracker#281)', () => {
    const text = () => (get('add-text-input').element as HTMLTextAreaElement).value
    const restore = (index = 0) => clickIn('earlier-restore', index)

    it('brings back the text, the settings and the audio without a Gateway request, and closes the list', async () => {
      await type('Első szöveg')
      await setTempo(1.25)
      await press()
      await type('Második szöveg')
      await setTempo(1)
      await pick('voice', 'Coral')
      await press()
      await toggleList()
      expect(inList('earlier-restore')).toHaveLength(1)
      await restore()

      expect(inList('earlier-popover')).toHaveLength(0)
      expect(sounding.size).toBe(0)
      expect(text()).toBe('Első szöveg')
      expect(get('voice').text()).toContain('Nova')
      expect(get('tempo').text()).toContain('1.25')
      expect(button()).toBe('play')
      await press()
      expect(source()).toBe(`/api/previews/${uuid(1)}/audio`)
      expect(requested).toHaveLength(2)
    })

    const question = () => inList('confirm-dialog')[0]?.textContent
    /** Make a Preview of a text, as a user would: type it and press the button, twice to stop the sound. */
    async function preview(script: string) {
      await type(script)
      await press()
      await press()
    }
    /** One made earlier for some other item, with values of its own. */
    function storedWith(values: Record<string, unknown>) {
      storedBefore(1)
      Object.assign(stored.at(-1)!, values)
    }
    async function openAll() {
      await toggleList()
      await clickIn('earlier-view-all')
    }

    it('the restored Preview becomes the Recording, without a Gateway request', async () => {
      await preview('Első szöveg')
      await preview('Második szöveg')
      await toggleList()
      await restore()
      await click('add-text-submit')
      await click('action-generate')
      expect(generated).toHaveLength(1)
      expect(generated[0]).toMatchObject({ text: 'Első szöveg', previewId: uuid(1) })
      expect(requested).toHaveLength(2)
    })

    describe('a text that would be lost', () => {
      beforeEach(async () => {
        await preview('Első szöveg')
        await type('Nincs meghallgatva')
        await toggleList()
      })

      it('is asked about; refusing changes nothing and leaves the list open', async () => {
        await restore()
        expect(question()).toContain('elvész')
        expect(text()).toBe('Nincs meghallgatva')
        await clickIn('confirm-cancel')
        expect(question()).toBeUndefined()
        expect(text()).toBe('Nincs meghallgatva')
        expect(rows()).toEqual(['Első szöveg'])
      })

      it('gives way once agreed', async () => {
        await restore()
        await clickIn('confirm-ok')
        expect(text()).toBe('Első szöveg')
        expect(button()).toBe('play')
        expect(inList('earlier-popover')).toHaveLength(0)
      })

      it('the question closes with the page, as if declined', async () => {
        await restore()
        await goTo('/library')
        expect(question()).toBeUndefined()
        await goTo('/generate')
        expect(question()).toBeUndefined()
        expect(text()).toBe('Nincs meghallgatva')
      })
    })

    it('asks when the Preview of the text was deleted meanwhile, though the list still shows it', async () => {
      await preview('Első szöveg')
      await preview('Második szöveg')
      await toggleList()
      stored = stored.filter((p) => p.id !== uuid(2))
      await restore()
      expect(question()).toContain('elvész')
    })

    it('asks nothing when switching between takes, or when the text can be brought back', async () => {
      await preview('Jó napot!')
      await toggleList()
      await newTake()
      await restore()
      expect(question()).toBeUndefined()
      expect(source()).toBe('blob:preview-2')
      await press()
      expect(source()).toBe(`/api/previews/${uuid(1)}/audio`)
      await press()

      // An older one of the same text and settings will do as well.
      await setTempo(1.5)
      await press()
      await press()
      await setTempo(1)
      storedWith({ text: 'Másik' })
      await openAll()
      await restore()
      expect(question()).toBeUndefined()
      expect(text()).toBe('Másik')
    })

    it('asks nothing when only the server knows that the text has a Preview', async () => {
      await preview('Alfa')
      await click('add-text-submit')
      await preview('Beta')
      await type('Alfa')
      await toggleList()
      expect(rows()).toEqual(['Beta'])
      await restore()
      expect(question()).toBeUndefined()
      expect(text()).toBe('Beta')
    })

    it('a Preview finished while the question is open does not start', async () => {
      await preview('Első szöveg')
      await type('Második szöveg')
      const release = hold()
      await press()
      await toggleList()
      await restore()
      expect(question()).toContain('elvész')
      await release()
      expect(sounding.size).toBe(0)
      await clickIn('confirm-cancel')
      expect(text()).toBe('Második szöveg')
      expect(button()).toBe('play')
    })

    it.each([[true], [false]])('an item saved while its Preview was being made gets it after Cancel too (another one restored: %s)', async (restoring) => {
      await preview('Más szöveg')
      await type('tétel')
      await click('add-text-submit')
      await click('queue-row-text')
      const release = hold()
      await press()
      await click('edit-save')
      if (restoring) {
        await openAll()
        await restore()
        expect(text()).toBe('Más szöveg')
      }
      await click('edit-cancel')
      await release()
      await click('action-generate')
      expect(generated[0]).toMatchObject({ text: 'tétel', previewId: uuid(2) })
      expect(requested).toHaveLength(2)
    })

    it.each([[false, 2], [true, 1]])('a new take saved while being made takes the place of the audio there was, unless another was saved since (%s)', async (restoring, expected) => {
      await preview('tétel')
      await click('add-text-submit')
      await click('queue-row-text')
      await toggleList()
      if (restoring) await newTake()
      const release = hold()
      await newTake()
      await toggleList()
      await click('edit-save')
      if (restoring) {
        await toggleList()
        await restore(inList('earlier-restore').length - 1)
        await click('edit-save')
      }
      await release()
      await click('edit-cancel')
      await click('action-generate')
      expect(generated[0]).toMatchObject({ previewId: uuid(expected) })
    })

    it('asks nothing in an empty Composer, and keeps the Tags', async () => {
      storedWith({ text: 'Régi szöveg' })
      await type('  ')
      await get('add-text-submit').trigger('click')
      expect(get('add-text-error').exists()).toBe(true)
      const artist = get('meta-artist')
      await artist.setValue('Kovács')
      await openAll()
      await restore()
      expect(question()).toBeUndefined()
      expect(text()).toBe('Régi szöveg')
      expect(get('add-text-error').exists()).toBe(false)
      expect((get('meta-artist').element as HTMLInputElement).value).toBe('Kovács')
    })

    describe('while a Queue item is edited', () => {
      beforeEach(async () => {
        await preview('Más szöveg')
        await type('tétel')
        await click('add-text-submit')
        await click('queue-row-text')
        await openAll()
        await restore()
      })

      it('Save stores the restored values and audio; the unchanged text was not asked about', async () => {
        expect(question()).toBeUndefined()
        expect(text()).toBe('Más szöveg')
        await click('edit-save')
        await click('edit-cancel')
        expect(get('queue-row-text').text()).toBe('Más szöveg')
        await click('action-generate')
        expect(generated[0]).toMatchObject({ text: 'Más szöveg', previewId: uuid(1) })
        expect(requested).toHaveLength(1)
      })

      it('Cancel leaves the item as it was', async () => {
        await click('edit-cancel')
        expect(get('queue-row-text').text()).toBe('tétel')
        await click('action-generate')
        expect(generated[0]).toMatchObject({ text: 'tétel' })
        expect(generated[0]!.previewId).toBeUndefined()
      })
    })

    it('another take restored right after a save waits for a save of its own', async () => {
      await preview('tétel')
      await click('add-text-submit')
      await click('queue-row-text')
      await toggleList()
      await newTake()
      await toggleList()
      await click('edit-save')
      await toggleList()
      await restore()
      expect(get('edit-status').text()).toContain('Nem mentett')
      await click('edit-cancel')
      await click('action-generate')
      expect(generated[0]).toMatchObject({ previewId: uuid(2) })
    })

    it('the Preview the edited item carries, restored, leaves nothing to save', async () => {
      await preview('tétel')
      await click('add-text-submit')
      await click('queue-row-text')
      await type('átírva')
      await toggleList()
      await restore()
      await clickIn('confirm-ok')
      expect(text()).toBe('tétel')
      expect(get('edit-save').attributes('aria-disabled')).toBe('true')
    })

    describe('a Voice and Model no longer offered', () => {
      beforeEach(async () => {
        catalog.voicesByModel = { 'tts-1': [builtin('nova', 'Nova')] }
        await goTo('/library')
        await goTo('/generate')
      })

      it('the Voice is kept with a warning, and plays, also after a visit to another page', async () => {
        storedWith({ text: 'Régi szöveg', voiceId: 'coral' })
        await openAll()
        await restore()
        const check = async () => {
          expect(text()).toBe('Régi szöveg')
          expect(get('voice').text()).toContain('Coral')
          expect(get('voice-not-offered').text()).toContain('Coral – ezt a hangot ez a modell nem kínálja')
          expect(button()).toBe('play')
        }
        await check()
        await goTo('/library')
        await goTo('/generate')
        await check()
        await press()
        expect(source()).toBe(`/api/previews/${uuid(1)}/audio`)
        expect(requested).toHaveLength(0)
      })

      it('the Model is kept with a warning, and plays', async () => {
        storedWith({ model: 'regi-modell', speed: 1.5 })
        await openAll()
        await restore()
        expect(get('model').text()).toContain('regi-modell')
        expect(get('model-warning').exists()).toBe(true)
        expect(get('tempo').text()).toContain('1.5')
        expect(button()).toBe('play')
      })
    })

    it('`instructions` come back with the text, the Composer says so, and the next text has none', async () => {
      storedWith({ text: 'Régi szöveg', instructions: 'Suttogva' })
      await openAll()
      await restore()
      expect(get('instructions-note').text()).toBe('Külön utasítással készült, és ez a szöveggel marad, amíg a sorba nem teszed.')
      expect(button()).toBe('play')
      await type('Átírt szöveg')
      expect(get('instructions-note').exists()).toBe(true)
      await press()
      expect(requested[0]).toMatchObject({ text: 'Átírt szöveg', instructions: 'Suttogva' })
      await click('add-text-submit')
      expect(get('instructions-note').exists()).toBe(false)
      await preview('Következő')
      expect(requested[1]!.instructions).toBeUndefined()
      await click('action-generate')
      expect(generated[0]).toMatchObject({ text: 'Átírt szöveg', instructions: 'Suttogva', previewId: uuid(2) })
    })

    it('`instructions` restored into an edited item are saved with it, and go with a Preview without them', async () => {
      storedWith({ text: 'Régi szöveg', instructions: 'Suttogva' })
      await preview('tétel')
      await click('add-text-submit')
      await click('queue-row-text')
      await openAll()
      await restore()
      expect(get('instructions-note').text()).toBe('Külön utasítással készült, és mentéskor ez is a tételhez kerül.')
      await click('edit-save')
      expect(get('instructions-note').exists()).toBe(false)
      await toggleList()
      await restore()
      expect(text()).toBe('tétel')
      await click('edit-save')
      await click('action-generate')
      expect(generated[0]).toMatchObject({ text: 'tétel', previewId: uuid(2) })
      expect(generated[0]!.instructions).toBeUndefined()
    })

    it('a Preview finished after a restore is in the list, does not start, and replaces nothing', async () => {
      await preview('Jó napot!')
      await toggleList()
      const release = hold()
      await newTake()
      await clickIn('earlier-play')
      // The text has its Preview; make it another one's turn.
      await toggleList()
      storedWith({ text: 'Régi szöveg' })
      await openAll()
      await restore()
      expect(button()).toBe('play')
      await release()
      expect(sounding.size).toBe(0)
      expect(text()).toBe('Régi szöveg')
      await press()
      expect(source()).toBe(`/api/previews/${uuid(2)}/audio`)
      await openAll()
      expect(rows()).toHaveLength(3)
    })

    it('does not give way to another take of the same text finished later', async () => {
      await preview('Jó napot!')
      await toggleList()
      await newTake()
      const release = hold()
      await newTake()
      await restore()
      expect(get('add-text-submit').attributes('aria-disabled')).toBeUndefined()
      await release()
      expect(sounding.size).toBe(0)
      await press()
      expect(source()).toBe(`/api/previews/${uuid(1)}/audio`)
      expect(count()).toBe('3')
    })

    it('says so when the Preview was deleted meanwhile, and changes nothing in the Composer', async () => {
      await preview('Első szöveg')
      await preview('Második szöveg')
      await toggleList()
      stored = stored.filter((p) => p.id !== uuid(1))
      await restore()
      expect(error()).toBe('Az előhallgatás már nem érhető el.')
      expect(rows()).toEqual(['Második szöveg'])
      expect(text()).toBe('Második szöveg')
      expect(question()).toBeUndefined()
    })

    it('changes nothing when the server cannot answer, or the list was closed before it did', async () => {
      await preview('Első szöveg')
      await preview('Második szöveg')
      await toggleList()
      lookupFails = true
      await restore()
      expect(error()).toBeTruthy()
      expect(rows()).toHaveLength(2)
      expect(text()).toBe('Második szöveg')

      lookupFails = false
      let release!: () => void
      lookupGate = new Promise((resolve) => (release = resolve))
      await restore()
      await toggleList()
      release()
      await settle()
      expect(text()).toBe('Második szöveg')
    })

    it('names each button after its Preview', async () => {
      await preview('Első szöveg')
      await preview('Második szöveg')
      await toggleList()
      expect(inList('earlier-restore')[0]!.getAttribute('aria-label')).toMatch(/^Visszaállítás: Első szöveg, ma /)
    })
  })

  describe('a deleted Preview found out late', () => {
    let release: () => void
    beforeEach(async () => {
      storedBefore(2)
      await toggleList()
      await clickIn('earlier-view-all')
      stored = stored.filter((p) => p.id !== uuid(2))
      lookupGate = new Promise((resolve) => (release = resolve))
      playError = 'NotSupportedError'
      await clickIn('earlier-play')
      playError = undefined
    })

    it('goes without a word beside another sound, which keeps the focus', async () => {
      inList('earlier-play')[1]!.focus()
      await clickIn('earlier-play', 1)
      const playing = document.activeElement
      release()
      await settle()
      expect(rows()).toEqual(['régi 1'])
      expect(error()).toBeUndefined()
      expect(stopping()).toEqual([true])
      expect(document.activeElement).toBe(playing)
    })

    it('says nothing in a list opened again', async () => {
      await toggleList()
      release()
      await settle()
      await toggleList()
      expect(error()).toBeUndefined()
    })
  })
})
