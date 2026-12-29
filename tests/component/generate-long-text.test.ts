import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import App from '~/app.vue'

// pcsontos/issue-tracker#270: over 6 displayed lines the text of a Queue item goes into a box of
// limited height. happy-dom has no layout, so a line is 20 px high and holds 40 characters here;
// scrolling, resizing and dragging are the browser's own and are checked by hand.

const nova = { id: 'nova', label: 'Nova', source: 'builtin' as const }
registerEndpoint('/api/tts/catalog', () => ({
  voices: [nova],
  models: [{ id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' }],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' },
}))
registerEndpoint('/api/generations', () => ({ generations: [], total: 0, page: 1, pageSize: 5 }))

const lines = (n: number) => 'x'.repeat(n * 40)

let observers: Set<() => void>
let w: VueWrapper
beforeEach(async () => {
  observers = new Set()
  vi.stubGlobal('ResizeObserver', class {
    run: () => void
    constructor(callback: ResizeObserverCallback) {
      this.run = () => callback([], this as unknown as ResizeObserver)
    }

    observe() { observers.add(this.run) }
    unobserve() {}
    disconnect() { observers.delete(this.run) }
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return Math.ceil((this.textContent?.trim().length ?? 0) / 40) * 20
  })
  localStorage.clear()
  w = await mountSuspended(App, { route: '/generate', attachTo: document.body })
  await settle()
})
afterEach(async () => {
  await settle()
  w.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function settle() {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    observers.forEach((run) => run())
    await new Promise((r) => setTimeout(r, 2))
  }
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
async function addText(text: string) {
  await type(text)
  await click('add-text-submit')
}
/** Whether each Queue item shows its text in a box. */
const boxed = () => all('queue-row').map((r) => r.find('[data-test="queue-row-text-box"]').exists())

describe('Generate: long text in a Queue item (#270)', () => {
  it('goes into a box over 6 lines only, with the settings and cost outside it', async () => {
    await addText(lines(6))
    await addText(lines(7))
    expect(boxed()).toEqual([false, true])
    expect(get('queue-row-text-box').text()).toBe(lines(7))
    expect(all('queue-row')[1]!.find('[data-test="queue-row-meta"]').text()).toContain('mp3')
  })

  it('a click on the text loads the item; scrolling or pressing the box itself does not', async () => {
    await addText(lines(7))
    await get('queue-row-text-box').trigger('scroll')
    await click('queue-row-text-box')
    expect(get('edit-strip').exists()).toBe(false)
    await click('queue-row-text')
    expect(get('edit-strip').exists()).toBe(true)
  })

  it('the box follows the length of the saved text, and a chosen height goes with it', async () => {
    await addText(lines(7))
    // What the browser writes when the corner is dragged.
    ;(get('queue-row-text-box').element as HTMLElement).style.height = '200px'

    await click('queue-row-text')
    await type(lines(9))
    await click('edit-save')
    expect((get('queue-row-text-box').element as HTMLElement).style.height).toBe('200px')

    await click('queue-row-text')
    await type(lines(2))
    await click('edit-save')
    expect(boxed()).toEqual([false])
    expect((get('queue-row-text').element.parentElement as HTMLElement).style.height).toBe('')

    await click('queue-row-text')
    await type(lines(8))
    await click('edit-save')
    expect(boxed()).toEqual([true])
  })
})
