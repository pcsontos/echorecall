import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody } from 'h3'
import App from '~/app.vue'

// pcsontos/issue-tracker#271: the arrows and the dotted handle that reorder the Queue, tested at the
// page seam (#113); only the HTTP API is faked. Real dragging, the slot and the lifted item need a
// layout and a pointer, so they are checked by hand (the drop itself is in generate.test.ts).

registerEndpoint('/api/tts/catalog', () => ({
  voices: [{ id: 'nova', label: 'Nova', source: 'builtin' }],
  models: [{ id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' }],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' },
}))
let posted: { text: string; metadata: { track?: string } }[]
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    posted.push(await readBody(event))
    return { id: `gen-${posted.length}` }
  }),
})
registerEndpoint('/api/generations', {
  method: 'GET',
  handler: () => ({ generations: [], total: 0, page: 1, pageSize: 5 }),
})

let w: VueWrapper
beforeEach(async () => {
  posted = []
  localStorage.clear()
  await mount()
})
afterEach(async () => {
  await settle()
  w.unmount()
  vi.restoreAllMocks()
})

async function mount() {
  w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
  await settle()
}
async function settle() {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 2))
  }
}
const get = (test: string) => w.find(`[data-test="${test}"]`)
const all = (test: string) => w.findAll(`[data-test="${test}"]`)
async function click(test: string, index = 0) {
  await all(test)[index]!.trigger('click')
  await settle()
}
async function add(...texts: string[]) {
  for (const text of texts) {
    await get('add-text-input').setValue(text)
    await click('add-text-submit')
  }
}
const order = () => all('queue-row-text').map((r) => r.text())
const disabled = (test: string) => all(test).map((b) => b.attributes('disabled') !== undefined)
/** The control that has the focus, and the text of its Queue item. */
const focused = () => {
  const el = document.activeElement as HTMLElement
  return [el.dataset.test, el.closest('[data-test="queue-row"]')?.querySelector('[data-test="queue-row-text"]')?.textContent?.trim()]
}

describe('Generate: reorder the Queue with arrows (#271)', () => {
  it('an arrow moves the item by one place and the numbers follow', async () => {
    await add('first', 'second', 'third')
    await click('queue-row-down', 0)
    expect(order()).toEqual(['second', 'first', 'third'])
    expect(all('queue-row-handle').map((h) => h.text())).toEqual(['01', '02', '03'])
    await click('queue-row-up', 2)
    expect(order()).toEqual(['second', 'third', 'first'])
  })

  it('the first item cannot go up, nor the last one down', async () => {
    await add('first', 'second', 'third')
    expect(disabled('queue-row-up')).toEqual([true, false, false])
    expect(disabled('queue-row-down')).toEqual([false, false, true])
  })

  it('tracks are numbered in the new order', async () => {
    await add('first', 'second')
    await click('queue-row-down', 0)
    await click('action-generate')
    await vi.waitFor(() => expect(posted).toHaveLength(2))
    expect(posted.map((p) => [p.text, p.metadata.track])).toEqual([['second', '1'], ['first', '2']])
  })

  it('focus stays on the pressed arrow, and goes to the number at either end of the Queue', async () => {
    await add('first', 'second', 'third')
    await click('queue-row-down', 0)
    expect(focused()).toEqual(['queue-row-down', 'first'])
    // Not to the other arrow: Enter held down would move the item back.
    await click('queue-row-down', 1)
    expect(focused()).toEqual(['queue-row-handle', 'first'])
    await click('queue-row-up', 2)
    expect(focused()).toEqual(['queue-row-up', 'first'])
    await click('queue-row-up', 1)
    expect(focused()).toEqual(['queue-row-handle', 'first'])
  })

  it('announces every move, also when the position is the same as the last time', async () => {
    await add('first', 'second', 'third')
    await click('queue-row-down', 0)
    const region = get('queue-announcement')
    expect(region.text()).toBe('Áthelyezve: 2. hely a(z) 3 közül.')

    // Read step by step: happy-dom may lose the callback of a MutationObserver to garbage collection.
    const heard = [region.text()]
    void all('queue-row-up')[2]!.trigger('click')
    for (let i = 0; i < 50; i++) {
      await Promise.resolve()
      if (region.text() !== heard.at(-1)) heard.push(region.text())
    }
    expect(heard).toEqual(['Áthelyezve: 2. hely a(z) 3 közül.', '', 'Áthelyezve: 2. hely a(z) 3 közül.'])
  })

  it('Alt+↑ / Alt+↓ works on the arrows too, as their tooltip says', async () => {
    await add('first', 'second', 'third')
    await all('queue-row-down')[0]!.trigger('keydown', { key: 'ArrowDown', altKey: true })
    await settle()
    expect(order()).toEqual(['second', 'first', 'third'])
    expect(focused()).toEqual(['queue-row-down', 'first'])
  })

  it('neither an arrow nor the dotted handle loads the item or changes the selection', async () => {
    await add('first', 'second')
    await click('queue-row-down', 0)
    await click('queue-row-grip', 0)
    expect(get('edit-strip').exists()).toBe(false)
    expect(get('queue-selection-bar').exists()).toBe(false)
  })

  it('the edited item stays the edited one', async () => {
    await add('first', 'second', 'third')
    await click('queue-row-text', 0)
    await click('queue-row-down', 0)
    const edited = all('queue-row').filter((r) => r.attributes('aria-current'))
    expect(edited.map((r) => r.find('[data-test="queue-row-text"]').text())).toEqual(['first'])
  })

  it('a single item has no arrows and no dotted handle', async () => {
    await add('first')
    const controls = () => ['queue-row-up', 'queue-row-down', 'queue-row-grip'].map((c) => all(c).length)
    expect(controls()).toEqual([0, 0, 0])
    await add('second')
    expect(controls()).toEqual([2, 2, 2])
  })
})

describe('Generate: the reorder shortcut by system (#271)', () => {
  it.each([
    ['Macintosh; Intel Mac OS X 10_15_7', '⌥'],
    ['Windows NT 10.0; Win64; x64', 'Alt'],
  ])('%s: %s', async (system, key) => {
    w.unmount()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`Mozilla/5.0 (${system})`)
    await mount()
    await add('first', 'second')
    expect(get('queue-row-handle').attributes('aria-label')).toContain(`${key}+`)

    await all('queue-row-up')[1]!.trigger('pointermove')
    await vi.waitFor(() => expect(document.querySelector('[data-slot="kbds"]')).toBeTruthy())
    expect([...document.querySelectorAll('[data-slot="kbds"] kbd')].map((k) => k.textContent!.trim())).toEqual([key, '↑'])
  })
})
