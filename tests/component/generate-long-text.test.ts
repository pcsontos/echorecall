import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import App from '~/app.vue'
import { useRouter } from '#imports'

// pcsontos/issue-tracker#270: over 6 displayed lines the text of a Queue item goes into a box of
// limited height. happy-dom has no layout, so here a line is 20 px high and holds 40 characters, or
// 35 in the narrower box, and an element off the page has no size. Scrolling, resizing and dragging
// are the browser's own and are checked by hand.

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
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.isConnected ? 220 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.isConnected) return 0
    const inBox = !!this.closest('[data-test="queue-row-text-box"]') && this.style.width !== '220px'
    return Math.ceil((this.textContent?.trim().length ?? 0) / (inBox ? 35 : 40)) * 20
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
async function addText(text: string) {
  await type(text)
  await click('add-text-submit')
}
const box = () => get('queue-row-text-box').element as HTMLElement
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
    box().style.height = '200px'

    await click('queue-row-text')
    await type(lines(9))
    await click('edit-save')
    expect(box().style.height).toBe('200px')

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

  it('a text shortened to 6 lines leaves the box, although it takes 7 inside', async () => {
    await addText(lines(7))
    await click('queue-row-text')
    await type(lines(6))
    await click('edit-save')
    expect(boxed()).toEqual([false])
  })

  it('the box is no higher than its text, nor than 60% of the visible list', async () => {
    await addText('x'.repeat(350))
    // 10 lines in the box, and 16 px for its padding and border.
    expect(box().style.maxHeight).toBe('min(216px, 60cqh)')
  })

  it('a chosen height is kept while another page is open', async () => {
    await addText(lines(7))
    box().style.height = '200px'
    await goTo('/library')
    await goTo('/generate')
    expect(box().style.height).toBe('200px')
  })
})
