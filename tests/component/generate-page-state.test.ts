import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody, setResponseStatus } from 'h3'
import type { Metadata } from '#core/client'
import App from '~/app.vue'
import { useRouter, useToast } from '#imports'
import { pickOption } from './select-menu'

// #259: Generate keeps its state and its run across page switches. Tested on the whole app
// with real route changes, since the page is kept alive by app.vue; only the HTTP API is faked.

const builtin = (id: string, label = id) => ({ id, label, source: 'builtin' as const })
const VOICES = [builtin('nova', 'Nova'), builtin('coral', 'Coral')]
const fullCatalog = () => ({
  voices: VOICES,
  models: [{ ...builtin('tts-1'), provider: 'openai' }, { ...builtin('tts-2'), provider: 'openai' }],
  voicesByModel: {} as Record<string, typeof VOICES>,
  rates: {},
})
let catalog: ReturnType<typeof fullCatalog>
let defaultTags: Metadata
let generationDefaults: Record<string, string>
let recordings: { id: string; filename: string }[]
// When set, the Gateway's lists wait until the test releases them.
let catalogGate: Promise<void> | undefined
registerEndpoint('/api/tts/catalog', async () => {
  await catalogGate
  return catalog
})
registerEndpoint('/api/settings/defaults', () => ({ defaultTags }))
registerEndpoint('/api/settings/generation-defaults', () => ({ generationDefaults }))

type Outcome = { ok: true } | { ok: false; message: string }
type PostedBody = { text: string; voiceId: string; model: string; metadata: Metadata }
let posted: PostedBody[] = []
let pending: ((o: Outcome) => void)[] = []
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    posted.push(await readBody<PostedBody>(event))
    const outcome = await new Promise<Outcome>((resolve) => pending.push(resolve))
    if (outcome.ok) return { id: `gen-${posted.length}` }
    setResponseStatus(event, 502)
    return { error: { code: 'PROVIDER_UNAVAILABLE', message: outcome.message } }
  }),
})
registerEndpoint('/api/generations', {
  method: 'GET',
  handler: () => ({ generations: recordings, total: recordings.length, page: 1, pageSize: 5 }),
})

let w: VueWrapper
beforeEach(async () => {
  catalog = fullCatalog()
  catalogGate = undefined
  defaultTags = {}
  generationDefaults = { voiceId: 'nova', model: 'tts-1', format: 'mp3' }
  recordings = []
  posted = []
  pending = []
  localStorage.clear()
  useToast().clear()
  w = await mountSuspended(App, { route: '/generate' })
  await settle()
})
afterEach(async () => {
  for (const release of pending) release({ ok: true })
  await settle()
  w.unmount()
})

async function settle() {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 2))
  }
}
/** Hold the Gateway's answer; the returned function lets it through. */
function holdCatalog() {
  let release!: () => void
  catalogGate = new Promise((resolve) => { release = resolve })
  return async () => {
    catalogGate = undefined
    release()
    await settle()
  }
}
async function goTo(path: string) {
  await useRouter().push(path)
  await settle()
}
const get = (test: string) => w.find(`[data-test="${test}"]`)
const value = (test: string) => (get(test).element as HTMLInputElement).value
async function click(test: string) {
  await get(test).trigger('click')
  await settle()
}
async function addText(text: string) {
  await get('add-text-input').setValue(text)
  await click('add-text-submit')
}
const rowTexts = () => w.findAll('[data-test="queue-row-text"]').map((r) => r.text())
/** Settle the oldest held POST and let the app react. */
async function answer(outcome: Outcome = { ok: true }) {
  await settle()
  pending.shift()!(outcome)
  await settle()
}

describe('Generate keeps its state across page switches (#259)', () => {
  it.each(['/library', '/settings'])('the Queue, the text, the Tags and "Number from" survive a visit to %s', async (away) => {
    await addText('first')
    await addText('second')
    await addText('third')
    await w.findAll('[data-test="queue-row-handle"]')[2]!.trigger('keydown', { key: 'ArrowUp', altKey: true })
    await w.findAll('[data-test="queue-row-checkbox"]')[1]!.trigger('click')
    await get('add-text-input').setValue('half a sentence')
    await get('meta-artist').setValue('Me')
    await get('start-track-input').setValue('7')
    await get('start-track-input').trigger('blur')
    await settle()

    await goTo(away)
    expect(get('generate').exists()).toBe(false)
    await goTo('/generate')

    expect(rowTexts()).toEqual(['first', 'third', 'second'])
    expect(w.findAll('[data-test="queue-row-checkbox"]').map((c) => c.attributes('aria-checked'))).toEqual(['false', 'true', 'false'])
    expect(value('add-text-input')).toBe('half a sentence')
    expect(value('meta-artist')).toBe('Me')
    expect(value('start-track-input')).toBe('7')
  })
})

// Dialogs and menus teleport to <body>; only an open one counts (a closed one may still animate out).
const onScreen = (selector: string) =>
  [...document.body.querySelectorAll<HTMLElement>(selector)].filter((el) => el.dataset.state !== 'closed')
const openDialogs = () => onScreen('[role="dialog"], [role="alertdialog"]')
const runDialog = () => onScreen('[data-test="progress-modal"]')[0]
const inRunDialog = (test: string) =>
  runDialog()?.querySelector(`[data-test="${test}"]`)?.textContent?.replace(/\s+/g, ' ').trim()
/** A button in a dialog, reached through the app's own component tree. */
async function clickInDialog(test: string) {
  await w.findAllComponents({ name: 'UButton' }).find((b) => b.attributes('data-test') === test)!.trigger('click')
  await settle()
}

describe('Generate: a run goes on while another page is shown (#259)', () => {
  it('hides the dialog while away and shows the current progress on return', async () => {
    await addText('first')
    await addText('second')
    await click('action-generate')
    expect(inRunDialog('progress-count')).toBe('1 / 2')

    await goTo('/library')
    expect(openDialogs()).toEqual([])
    await answer()
    expect(posted.map((b) => b.text)).toEqual(['first', 'second'])
    expect(openDialogs()).toEqual([])

    await goTo('/generate')
    expect(openDialogs()).toHaveLength(1)
    expect(inRunDialog('progress-count')).toBe('2 / 2')
  })

  it('shows the summary of a run that ended meanwhile, and retries its failed Queue item', async () => {
    await addText('first')
    await addText('second')
    await click('action-generate')
    await goTo('/library')
    await answer({ ok: false, message: 'Gateway down' })
    await answer()

    await goTo('/generate')
    expect(inRunDialog('progress-summary')).toBe('1 sikeres · 1 sikertelen · 0 kimaradt')
    expect(rowTexts()).toEqual(['first'])

    await clickInDialog('progress-retry-failed')
    await answer()
    expect(posted.map((b) => b.text)).toEqual(['first', 'second', 'first'])
    expect(rowTexts()).toEqual([])
  })
})

describe('Generate: a run and what changed while away (#259)', () => {
  it('the Stop question does not come back with the dialog', async () => {
    await addText('first')
    await click('action-generate')
    await clickInDialog('progress-close')
    expect(inRunDialog('progress-cancel-confirm')).toBeDefined()
    await goTo('/library')
    await goTo('/generate')
    expect(runDialog()).toBeDefined()
    expect(inRunDialog('progress-cancel-confirm')).toBeUndefined()
  })

  it('without a Gateway address on return, Retry is disabled and the dialog says why', async () => {
    await addText('first')
    await click('action-generate')
    await goTo('/settings')
    await answer({ ok: false, message: 'Gateway down' })
    catalog = { ...catalog, models: [], catalogError: 'NO_BASE_URL' } as typeof catalog
    await goTo('/generate')
    expect(runDialog()!.querySelector('[data-test="progress-retry-failed"]')!.hasAttribute('disabled')).toBe(true)
    expect(inRunDialog('progress-blocked')).toBe('Generálni az átjáró megadása után lehet.')
    await clickInDialog('progress-close')
    expect(get('queue-row-retry').attributes('disabled')).toBeDefined()
  })
})

describe('Generate: open dialogs close on leaving (#259)', () => {
  const pick = async (input: string, name: string, content: string) => {
    const el = get(input).element as HTMLInputElement
    Object.defineProperty(el, 'files', { configurable: true, value: [new File([content], name)] })
    await get(input).trigger('change')
    await settle()
  }
  const queueFile = JSON.stringify({
    schema: 'echorecall.queue', version: 1,
    items: [{ text: 'loaded', voiceId: 'nova', model: 'tts-1', format: 'mp3', metadata: {}, source: 'text' }],
  })
  const cases: [string, () => Promise<void>][] = [
    ['Visible fields', () => click('metadata-configure-fields')],
    ['batch preview', () => pick('batch-file-input', 'batch.txt', 'one\ntwo')],
    ['Replace queue', () => pick('queue-file-input', 'queue.json', queueFile)],
    ['Tempo', () => click('tempo')],
    ['calendar', () => click('meta-recordedAt-trigger')],
  ]
  it.each(cases)('%s: gone on the other page and on return, as if cancelled', async (_name, open) => {
    await addText('first')
    await open()
    expect(openDialogs()).toHaveLength(1)

    await goTo('/library')
    expect(openDialogs()).toEqual([])
    await goTo('/generate')
    expect(openDialogs()).toEqual([])
    expect(rowTexts()).toEqual(['first'])
  })

  it('a batch file still being read on leaving asks nothing on the other page', async () => {
    const release = holdCatalog()
    w.unmount()
    w = await mountSuspended(App, { route: '/generate' })
    await settle()
    await pick('batch-file-input', 'batch.txt', 'one\ntwo')
    await goTo('/library')
    await release()
    expect(openDialogs()).toEqual([])
    await goTo('/generate')
    expect(openDialogs()).toEqual([])
  })

  it('the Reactions menu closes too', async () => {
    catalog = { ...catalog, models: [{ ...builtin('voicestudio-omnivoice'), provider: 'openai' }] }
    generationDefaults = { model: 'voicestudio-omnivoice' }
    w.unmount()
    w = await mountSuspended(App, { route: '/generate' })
    await settle()
    await click('reactions')
    expect(onScreen('[role="menu"]')).toHaveLength(1)
    await goTo('/library')
    expect(onScreen('[role="menu"]')).toEqual([])
  })

  it.each([['queue-more', '[role="menu"]'], ['voice', '[role="listbox"]'], ['model', '[role="listbox"]'], ['format', '[role="listbox"]']])('the %s menu closes too', async (trigger, menu) => {
    await click(trigger)
    if (onScreen(menu).length === 0) {
      await get(trigger).trigger('pointerdown', { button: 0, ctrlKey: false })
      await settle()
    }
    expect(onScreen(menu).length).toBeGreaterThan(0)
    await goTo('/library')
    expect(onScreen(menu)).toEqual([])
  })
})

describe('Generate: the run shows elsewhere (#259)', () => {
  const nav = () => get('nav-generate')
  const spinning = () => nav().find('.animate-spin').exists()
  const toasts = () => onScreen('li[data-state="open"][data-swipe-direction]')
  const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim()

  it('the sidebar shows a spinner and n/N, named for screen readers, only on another page and during the run', async () => {
    await addText('first')
    await addText('second')
    await click('action-generate')
    expect(spinning()).toBe(false)
    expect(get('nav-generate-count').exists()).toBe(false)

    await goTo('/settings')
    expect(spinning()).toBe(true)
    expect(get('nav-generate-count').text()).toBe('1/2')
    expect(nav().attributes('aria-label')).toBe('Létrehozás, generálás folyamatban: 1/2')
    // The only sign of the progress in a collapsed sidebar (pcsontos/issue-tracker#274).
    await nav().trigger('focus')
    await settle()
    expect(onScreen('[role="tooltip"]').map(text)).toEqual(['Létrehozás, generálás folyamatban: 1/2'])
    await nav().trigger('blur')
    await answer()
    expect(get('nav-generate-count').text()).toBe('2/2')

    await goTo('/generate')
    expect(spinning()).toBe(false)
    expect(nav().attributes('aria-label')).toBe('Létrehozás')

    await goTo('/settings')
    await answer()
    expect(spinning()).toBe(false)
    expect(get('nav-generate-count').exists()).toBe(false)
  })

  it('a run that ends while away raises one toast that opens Generate and is gone there', async () => {
    await addText('first')
    await addText('second')
    await click('action-generate')
    await goTo('/library')
    await answer()
    expect(toasts()).toHaveLength(0)
    await answer({ ok: false, message: 'Gateway down' })
    expect(toasts()).toHaveLength(1)
    expect(text(toasts()[0]!)).toContain('Generálás kész')
    expect(text(toasts()[0]!)).toContain('1 sikeres · 1 sikertelen')

    const open = [...toasts()[0]!.querySelectorAll('a')].find((a) => text(a) === 'Megnyitás')!
    open.click()
    await settle()
    await new Promise((r) => setTimeout(r, 250))
    expect(useRouter().currentRoute.value.path).toBe('/generate')
    expect(inRunDialog('progress-summary')).toBe('1 sikeres · 1 sikertelen · 0 kimaradt')
    expect(toasts()).toHaveLength(0)
  })

  it.each([
    ['disappears by itself without failures', { ok: true } as Outcome, 0],
    ['stays with failures', { ok: false, message: 'Gateway down' } as Outcome, 1],
  ])('the toast %s', async (_name, outcome, left) => {
    await addText('first')
    await click('action-generate')
    await goTo('/library')
    await answer(outcome)
    expect(toasts()).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 5600))
    await settle()
    expect(toasts()).toHaveLength(left)
    await goTo('/generate')
    await new Promise((r) => setTimeout(r, 250))
    expect(toasts()).toHaveLength(0)
  }, 15000)

  it('no toast when the run ends on Generate', async () => {
    await addText('first')
    await click('action-generate')
    await goTo('/library')
    await goTo('/generate')
    await answer()
    expect(toasts()).toHaveLength(0)
  })
})

describe('Generate: what changed meanwhile is read again on return (#259)', () => {
  const remount = async () => {
    w.unmount()
    w = await mountSuspended(App, { route: '/generate' })
    await settle()
  }

  it('a changed default Tag reaches an untouched field; an edited or a cleared one stays', async () => {
    defaultTags = { artist: 'Old artist', album: 'Old album', genre: 'Old genre', comment: 'Old comment' }
    await remount()
    await get('meta-album').setValue('Mine')
    await get('meta-genre').setValue('')
    await addText('first')

    await goTo('/settings')
    defaultTags = { artist: 'New artist', album: 'New album', genre: 'New genre' }
    await goTo('/generate')

    expect(value('meta-artist')).toBe('New artist')
    expect(value('meta-album')).toBe('Mine')
    expect(value('meta-genre')).toBe('')
    // A default taken away leaves an untouched field empty.
    expect(value('meta-comment')).toBe('')

    // The waiting Queue item follows the Tags.
    await click('action-generate')
    expect(posted[0]!.metadata).toMatchObject({ artist: 'New artist', album: 'Mine' })
    expect(posted[0]!.metadata).not.toHaveProperty('genre')
  })

  it('a changed default Tag does not wait for the Gateway', async () => {
    await addText('first')
    await goTo('/settings')
    defaultTags = { artist: 'New artist' }
    const release = holdCatalog()
    await goTo('/generate')
    await click('action-generate')
    expect(posted[0]!.metadata).toMatchObject({ artist: 'New artist' })
    await release()
  })

  it('leaving and returning during the first load ends with the same voice settings', async () => {
    generationDefaults = {}
    const release = holdCatalog()
    await remount()
    await goTo('/library')
    await goTo('/generate')
    catalog = { ...catalog, voicesByModel: { 'tts-1': VOICES } }
    await release()
    expect(get('model').text()).toContain('tts-1')
    expect(get('voice').text()).toContain('Nova')
    expect(get('voice-warning').exists()).toBe(false)
  })

  it('a Queue item without a Model takes the first one when an address was set meanwhile', async () => {
    generationDefaults = {}
    const { models } = catalog
    catalog = { ...catalog, models: [], catalogError: 'NO_BASE_URL' } as typeof catalog
    const release = holdCatalog()
    await remount()
    await addText('first')
    await release()
    await goTo('/settings')
    catalog = { ...fullCatalog(), models }
    await goTo('/generate')
    await click('action-generate')
    expect(posted[0]).toMatchObject({ model: 'tts-1', voiceId: 'nova' })
  })

  it('an edit back to the default is still an edit', async () => {
    defaultTags = { artist: 'Old artist' }
    await remount()
    await get('meta-artist').setValue('Me')
    await get('meta-artist').setValue('Old artist')
    await goTo('/settings')
    defaultTags = { artist: 'New artist' }
    await goTo('/generate')
    expect(value('meta-artist')).toBe('Old artist')
  })

  it('a run in progress keeps its Tags and track numbers when a default Tag changes', async () => {
    defaultTags = { artist: 'Old artist' }
    await remount()
    await addText('first')
    await addText('second')
    await click('action-generate')
    await goTo('/settings')
    defaultTags = { artist: 'New artist' }
    await goTo('/generate')
    await answer()
    expect(posted[1]!.metadata).toMatchObject({ artist: 'Old artist', title: 'second', track: '2' })
    await answer()
    expect(value('meta-artist')).toBe('New artist')
  })

  it('a failed Queue item keeps its track number when a default Tag changes meanwhile', async () => {
    defaultTags = { artist: 'Me' }
    await remount()
    await addText('first')
    await addText('second')
    await click('action-generate')
    await answer()
    await answer({ ok: false, message: 'Gateway down' })
    await clickInDialog('progress-close')
    await goTo('/library')
    defaultTags = { artist: 'New artist' }
    await goTo('/generate')
    await click('queue-row-retry')
    expect(posted[2]!.metadata).toMatchObject({ artist: 'New artist', title: 'second', track: '2' })
  })

  it('a withdrawn Model is kept with a warning, and waiting Queue items keep theirs', async () => {
    await addText('first')
    await goTo('/settings')
    catalog = { ...catalog, models: catalog.models.slice(1) }
    await goTo('/generate')
    expect(get('model').text()).toContain('tts-1')
    expect(get('model-warning').exists()).toBe(true)
    await click('action-generate')
    expect(posted[0]).toMatchObject({ voiceId: 'nova', model: 'tts-1' })
  })

  it('a Voice the Model no longer offers gives way to the first one offered, not in waiting Queue items', async () => {
    await addText('first')
    await goTo('/settings')
    catalog = { ...catalog, voicesByModel: { 'tts-1': [VOICES[1]!] } }
    await goTo('/generate')
    expect(get('voice').text()).toContain('Coral')
    expect(get('voice-warning').text()).toContain('Nova')
    await click('action-generate')
    expect(posted[0]!.voiceId).toBe('nova')
  })

  it('changed Defaults apply to settings never chosen here; the last used value wins', async () => {
    await pickOption(w, 'voice', 'coral')
    await settle()
    await goTo('/settings')
    generationDefaults = { voiceId: 'nova', model: 'tts-2', format: 'wav' }
    await goTo('/generate')
    expect(get('voice').text()).toContain('Coral')
    expect(get('model').text()).toContain('tts-2')
    expect(get('format').text()).toContain('WAV')
  })

  it('an unreachable Gateway keeps the Model that was taken from its list', async () => {
    generationDefaults = {}
    await remount()
    expect(get('model').text()).toContain('tts-1')
    await goTo('/settings')
    catalog = { ...catalog, models: [], catalogError: 'UNREACHABLE' } as typeof catalog
    await goTo('/generate')
    expect(get('model').text()).toContain('tts-1')
    expect(get('gateway-notice').exists()).toBe(true)
  })

  it('"Recently generated" is up to date', async () => {
    recordings = [{ id: 'a', filename: 'old.mp3' }]
    await remount()
    expect(get('generate').text()).toContain('old')
    await goTo('/library')
    recordings = [{ id: 'b', filename: 'renamed.mp3' }]
    await goTo('/generate')
    expect(get('generate').text()).toContain('renamed')
    expect(get('generate').text()).not.toContain('old')
  })

  it('a reload starts with an empty Queue and text', async () => {
    await addText('first')
    await get('add-text-input').setValue('half a sentence')
    await remount()
    expect(rowTexts()).toEqual([])
    expect(value('add-text-input')).toBe('')
  })
})

it('the scroll positions come back on Generate (#259)', async () => {
  await addText('first')
  const column = get('composer').element.parentElement!
  const queue = get('queue-row').element.parentElement!
  for (const [el, top] of [[column, 120], [queue, 40]] as const) {
    el.scrollTop = top
    el.dispatchEvent(new Event('scroll'))
  }
  await goTo('/library')
  // happy-dom keeps the positions; a browser drops them when it detaches the page.
  column.scrollTop = 0
  queue.scrollTop = 0
  await goTo('/generate')
  expect([column.scrollTop, queue.scrollTop]).toEqual([120, 40])
})
