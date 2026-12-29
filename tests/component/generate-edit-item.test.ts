import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody, setResponseStatus } from 'h3'
import type { Metadata } from '#core/client'
import App from '~/app.vue'
import { useRouter, useToast } from '#imports'
import { pickOption } from './select-menu'

// pcsontos/issue-tracker#234: a click on a Queue item loads it into the Composer, where it is
// saved in place or added as a new item. Tested on the whole app, since editing survives a page
// switch; only the HTTP API is faked, and what an item holds is read from the request it sends.

const builtin = (id: string, label = id) => ({ id, label, source: 'builtin' as const })
const VOICES = [builtin('nova', 'Nova'), builtin('coral', 'Coral'), builtin('onyx', 'Onyx')]
const fullCatalog = () => ({
  voices: VOICES,
  models: [{ ...builtin('tts-1'), provider: 'openai' }, { ...builtin('tts-2'), provider: 'openai' }],
  voicesByModel: {} as Record<string, typeof VOICES>,
  rates: {},
})
let catalog: ReturnType<typeof fullCatalog> & { catalogError?: string }
let defaultTags: Metadata
let generationDefaults: Record<string, string>
// When set, the Gateway's lists wait until the test releases them.
let catalogGate: Promise<void> | undefined
registerEndpoint('/api/tts/catalog', async () => {
  await catalogGate
  return catalog
})
registerEndpoint('/api/settings/defaults', () => ({ defaultTags }))
registerEndpoint('/api/settings/generation-defaults', () => ({ generationDefaults }))

type PostedBody = {
  text: string; voiceId: string; model: string; format: string; speed?: number; instructions?: string; metadata: Metadata
}
let posted: PostedBody[]
/** Texts whose request fails. */
let failing: Set<string>
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    const body = await readBody<PostedBody>(event)
    posted.push(body)
    if (!failing.has(body.text)) return { id: `gen-${posted.length}` }
    setResponseStatus(event, 502)
    return { error: { code: 'PROVIDER_UNAVAILABLE', message: 'Gateway down' } }
  }),
})
registerEndpoint('/api/generations', {
  method: 'GET',
  handler: () => ({ generations: [], total: 0, page: 1, pageSize: 5 }),
})

let w: VueWrapper
beforeEach(async () => {
  catalog = fullCatalog()
  catalogGate = undefined
  defaultTags = {}
  generationDefaults = { voiceId: 'nova', model: 'tts-1', format: 'mp3' }
  posted = []
  failing = new Set()
  await remount()
})
afterEach(async () => {
  await settle()
  w.unmount()
})

async function remount() {
  w?.unmount()
  localStorage.clear()
  useToast().clear()
  w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
  await settle()
}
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
const value = (test: string) => (get(test).element as HTMLInputElement).value
async function click(test: string, index = 0) {
  await all(test)[index]!.trigger('click')
  await settle()
}
async function type(test: string, text: string) {
  await get(test).setValue(text)
  await settle()
}
async function addText(text: string) {
  await type('add-text-input', text)
  await click('add-text-submit')
}
async function pick(menu: string, option: string) {
  await pickOption(w, menu, option)
  await settle()
}
const rowTexts = () => all('queue-row-text').map((r) => r.text())
const editing = () => get('edit-strip').exists()
/** Open the Queue item at this index. */
const open = (index: number) => click('queue-row-text', index)

// Dialogs teleport to <body>; a closed one may still animate out.
const openDialog = (test: string) =>
  [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
    .find((d) => d.dataset.state !== 'closed' && d.querySelector(`[data-test="${test}"]`))
const question = () => openDialog('confirm-dialog')?.querySelector('h2:not([style])')?.textContent?.trim()
/** A button in the open dialog, reached through the app's own component tree. */
async function clickInDialog(test: string) {
  await w.findAllComponents({ name: 'UButton' }).filter((b) => b.attributes('data-test') === test).at(-1)!.trigger('click')
  await settle()
}
const DISCARD = 'Elveted a módosításokat?'

/** Generate the Queue and close the summary; returns what was sent. */
async function generate() {
  posted = []
  await click('action-generate')
  await clickInDialog('progress-close')
  return posted
}
async function pickFile(input: string, name: string, content: string) {
  Object.defineProperty(get(input).element, 'files', { configurable: true, value: [new File([content], name)] })
  await get(input).trigger('change')
  await settle()
}
/** Import one Queue item with an own title, instructions and Tags. */
async function importItem(item: Record<string, unknown>) {
  await pickFile('batch-file-input', 'batch.json', JSON.stringify({ schema: 'echorecall.batch', version: 1, items: [item] }))
  await clickInDialog('batch-preview-confirm')
}

describe('Generate: load a Queue item into the Composer (#234)', () => {
  it('shows its text, Voice, Model, Format, Tempo and Tags, and Save changes that item only', async () => {
    await type('meta-artist', 'Me')
    await addText('first')
    await pick('voice', 'coral')
    await pick('model', 'tts-2')
    await pick('format', 'wav')
    await addText('second')

    await open(0)
    expect(get('edit-strip').text()).toContain('1. tétel szerkesztése')
    expect(value('add-text-input')).toBe('first')
    expect(get('voice').text()).toContain('Nova')
    expect(get('model').text()).toContain('tts-1')
    expect(get('format').text()).toContain('MP3')
    expect(value('meta-artist')).toBe('Me')

    await type('add-text-input', ' first, fixed ')
    await pick('voice', 'onyx')
    await click('edit-save')
    expect(editing()).toBe(true)
    expect(rowTexts()).toEqual(['first, fixed', 'second'])

    expect(await generate()).toMatchObject([
      { text: 'first, fixed', voiceId: 'onyx', model: 'tts-1', format: 'mp3', metadata: { artist: 'Me' } },
      { text: 'second', voiceId: 'coral', model: 'tts-2', format: 'wav', metadata: { artist: 'Me' } },
    ])
  })

  it.each([[['edit-save', 'edit-cancel']], [['edit-cancel']], [['edit-add-new']]])('after %s the unsent text, voice settings and Tags are back', async (end) => {
    await addText('first')
    await type('add-text-input', 'half a sentence')
    await pick('voice', 'coral')
    await type('meta-artist', 'Shared')
    await click('meta-text-add')
    await type('meta-text-desc', 'Mood')

    await open(0)
    expect(all('meta-text-entry')).toHaveLength(0)
    await type('add-text-input', 'first, fixed')
    await pick('voice', 'onyx')
    await type('meta-artist', 'Mine')
    for (const button of end) await click(button)

    expect(value('add-text-input')).toBe('half a sentence')
    expect(get('voice').text()).toContain('Coral')
    expect(value('meta-artist')).toBe('Shared')
    // A custom field still being filled in is unsent too.
    expect(value('meta-text-desc')).toBe('Mood')
  })

  it('Cancel drops the changes without a question; Escape does nothing', async () => {
    await addText('first')
    await open(0)
    await type('add-text-input', 'changed')
    await get('add-text-input').trigger('keydown', { key: 'Escape' })
    expect(editing()).toBe(true)
    await click('edit-cancel')
    expect(question()).toBeUndefined()
    expect(rowTexts()).toEqual(['first'])
  })
})

describe('Generate: opening a Queue item (#234)', () => {
  it('the text is a button, and the line below loads the item too', async () => {
    await addText('first')
    await addText('second')
    expect(get('queue-row-text').element.tagName).toBe('BUTTON')
    await click('queue-row-meta', 1)
    expect(value('add-text-input')).toBe('second')
    expect(all('queue-row').map((r) => r.attributes('aria-current'))).toEqual([undefined, 'true'])
    expect(all('queue-row')[1]!.find('[data-test="queue-row-editing"]').exists()).toBe(true)
  })

  it('the cursor goes to the end of the text, and back to the item afterwards', async () => {
    await addText('first')
    await open(0)
    const box = get('add-text-input').element as HTMLTextAreaElement
    expect(document.activeElement).toBe(box)
    expect([box.selectionStart, box.selectionEnd]).toEqual([5, 5])
    await click('edit-cancel')
    expect(document.activeElement).toBe(get('queue-row-text').element)
  })

  it('the checkbox and the handle do not load it, and the number follows a reorder', async () => {
    await addText('first')
    await addText('second')
    await click('queue-row-checkbox')
    await click('queue-row-handle')
    expect(editing()).toBe(false)
    await open(1)
    await all('queue-row-handle')[1]!.trigger('keydown', { key: 'ArrowUp', altKey: true })
    await settle()
    expect(rowTexts()).toEqual(['second', 'first'])
    expect(get('edit-strip').text()).toContain('1. tétel')
    expect(value('add-text-input')).toBe('second')
  })
})

describe('Generate: while a Queue item is edited (#234)', () => {
  it('its Tags are its own only if changed; the other items keep following the shared ones', async () => {
    await type('meta-artist', 'Shared')
    await addText('first')
    await addText('second')
    await addText('third')
    await open(0)
    expect(get('tags').text()).toContain('Csak a szerkesztett tételre érvényesek')
    await type('meta-artist', 'Mine')
    await click('edit-save')
    await open(1)
    await type('add-text-input', 'second, fixed')
    await click('edit-save')
    await click('edit-cancel')
    await type('meta-artist', 'Shared, later')
    expect((await generate()).map((b) => b.metadata.artist)).toEqual(['Mine', 'Shared, later', 'Shared, later'])
  })

  it('an item loaded from a queue file without Tags shows the shared ones, and Save keeps them', async () => {
    defaultTags = { artist: 'Shared', album: 'Album' }
    await remount()
    await pickFile('queue-file-input', 'queue.json', queueFile(['first']))
    await open(0)
    expect(value('meta-artist')).toBe('Shared')
    await type('meta-artist', 'Mine')
    await click('edit-save')
    expect((await generate())[0]!.metadata).toMatchObject({ artist: 'Mine', album: 'Album' })
  })

  it('a Tag field switched on while editing shows its shared value, and Save keeps it', async () => {
    defaultTags = { artist: 'Shared', comment: 'Comment' }
    await remount()
    const showComment = async (visible: boolean) => {
      const dialog = w.findComponent({ name: 'VisibleFieldsDialog' })
      const fields = dialog.props('fields') as { id: string; visible: boolean }[]
      dialog.vm.$emit('apply', fields.map((f) => (f.id === 'comment' ? { ...f, visible } : f)))
      await settle()
    }
    await showComment(false)
    await addText('first')
    await addText('second')
    await open(0)
    await showComment(true)
    expect(value('meta-comment')).toBe('Comment')
    // Not a change of the user's: leaving asks nothing.
    await open(1)
    expect(question()).toBeUndefined()
    await open(0)
    await type('meta-artist', 'Mine')
    await click('edit-save')
    expect((await generate())[0]!.metadata).toMatchObject({ artist: 'Mine', comment: 'Comment' })
  })

  it('voice settings chosen while editing do not become the last used ones', async () => {
    await pick('voice', 'coral')
    await addText('first')
    await open(0)
    await pick('voice', 'onyx')
    await pick('format', 'wav')
    await click('edit-save')
    w.unmount()
    w = await mountSuspended(App, { route: '/generate' })
    await settle()
    expect(get('voice').text()).toContain('Coral')
    expect(get('format').text()).toContain('MP3')
  })

  it('"Apply voice bar" applies the values shown, on the edited item too', async () => {
    await addText('first')
    await addText('second')
    await click('queue-row-checkbox', 0)
    await click('queue-row-checkbox', 1)
    await open(0)
    await pick('voice', 'onyx')
    await click('queue-apply-voice-bar')
    expect(editing()).toBe(true)
    // Nothing is left to save, so leaving asks nothing.
    await open(1)
    expect(question()).toBeUndefined()
    await click('edit-cancel')
    expect((await generate()).map((b) => b.voiceId)).toEqual(['onyx', 'onyx'])
  })

  it('Import takes the voice settings and Tags set aside', async () => {
    await type('meta-artist', 'Shared')
    await addText('first')
    await open(0)
    await pick('voice', 'onyx')
    await type('meta-artist', 'Mine')
    await pickFile('batch-file-input', 'batch.txt', 'imported')
    await clickInDialog('batch-preview-confirm')
    expect(editing()).toBe(true)
    await click('edit-cancel')
    const [, imported] = await generate()
    expect(imported).toMatchObject({ text: 'imported', voiceId: 'nova', metadata: { artist: 'Shared' } })
  })

  it('survives a page switch; what changed meanwhile reaches only the values set aside', async () => {
    generationDefaults = { voiceId: 'nova', model: 'tts-1', format: 'mp3' }
    defaultTags = { artist: 'Old artist' }
    await remount()
    await addText('first')
    await open(0)
    await type('add-text-input', 'first, fixed')
    await goTo('/settings')
    defaultTags = { artist: 'New artist' }
    generationDefaults = { voiceId: 'coral', model: 'tts-2', format: 'wav' }
    await goTo('/generate')
    expect(value('add-text-input')).toBe('first, fixed')
    expect(value('meta-artist')).toBe('Old artist')
    expect(get('voice').text()).toContain('Nova')
    expect(get('format').text()).toContain('MP3')

    await click('edit-save')
    await click('edit-cancel')
    expect(value('meta-artist')).toBe('New artist')
    expect(get('voice').text()).toContain('Coral')
    expect((await generate())[0]).toMatchObject({ text: 'first, fixed', voiceId: 'nova', format: 'mp3' })
  })

  it('a Voice its Model does not offer is kept with a warning; a new Model brings its first one', async () => {
    catalog.voicesByModel = { 'tts-1': [VOICES[0]!], 'tts-2': [VOICES[1]!] }
    await remount()
    await importItem({ text: 'first', voiceId: 'onyx', model: 'tts-1' })
    expect(get('voice-not-offered').exists()).toBe(false)
    await open(0)
    expect(get('voice').text()).toContain('Onyx')
    expect(get('voice-not-offered').text()).toContain('Onyx – a tétel hangját ez a modell nem kínálja')
    await pick('model', 'tts-2')
    expect(get('voice').text()).toContain('Coral')
    expect(get('voice-not-offered').exists()).toBe(false)
    await click('edit-cancel')
    expect(get('voice').text()).toContain('Nova')
    expect((await generate())[0]).toMatchObject({ voiceId: 'onyx', model: 'tts-1' })
  })

  it('without a Gateway the text can be saved, and adding a new item is disabled', async () => {
    await addText('first')
    await goTo('/settings')
    catalog = { ...catalog, models: [], catalogError: 'NO_BASE_URL' }
    await goTo('/generate')
    await open(0)
    expect(get('edit-add-new').attributes('disabled')).toBeDefined()
    await type('add-text-input', 'first, fixed')
    await click('edit-save')
    expect(rowTexts()).toEqual(['first, fixed'])
  })

  it('an item without a Model takes the first one offered, while edited too', async () => {
    generationDefaults = {}
    catalog = { ...catalog, models: [], catalogError: 'UNREACHABLE' }
    let release!: () => void
    catalogGate = new Promise((resolve) => { release = resolve })
    await remount()
    await addText('first')
    release()
    await settle()
    await open(0)
    await type('add-text-input', 'first, fixed')
    catalog = fullCatalog()
    await click('gateway-notice-retry')
    expect(get('model').text()).toContain('tts-1')
    await click('edit-save')
    expect((await generate())[0]).toMatchObject({ text: 'first, fixed', model: 'tts-1' })
  })
})

describe('Generate: Save and "Add as new item" (#234)', () => {
  it('the text is validated as when adding; ⌘↵ saves', async () => {
    await addText('first')
    await open(0)
    await type('add-text-input', '  ')
    await click('edit-save')
    expect(get('add-text-error').text()).toBe('Előbb adj meg szöveget.')
    await click('edit-add-new')
    expect(rowTexts()).toEqual(['first'])
    await type('add-text-input', 'fixed')
    await get('add-text-input').trigger('keydown', { key: 'Enter', metaKey: true })
    await settle()
    expect(rowTexts()).toEqual(['fixed'])
    expect(editing()).toBe(true)
  })

  it('the cost estimate follows a saved text', async () => {
    await addText('first')
    const before = get('queue-row-cost').text()
    await open(0)
    await type('add-text-input', 'a much longer text '.repeat(50))
    await click('edit-save')
    expect(get('queue-row-cost').text()).not.toBe(before)
  })

  it('a failed item is fixed and retried on its own, with its track number and a title from the new text', async () => {
    failing.add('second')
    await addText('first')
    await addText('second')
    await generate()
    await open(0)
    await type('add-text-input', 'second, fixed')
    await type('meta-artist', 'Mine')
    await click('edit-save')
    expect(get('queue-row-error').text()).toBe('Gateway down')

    posted = []
    await click('queue-row-retry')
    expect(posted).toMatchObject([
      { text: 'second, fixed', metadata: { title: 'second, fixed', track: '2', artist: 'Mine' } },
    ])
  })

  it('"Add as new item" adds a queued one at the end; the failed original is unchanged', async () => {
    failing.add('first')
    await addText('first')
    await generate()
    await addText('second')
    await open(0)
    await type('add-text-input', 'first, again')
    await pick('voice', 'onyx')
    await click('edit-add-new')
    expect(rowTexts()).toEqual(['first', 'second', 'first, again'])
    expect(all('queue-row-error')).toHaveLength(1)
    expect(await generate()).toMatchObject([
      { text: 'first', voiceId: 'nova', metadata: { title: 'first', track: '1' } },
      { text: 'second' },
      { text: 'first, again', voiceId: 'onyx', metadata: { title: 'first, again', track: '3' } },
    ])
  })

  it('an imported title, instructions and hidden Tags survive both', async () => {
    await importItem({
      text: 'first', voiceId: 'nova', model: 'tts-1', format: 'mp3', instructions: 'Speak clearly',
      metadata: { title: 'Lesson one', artist: 'Imported', composer: 'Not shown' },
    })
    await open(0)
    await type('add-text-input', 'first, fixed')
    await type('meta-artist', 'Mine')
    await click('edit-add-new')
    await open(0)
    await type('add-text-input', 'first, saved')
    await click('edit-save')
    expect(await generate()).toMatchObject([
      { text: 'first, saved', instructions: 'Speak clearly', metadata: { title: 'Lesson one', artist: 'Imported', composer: 'Not shown' } },
      { text: 'first, fixed', instructions: 'Speak clearly', metadata: { title: 'Lesson one', artist: 'Mine', composer: 'Not shown' } },
    ])
  })
})

const queueFile = (texts: string[]) => JSON.stringify({
  schema: 'echorecall.queue', version: 1,
  items: texts.map((text) => ({ text, voiceId: 'nova', model: 'tts-1', format: 'mp3', metadata: {}, source: 'text' })),
})
const fromMenu = async (label: string) => {
  const menu = w.findAllComponents({ name: 'UDropdownMenu' }).find((m) => m.find('[data-test="queue-more"]').exists())!
  const entry = (menu.props('items') as { label: string; onSelect?: () => void }[][]).flat().find((i) => i.label === label)!
  entry.onSelect!()
  await settle()
}

describe('Generate: unsaved changes to a Queue item (#234)', () => {
  // Each acts on the first item, which is the one edited; what is left of the Queue after it.
  const actions: [string, () => Promise<void>, string[]][] = [
    ['another item clicked', () => open(1), ['first', 'second']],
    ['Remove', () => click('remove-item'), ['second']],
    ['Delete selected', () => click('queue-delete-selected'), ['second']],
    ['Clear queue', () => fromMenu('Sor törlése'), []],
    ['Load queue', async () => {
      await pickFile('queue-file-input', 'queue.json', queueFile(['loaded']))
      expect(question()).toBe('Lecseréled a jelenlegi sort?')
      await clickInDialog('confirm-ok')
    }, ['loaded']],
    ['Generate', () => click('action-generate'), ['second']],
  ]
  const setUp = async () => {
    await addText('first')
    await addText('second')
    await click('queue-row-checkbox')
    await open(0)
  }

  it.each(actions)('%s: asks, and declining changes nothing', async (_name, act) => {
    await setUp()
    await type('add-text-input', 'changed')
    await act()
    expect(question()).toBe(DISCARD)
    expect(openDialog('confirm-dialog')!.textContent).toContain('A 1. tétel módosításait még nem mentetted.')
    await clickInDialog('confirm-cancel')
    expect(question()).toBeUndefined()
    expect(value('add-text-input')).toBe('changed')
    expect(rowTexts()).toEqual(['first', 'second'])
    expect(posted).toEqual([])
  })

  it.each(actions)('%s: agreeing drops the changes and goes on', async (name, act, left) => {
    await setUp()
    await type('add-text-input', 'changed')
    await act()
    await clickInDialog('confirm-ok')
    expect(rowTexts()).toEqual(left)
    expect(value('add-text-input')).toBe(name === 'another item clicked' ? 'second' : '')
    expect(posted.map((b) => b.text)).toEqual(name === 'Generate' ? ['first'] : [])
  })

  it.each(actions)('%s: without changes nothing is asked', async (name, act, left) => {
    await setUp()
    await act()
    expect(question()).toBeUndefined()
    expect(rowTexts()).toEqual(left)
    expect(editing()).toBe(name === 'another item clicked')
  })

  it('Retry of the edited item asks too', async () => {
    failing.add('first')
    await addText('first')
    await generate()
    posted = []
    await open(0)
    await type('meta-artist', 'Mine')
    await click('queue-row-retry')
    expect(question()).toBe(DISCARD)
    expect(posted).toEqual([])
    await clickInDialog('confirm-ok')
    expect(posted.map((b) => b.text)).toEqual(['first'])
  })

  it('an action on other items leaves editing open', async () => {
    await addText('first')
    await addText('second')
    await addText('third')
    await open(2)
    await type('add-text-input', 'changed')
    await click('remove-item', 0)
    await click('queue-row-checkbox', 0)
    await generate()
    expect(question()).toBeUndefined()
    expect(posted.map((b) => b.text)).toEqual(['second'])
    expect(value('add-text-input')).toBe('changed')
    expect(get('edit-strip').text()).toContain('1. tétel')
  })

  it('the question closes with the page, as if declined', async () => {
    await setUp()
    await type('add-text-input', 'changed')
    await open(1)
    await goTo('/library')
    expect(question()).toBeUndefined()
    await goTo('/generate')
    expect(question()).toBeUndefined()
    expect(value('add-text-input')).toBe('changed')
  })
})
