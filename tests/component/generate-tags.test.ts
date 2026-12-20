import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { CalendarDate } from '@internationalized/date'
import type { Metadata } from '#core/client'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'

// #121: the Tags section and the Visible fields dialog on Generate, tested at the
// page seam (#113): mount /generate and fake only the HTTP API. A Queue item's Tags
// are not shown in the Queue panel, so they are read from the panel's `items` prop
// until running the Queue (#123) makes them observable in the POST body.

const catalog = {
  voices: [{ id: 'nova', label: 'Nova', source: 'builtin' }],
  models: [{ id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' }],
  voicesByModel: {},
  rates: {},
}
let defaultTags: Metadata = {}
// When set, GET /api/settings/defaults waits until the test releases it.
let defaultsGate: Promise<void> | undefined
registerEndpoint('/api/tts/catalog', () => catalog)
registerEndpoint('/api/settings/defaults', async () => {
  await defaultsGate
  return { defaultTags }
})
registerEndpoint('/api/settings/generation-defaults', () => ({ generationDefaults: {} }))

const FIELDS_KEY = 'echorecall:viewprefs:metadataFields'

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  defaultTags = {}
  defaultsGate = undefined
  localStorage.clear()
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(GeneratePage) }),
})

async function mountPage() {
  wrapper = await mountSuspended(Host)
  for (let i = 0; i < 6; i++) await flushPromises()
  return wrapper
}

async function addText(w: VueWrapper, text: string) {
  const box = w.find('[data-test="add-text-input"]')
  await box.setValue(text)
  await box.trigger('keydown', { key: 'Enter', metaKey: true })
  await flushPromises()
}

/** The Tags of the Queue items, as handed to the Queue panel. */
function queueTags(w: VueWrapper): Metadata[] {
  const panel = w.findComponent({ name: 'QueuePanel' })
  return (panel.props('items') as { metadata: Metadata }[]).map((i) => i.metadata)
}

function el(testId: string): HTMLElement | null {
  return document.body.querySelector(`[data-test="${testId}"]`)
}

describe('Generate: Tags (#121)', () => {
  it('starts the Tags from the Defaults and carries them onto a new Queue item', async () => {
    defaultTags = { artist: 'EchoRecall', genre: 'Speech' }
    const w = await mountPage()

    expect((w.find('[data-test="meta-artist"]').element as HTMLInputElement).value).toBe('EchoRecall')
    expect((w.find('[data-test="meta-genre"]').element as HTMLInputElement).value).toBe('Speech')

    await addText(w, 'Lesson one')
    expect(queueTags(w)).toEqual([{ artist: 'EchoRecall', genre: 'Speech' }])
  })

  it('carries the filled-in Tags onto the next Queue item, but only the visible fields', async () => {
    localStorage.setItem(FIELDS_KEY, JSON.stringify([
      { id: 'artist', visible: true },
      { id: 'album', visible: true },
      { id: 'genre', visible: false },
      { id: 'recordedAt', visible: true },
      { id: 'comment', visible: true },
      { id: 'languages', visible: true },
      { id: 'customText', visible: true },
      { id: 'customUrl', visible: true },
    ]))
    defaultTags = { genre: 'Speech' }
    const w = await mountPage()
    expect(w.find('[data-test="meta-genre"]').exists()).toBe(false)

    await w.find('[data-test="meta-album"]').setValue('Hungarian lessons')
    await w.find('[data-test="meta-comment"]').setValue('B1 · lesson 3')
    await addText(w, 'Lesson three')

    expect(queueTags(w)).toEqual([{ album: 'Hungarian lessons', comment: 'B1 · lesson 3' }])
  })

  it('an edited Tag also updates the Queue items already waiting', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await w.find('[data-test="meta-album"]').setValue('Late album')
    await flushPromises()
    expect(queueTags(w)).toEqual([{ album: 'Late album' }, { album: 'Late album' }])
  })

  it('collects Languages as chips with Enter and removes one with its ✕', async () => {
    const w = await mountPage()
    const input = w.find('[data-test="meta-language-input"]')
    for (const code of ['hun', 'eng', 'deu']) {
      await input.setValue(code)
      await input.trigger('keydown', { key: 'Enter' })
    }
    await w.findAll('[data-test="meta-language-remove"]')[1]!.trigger('click')
    await flushPromises()

    expect(w.findAll('[data-test="meta-language-chip"]').map((c) => c.text())).toEqual(['hun', 'deu'])
    expect((input.element as HTMLInputElement).value).toBe('')
    await addText(w, 'Bilingual')
    expect(queueTags(w)).toEqual([{ languages: ['hun', 'deu'] }])
  })

  it('sets the Recording date from the calendar and clears it again', async () => {
    const w = await mountPage()
    await w.find('[data-test="meta-recordedAt-trigger"]').trigger('click')
    await flushPromises()
    w.findAllComponents({ name: 'UCalendar' })[0]!.vm.$emit('update:modelValue', new CalendarDate(2026, 12, 12))
    await flushPromises()

    expect(w.find('[data-test="meta-recordedAt-trigger"]').text()).toContain('2026-12-12')
    await addText(w, 'Dated')
    expect(queueTags(w)).toEqual([{ recordedAt: '2026-12-12' }])

    const clear = w.findAllComponents({ name: 'UButton' }).find((c) => c.attributes('data-test') === 'meta-recordedAt-clear')!
    await clear.trigger('click')
    await flushPromises()
    await addText(w, 'Undated')
    expect(queueTags(w)[1]).toEqual({})
  })

  it('"+ Custom text field" adds a row whose filled-in value lands on the next Queue item', async () => {
    const w = await mountPage()
    await w.find('[data-test="meta-text-add"]').trigger('click')
    await w.find('[data-test="meta-text-add"]').trigger('click')
    const rows = w.findAll('[data-test="meta-text-entry"]')
    expect(rows).toHaveLength(2)
    await rows[0]!.find('[data-test="meta-text-desc"]').setValue('Level')
    await rows[0]!.find('[data-test="meta-text-value"]').setValue('B1')
    // A half-filled row is not a Tag yet.
    await rows[1]!.find('[data-test="meta-text-desc"]').setValue('Teacher')

    await addText(w, 'Custom text')
    expect(queueTags(w)).toEqual([{ customText: [{ description: 'Level', value: 'B1' }] }])

    await w.findAll('[data-test="meta-text-remove"]')[0]!.trigger('click')
    await flushPromises()
    expect(w.findAll('[data-test="meta-text-entry"]')).toHaveLength(1)
    await addText(w, 'Without it')
    expect(queueTags(w)[1]).toEqual({})
  })

  it('"+ Custom URL" adds a row whose filled-in URL lands on the next Queue item', async () => {
    const w = await mountPage()
    await w.find('[data-test="meta-url-add"]').trigger('click')
    const row = w.find('[data-test="meta-url-entry"]')
    await row.find('[data-test="meta-url-desc"]').setValue('Source')
    await row.find('[data-test="meta-url-value"]').setValue('https://example.com/lesson-3')

    await addText(w, 'Custom URL')
    expect(queueTags(w)).toEqual([{ customUrl: [{ description: 'Source', url: 'https://example.com/lesson-3' }] }])
  })

  it('shows custom fields from the Defaults as filled-in rows', async () => {
    defaultTags = { customText: [{ description: 'Level', value: 'B1' }] }
    const w = await mountPage()
    const row = w.find('[data-test="meta-text-entry"]')
    expect((row.find('[data-test="meta-text-desc"]').element as HTMLInputElement).value).toBe('Level')
    expect((row.find('[data-test="meta-text-value"]').element as HTMLInputElement).value).toBe('B1')
  })
  it('keeps a half-filled custom row when the Defaults arrive late', async () => {
    let release!: () => void
    defaultsGate = new Promise((r) => { release = r })
    defaultTags = { customText: [{ description: 'Level', value: 'B1' }] }
    const w = await mountPage()
    await w.find('[data-test="meta-text-add"]').trigger('click')
    await w.find('[data-test="meta-text-desc"]').setValue('Teacher')

    release()
    for (let i = 0; i < 6; i++) await flushPromises()

    const descs = w.findAll('[data-test="meta-text-desc"]').map((e) => (e.element as HTMLInputElement).value)
    expect(descs).toEqual(['Level', 'Teacher'])
  })

  // Ported from the old Generate page at the cutover (#152).
  it('keeps a Tag typed before the Defaults arrive; the empty fields still get the Defaults', async () => {
    let release!: () => void
    defaultsGate = new Promise((r) => { release = r })
    defaultTags = { artist: 'EchoRecall', album: 'Daily Briefing' }
    const w = await mountPage()
    await w.find('[data-test="meta-artist"]').setValue('User Artist')

    release()
    for (let i = 0; i < 6; i++) await flushPromises()

    expect((w.find('[data-test="meta-artist"]').element as HTMLInputElement).value).toBe('User Artist')
    expect((w.find('[data-test="meta-album"]').element as HTMLInputElement).value).toBe('Daily Briefing')
  })
})

describe('Generate: Visible fields dialog (#121)', () => {
  async function openDialog(w: VueWrapper) {
    await w.find('[data-test="metadata-configure-fields"]').trigger('click')
    await flushPromises()
    expect(el('metadata-fields-dialog')).not.toBeNull()
  }
  async function click(testId: string) {
    el(testId)!.click()
    await flushPromises()
  }
  const switchOn = (id: string) => el(`mfield-toggle-${id}`)!.getAttribute('aria-checked')

  it('applies a hidden field only on confirm, and the choice survives a reload', async () => {
    const w = await mountPage()
    await openDialog(w)
    await click('mfield-toggle-comment')
    expect(switchOn('comment')).toBe('false')
    await click('metadata-fields-cancel')
    expect(w.find('[data-test="meta-comment"]').exists()).toBe(true)

    await openDialog(w)
    expect(switchOn('comment')).toBe('true')
    await click('mfield-toggle-comment')
    await click('metadata-fields-apply')
    expect(el('metadata-fields-dialog')).toBeNull()
    expect(w.find('[data-test="meta-comment"]').exists()).toBe(false)
    expect(w.find('[data-test="meta-artist"]').exists()).toBe(true)

    w.unmount()
    const reloaded = await mountPage()
    expect(reloaded.find('[data-test="meta-comment"]').exists()).toBe(false)
    expect(reloaded.find('[data-test="meta-artist"]').exists()).toBe(true)
  })

  it('refuses to hide the last visible field', async () => {
    const w = await mountPage()
    await openDialog(w)
    for (const id of ['artist', 'album', 'genre', 'recordedAt', 'comment', 'languages', 'customText']) {
      await click(`mfield-toggle-${id}`)
    }
    await click('mfield-toggle-customUrl')
    expect(switchOn('customUrl')).toBe('true')
    expect(el('mfield-toggle-customUrl')!.hasAttribute('disabled')).toBe(true)

    await click('metadata-fields-apply')
    expect(w.find('[data-test="meta-url-add"]').exists()).toBe(true)
    expect(w.find('[data-test="meta-artist"]').exists()).toBe(false)
  })

  it('reorders fields with Alt+↑ / Alt+↓ on the handle, keeping focus on it', async () => {
    const w = await mountPage()
    const order = () => w.findAll('[data-test^="meta-"]').map((e) => e.attributes('data-test'))
      .filter((id) => ['meta-artist', 'meta-album', 'meta-genre'].includes(id!))
    expect(order()).toEqual(['meta-artist', 'meta-album', 'meta-genre'])

    await openDialog(w)
    el('mfield-grip-artist')!.focus()
    el('mfield-grip-artist')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }))
    await flushPromises()
    el('mfield-grip-artist')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }))
    await flushPromises()
    el('mfield-grip-genre')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }))
    await flushPromises()
    expect(document.activeElement?.getAttribute('data-test')).toBe('mfield-grip-genre')
    // Not applied yet: the section keeps its order.
    expect(order()).toEqual(['meta-artist', 'meta-album', 'meta-genre'])

    await click('metadata-fields-apply')
    expect(order()).toEqual(['meta-genre', 'meta-album', 'meta-artist'])
  })

  it('"Restore defaults" shows every field again in the original order', async () => {
    localStorage.setItem(FIELDS_KEY, JSON.stringify([
      { id: 'comment', visible: false },
      { id: 'artist', visible: true },
    ]))
    const w = await mountPage()
    expect(w.find('[data-test="meta-comment"]').exists()).toBe(false)

    await openDialog(w)
    await click('metadata-fields-reset')
    await click('metadata-fields-apply')
    const rendered = w.findAll('[data-test="meta-artist"], [data-test="meta-comment"]').map((e) => e.attributes('data-test'))
    expect(rendered).toEqual(['meta-artist', 'meta-comment'])
  })

  it('discards the working copy on ✕ and on Escape', async () => {
    const w = await mountPage()
    for (const close of [
      () => click('metadata-fields-close'),
      async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await flushPromises()
      },
    ]) {
      await openDialog(w)
      await click('mfield-toggle-artist')
      await close()
      expect(el('metadata-fields-dialog')).toBeNull()
      expect(w.find('[data-test="meta-artist"]').exists()).toBe(true)
    }
    expect(localStorage.getItem(FIELDS_KEY)).toBeNull()
  })

  it('keeps the custom fields below the others, in the order the dialog sets', async () => {
    const w = await mountPage()
    const addButtons = () => w.findAll('[data-test="meta-text-add"], [data-test="meta-url-add"]').map((e) => e.attributes('data-test'))
    expect(addButtons()).toEqual(['meta-text-add', 'meta-url-add'])

    await openDialog(w)
    el('mfield-grip-customUrl')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }))
    await flushPromises()
    await click('metadata-fields-apply')

    expect(addButtons()).toEqual(['meta-url-add', 'meta-text-add'])
    await w.find('[data-test="meta-text-add"]').trigger('click')
    await w.find('[data-test="meta-url-add"]').trigger('click')
    const rows = w.findAll('[data-test="meta-text-entry"], [data-test="meta-url-entry"]').map((e) => e.attributes('data-test'))
    expect(rows).toEqual(['meta-url-entry', 'meta-text-entry'])
    // Still below the grid fields.
    const order = w.findAll('[data-test="meta-language-input"], [data-test="meta-url-entry"]').map((e) => e.attributes('data-test'))
    expect(order).toEqual(['meta-language-input', 'meta-url-entry'])
  })
})
