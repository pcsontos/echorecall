import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineEventHandler, setResponseStatus } from 'h3'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import App from '~/app.vue'
import { useRouter, useToast } from '#imports'
import { pickOption } from './select-menu'

// pcsontos/issue-tracker#272: while a Queue item is edited, arrows in the Composer's header load the
// previous or the next one, and Save keeps the item open. Tested on the whole app; only the HTTP API
// is faked.

const builtin = (id: string, label = id) => ({ id, label, source: 'builtin' as const })
registerEndpoint('/api/tts/catalog', () => ({
  voices: [builtin('nova', 'Nova'), builtin('coral', 'Coral')],
  models: [{ ...builtin('tts-1'), provider: 'openai' }],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' },
}))
registerEndpoint('/api/generations', () => ({ generations: [], total: 0, page: 1, pageSize: 5 }))
/** When set, a Preview's request waits until the test releases it. */
let previewGate: Promise<void> | undefined
let previewFails: boolean
registerEndpoint('/api/previews', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    await previewGate
    if (!previewFails) return 'the-audio'
    setResponseStatus(event, 502)
    return { error: { code: 'PROVIDER_UNAVAILABLE', message: 'Gateway down' } }
  }),
})

// Vue leaves a browser's Blob as it is; happy-dom's has no tag to be told by, and would be proxied.
Object.defineProperty(Blob.prototype, Symbol.toStringTag, { configurable: true, value: 'Blob' })

let w: VueWrapper
beforeEach(async () => {
  previewGate = undefined
  previewFails = false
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
const get = (test: string) => w.find(`[data-test="${test}"]`)
const all = (test: string) => w.findAll(`[data-test="${test}"]`)
const text = () => (get('add-text-input').element as HTMLTextAreaElement).value
const artist = () => (get('meta-artist').element as HTMLInputElement).value
async function click(test: string, index = 0) {
  await all(test)[index]!.trigger('click')
  await settle()
}
async function type(test: string, value: string) {
  await get(test).setValue(value)
  await settle()
}
async function pick(menu: string, option: string) {
  await pickOption(w, menu, option)
  await settle()
}
async function addTexts(...texts: string[]) {
  for (const value of texts) {
    await type('add-text-input', value)
    await click('add-text-submit')
  }
}
const open = (index: number) => click('queue-row-text', index)
const rowTexts = () => all('queue-row-text').map((r) => r.text())
const outlined = () => all('queue-row').findIndex((r) => r.attributes('aria-current') === 'true')
const inactive = (test: string) => get(test).attributes('aria-disabled') === 'true'
const position = () => get('edit-position').text()
const status = () => get('edit-status').text()
const closeLabel = () => get('edit-cancel').text()
const focused = () => (document.activeElement as HTMLElement).dataset.test

const question = () =>
  [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
    .some((d) => d.dataset.state !== 'closed' && d.querySelector('[data-test="confirm-dialog"]'))
async function answer(test: 'confirm-ok' | 'confirm-cancel') {
  await w.findAllComponents({ name: 'UButton' }).filter((b) => b.attributes('data-test') === test).at(-1)!.trigger('click')
  await settle()
}

describe('Generate: step to the previous or next Queue item (pcsontos/issue-tracker#272)', () => {
  it('the arrows load the neighbour: text, voice settings and Tags', async () => {
    await type('meta-artist', 'Me')
    await addTexts('first')
    await pick('voice', 'coral')
    await addTexts('second', 'third')
    await open(0)
    await type('meta-artist', 'Mine')
    await click('edit-save')

    await click('edit-next')
    expect([text(), artist(), position(), outlined()]).toEqual(['second', 'Me', '2 / 3', 1])
    expect(get('voice').text()).toContain('Coral')
    await click('edit-next')
    expect([text(), position(), outlined()]).toEqual(['third', '3 / 3', 2])
    await click('edit-previous')
    await click('edit-previous')
    expect([text(), artist(), position(), outlined()]).toEqual(['first', 'Mine', '1 / 3', 0])
    expect(get('voice').text()).toContain('Nova')
  })

  it('does not go past the first or the last item', async () => {
    await addTexts('first', 'second')
    await open(0)
    expect([inactive('edit-previous'), inactive('edit-next')]).toEqual([true, false])
    await click('edit-previous')
    expect(text()).toBe('first')
    await click('edit-next')
    expect([inactive('edit-previous'), inactive('edit-next')]).toEqual([false, true])
    await click('edit-next')
    expect(text()).toBe('second')
  })

  it('follows the order of the Queue after a reorder, whichever items are selected', async () => {
    await addTexts('first', 'second', 'third')
    await click('queue-row-checkbox', 2)
    await open(0)
    await click('queue-row-down', 0)
    expect(rowTexts()).toEqual(['second', 'first', 'third'])
    expect(position()).toBe('2 / 3')
    await click('edit-previous')
    expect(text()).toBe('second')
  })

  it('with a single item there are no arrows and no position', async () => {
    await addTexts('first', 'second')
    await open(0)
    expect(get('edit-next').exists()).toBe(true)
    await click('remove-item', 1)
    for (const part of ['edit-previous', 'edit-position', 'edit-next']) expect(get(part).exists()).toBe(false)
    expect(get('edit-cancel').exists()).toBe(true)
  })

  it('asks before unsaved changes are lost', async () => {
    await addTexts('first', 'second')
    await open(0)
    await type('add-text-input', 'changed')
    await click('edit-next')
    expect(question()).toBe(true)
    await answer('confirm-cancel')
    expect([text(), position()]).toEqual(['changed', '1 / 2'])

    await click('edit-next')
    await answer('confirm-ok')
    expect(text()).toBe('second')
    expect(rowTexts()).toEqual(['first', 'second'])
  })

  it('brings the unsent text back after several items', async () => {
    await addTexts('first', 'second', 'third')
    await type('add-text-input', 'half a sentence')
    await open(0)
    await click('edit-next')
    await click('edit-next')
    await click('edit-cancel')
    expect(text()).toBe('half a sentence')
    expect(document.activeElement).toBe(all('queue-row-text')[2]!.element)
  })

  it('scrolls the Queue to the loaded item', async () => {
    const scrolled: string[] = []
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this.querySelector('[data-test="queue-row-text"]')!.textContent!.trim())
    })
    await addTexts('first', 'second')
    await open(0)
    scrolled.length = 0
    await click('edit-next')
    expect(scrolled).toEqual(['second'])
  })

  it('keeps the focus on the arrow, also at the end of the Queue, and announces the item', async () => {
    await addTexts('first', 'second')
    await open(0)
    ;(get('edit-next').element as HTMLElement).focus()
    await click('edit-next')
    expect(inactive('edit-next')).toBe(true)
    expect(focused()).toBe('edit-next')
    const title = get('edit-title')
    expect(title.attributes('aria-live')).toBe('polite')
    expect(title.text()).toBe('2. tétel szerkesztése')
  })

  it('an error shown for one item does not carry over to the next', async () => {
    await addTexts('first', 'second')
    await open(0)
    await type('add-text-input', ' ')
    await click('edit-save')
    expect(get('add-text-error').exists()).toBe(true)
    await click('edit-next')
    await answer('confirm-ok')
    expect(get('add-text-error').exists()).toBe(false)
  })
})

describe('Generate: Save keeps the Queue item open (pcsontos/issue-tracker#272)', () => {
  it('Save is inactive until something changes, and the header tells the state', async () => {
    await addTexts('first', 'second')
    await open(0)
    expect([status(), closeLabel(), inactive('edit-save')]).toEqual(['', 'Bezárás', true])

    await type('add-text-input', 'fixed')
    expect([status(), closeLabel(), inactive('edit-save')]).toEqual(['Nem mentett módosítás', 'Mégse', false])

    ;(get('edit-save').element as HTMLElement).focus()
    await click('edit-save')
    expect([status(), closeLabel(), inactive('edit-save')]).toEqual(['Mentve', 'Bezárás', true])
    expect(focused()).toBe('edit-save')
    expect([text(), rowTexts()]).toEqual(['fixed', ['fixed', 'second']])

    await type('add-text-input', 'fixed again')
    expect([status(), closeLabel()]).toEqual(['Nem mentett módosítás', 'Mégse'])
    await type('add-text-input', 'fixed')
    expect([status(), closeLabel()]).toEqual(['', 'Bezárás'])
  })

  it('after Save an arrow asks nothing, and the next item is not marked as saved', async () => {
    await addTexts('first', 'second')
    await open(0)
    await type('add-text-input', 'fixed')
    await click('edit-save')
    await click('edit-next')
    expect(question()).toBe(false)
    expect([text(), status()]).toEqual(['second', ''])
  })

  it.each<[string, () => Promise<void>]>([
    ['a voice setting', () => pick('voice', 'coral')],
    ['a Tag', () => type('meta-artist', 'Me')],
  ])('%s changed can be saved', async (_name, change) => {
    await addTexts('first')
    await open(0)
    await change()
    expect(inactive('edit-save')).toBe(false)
    await click('edit-save')
    expect([status(), inactive('edit-save')]).toEqual(['Mentve', true])
  })

  it('⌘↵ saves and stays; without changes it does nothing', async () => {
    await addTexts('first')
    await open(0)
    const submit = async () => {
      await get('add-text-input').trigger('keydown', { key: 'Enter', metaKey: true })
      await settle()
    }
    await submit()
    expect(status()).toBe('')
    await type('add-text-input', 'fixed')
    await submit()
    expect([status(), rowTexts()]).toEqual(['Mentve', ['fixed']])
  })

  it('Cancel drops only what changed since the last Save', async () => {
    await addTexts('first')
    await open(0)
    await type('add-text-input', 'saved')
    await click('edit-save')
    await type('add-text-input', 'dropped')
    await click('edit-cancel')
    expect(rowTexts()).toEqual(['saved'])
    expect(get('edit-strip').exists()).toBe(false)
  })
})

describe('Generate: Save and the Preview of the edited item (pcsontos/issue-tracker#272)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue()
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview')
  })
  const hasAudio = () => all('queue-row')[0]!.find('[data-test="queue-row-audio"]').exists()
  function hold() {
    let release!: () => void
    previewGate = new Promise((resolve) => { release = resolve })
    return async () => {
      release()
      await settle()
    }
  }
  /** Save the first of two items while its Preview is still being made. */
  async function saveWhileLoading() {
    await addTexts('first', 'second')
    await open(0)
    await type('add-text-input', 'fixed')
    const release = hold()
    await click('voice-preview')
    await click('edit-save')
    return release
  }

  it('a new Preview alone is unsaved: an arrow asks, and Save gives it to the item', async () => {
    await addTexts('first', 'second')
    await open(0)
    await click('voice-preview')
    expect([status(), inactive('edit-save')]).toEqual(['Nem mentett módosítás', false])
    await click('edit-next')
    expect(question()).toBe(true)
    await answer('confirm-cancel')

    await click('edit-save')
    expect(status()).toBe('Mentve')
    expect(all('queue-row')[0]!.find('[data-test="queue-row-audio"]').exists()).toBe(true)
    await click('edit-next')
    expect(question()).toBe(false)
    expect(text()).toBe('second')
  })

  it('Save while the Preview is being made is confirmed; the audio joins the item once it is there', async () => {
    const release = await saveWhileLoading()
    expect([status(), closeLabel(), inactive('edit-save')]).toEqual(['Mentve', 'Bezárás', true])
    expect(rowTexts()).toEqual(['fixed', 'second'])
    // The audio would be lost.
    await click('edit-next')
    expect(question()).toBe(true)
    await answer('confirm-cancel')

    await release()
    expect([status(), hasAudio()]).toEqual(['Mentve', true])
    await click('edit-next')
    expect(question()).toBe(false)
  })

  it('the audio joins the saved item while another page is open too', async () => {
    const release = await saveWhileLoading()
    await useRouter().push('/library')
    await settle()
    await release()
    await useRouter().push('/generate')
    await settle()
    expect([status(), hasAudio()]).toEqual(['Mentve', true])
  })

  it('the audio joins the item as it was saved, not a change made since', async () => {
    const release = await saveWhileLoading()
    await type('add-text-input', 'fixed again')
    await release()
    expect([status(), rowTexts()[0], hasAudio()]).toEqual(['Nem mentett módosítás', 'fixed', true])
    await click('edit-save')
    expect([rowTexts()[0], hasAudio()]).toEqual(['fixed again', false])
  })

  it('a Preview that fails after a save does not bring "Saved" back', async () => {
    await addTexts('first')
    await open(0)
    await type('add-text-input', 'fixed')
    await click('edit-save')
    previewFails = true
    await click('voice-preview')
    expect([status(), closeLabel(), inactive('edit-save')]).toEqual(['', 'Bezárás', true])
  })
})
