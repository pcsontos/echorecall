import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import LibraryPage from '~/pages/library.vue'

// pcsontos/issue-tracker#201: copying a Recording's Source text from the inspector, tested
// at the page seam: mount /library and fake only the HTTP API and the browser's clipboard.

const SOURCE = '  First line.\nSecond line, with "quotes".\n\nLast paragraph. [sigh]\n'
const recording = (id: string, text: string) => ({
  id,
  text,
  voiceId: 'nova',
  model: null,
  format: 'mp3',
  speed: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  filename: `${id}.mp3`,
  audioUrl: `/api/generations/${id}/audio`,
  metadata: { title: `Title ${id}` },
})
registerEndpoint(
  '/api/generations',
  defineEventHandler(() => ({
    generations: [recording('r1', SOURCE), recording('r2', 'Another text')],
    total: 2,
    page: 1,
    pageSize: 20,
  })),
)

const FIELDS_KEY = 'echorecall:viewprefs:inspectorFields'
const COPIED = 'Forrásszöveg a vágólapra másolva'
const FAILED = 'A másolás nem sikerült'

const clipboardBefore = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value })
}

let wrapper: VueWrapper | undefined
beforeEach(() => {
  localStorage.removeItem(FIELDS_KEY)
  // Toasts live in shared state, so an earlier test's toast must not satisfy a later one.
  useToast().clear()
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  if (clipboardBefore) Object.defineProperty(navigator, 'clipboard', clipboardBefore)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(LibraryPage) }),
})
async function settle() {
  for (let i = 0; i < 5; i++) await flushPromises()
}
async function openRecording(index: number) {
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  await wrapper.findAll('[data-test="library-row"]')[index]!.trigger('click')
  await settle()
  return wrapper
}
const copyButton = (w: VueWrapper) => w.find('[data-test="copy-source-text"]')
async function copy(w: VueWrapper) {
  await copyButton(w).trigger('click')
  await settle()
}
const page = () => document.body.textContent ?? ''

describe('Library: copying the Source text (issue-tracker#201)', () => {
  it('puts the full, unchanged Source text of the selected Recording on the clipboard and confirms it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    const w = await openRecording(0)

    await copy(w)
    expect(writeText.mock.calls).toEqual([[SOURCE]])
    expect(page()).toContain(COPIED)
    expect(page()).not.toContain(FAILED)
    // Copying is not an edit.
    expect(w.find('[data-test="inspector-dirty"]').exists()).toBe(false)
    expect(w.find('[data-test="inspector-save"]').attributes('disabled')).toBeDefined()

    await w.findAll('[data-test="library-row"]')[1]!.trigger('click')
    await settle()
    await copy(w)
    expect(writeText).toHaveBeenLastCalledWith('Another text')
  })

  it('says so when the browser refuses the write', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError')) })
    const w = await openRecording(0)

    await copy(w)
    expect(page()).toContain(FAILED)
    expect(page()).not.toContain(COPIED)
    expect(w.find('[data-test="inspector-dirty"]').exists()).toBe(false)
  })

  it('says so when there is no clipboard at all (plain HTTP)', async () => {
    setClipboard(undefined)
    const w = await openRecording(0)

    await copy(w)
    expect(page()).toContain(FAILED)
    expect(page()).not.toContain(COPIED)
  })

  it('is a focusable, named button, and goes away with the hidden Source text block', async () => {
    const w = await openRecording(0)
    const button = copyButton(w)
    expect(button.element.tagName).toBe('BUTTON')
    expect(button.text()).toBe('Másolás')
    expect(button.attributes('aria-label')).toBe('Másolás: Forrásszöveg')
    ;(button.element as HTMLElement).focus()
    expect(document.activeElement).toBe(button.element)
    w.unmount()

    localStorage.setItem(FIELDS_KEY, JSON.stringify([{ id: 'sourceText', visible: false }]))
    const hidden = await openRecording(0)
    expect(hidden.find('[data-test="inspector-title"]').exists()).toBe(true)
    expect(copyButton(hidden).exists()).toBe(false)
  })
})
