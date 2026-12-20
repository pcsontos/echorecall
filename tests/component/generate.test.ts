import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import Sortable from 'sortablejs'
import { defineEventHandler } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption } from './select-menu'

// #120: the Generate tracer bullet — Composer + Queue panel, tested at the page
// seam (#113): mount /generate and fake only the HTTP API.

const catalog = {
  voices: [
    { id: 'coral', label: 'Coral', source: 'builtin' },
    { id: 'nova', label: 'Nova', source: 'builtin' },
  ],
  models: [
    { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' },
    { id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' },
    // A Gateway model with no reported rate: its price is "unavailable".
    { id: 'kokoro', label: 'kokoro', source: 'gateway', provider: 'gateway' },
  ],
  voicesByModel: {},
  rates: {},
}
registerEndpoint('/api/tts/catalog', () => catalog)
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'flac' },
}))

let postedGenerations = 0
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(() => {
    postedGenerations++
    return {}
  }),
})

let wrapper: VueWrapper | undefined
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  localStorage.clear()
})

// app.vue wraps every page in <UApp> (tooltip provider); mount the page the same way.
const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(GeneratePage) }),
})

async function mountPage(options: { attachTo?: HTMLElement } = {}) {
  wrapper = await mountSuspended(Host, options)
  for (let i = 0; i < 5; i++) await flushPromises()
  return wrapper
}

async function addText(w: VueWrapper, text: string) {
  await w.find('[data-test="add-text-input"]').setValue(text)
  await w.find('[data-test="add-text-submit"]').trigger('click')
  await flushPromises()
}

describe('Generate: Composer → Queue (#120)', () => {
  it('adds a Queue item with the current Voice, Model and Format and clears the text area', async () => {
    const w = await mountPage()
    expect(w.find('[data-test="queue-empty"]').exists()).toBe(true)

    await addText(w, 'Hello from the composer')

    const rows = w.findAll('[data-test="queue-row"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.text()).toContain('Hello from the composer')
    expect(rows[0]!.text()).toContain('Nova')
    expect(rows[0]!.text()).toContain('flac')
    expect(w.find('[data-test="queue-empty"]').exists()).toBe(false)
    expect((w.find('[data-test="add-text-input"]').element as HTMLTextAreaElement).value).toBe('')
  })

  it('adds with ⌘↵ in the text area', async () => {
    const w = await mountPage()
    const box = w.find('[data-test="add-text-input"]')
    await box.setValue('Added by keyboard')
    await box.trigger('keydown', { key: 'Enter', metaKey: true })
    await flushPromises()

    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(1)
    expect((box.element as HTMLTextAreaElement).value).toBe('')
  })

  it('rejects empty text with a visible reason and adds nothing', async () => {
    const w = await mountPage()
    await addText(w, '   ')

    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
    const error = w.find('[data-test="add-text-error"]')
    expect(error.text()).toBe('Előbb adj meg szöveget.')
    // The text area is marked invalid and points at the visible reason.
    const box = w.find('[data-test="add-text-input"]')
    expect(box.attributes('aria-invalid')).toBe('true')
    const describedBy = box.attributes('aria-describedby')!.split(' ')
    const errorId = describedBy.find((id) => w.find(`[id="${id}"]`).exists() && w.find(`[id="${id}"]`).text().includes('Előbb adj meg szöveget.'))
    expect(errorId).toBeDefined()
  })

  it('rejects text over 4096 characters with a visible reason and keeps it in the box', async () => {
    const w = await mountPage()
    const long = 'a'.repeat(4097)
    await addText(w, long)

    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
    expect(w.find('[data-test="add-text-error"]').exists()).toBe(true)
    expect((w.find('[data-test="add-text-input"]').element as HTMLTextAreaElement).value).toBe(long)
  })

  it('updates the character count and cost estimate as the user types', async () => {
    const w = await mountPage()
    expect(w.find('[data-test="script-charcount"]').text()).toBe('0 / 4096')

    // tts-1 (configured default) is priced at $15 per 1M characters: 1000 chars → $0.015.
    await w.find('[data-test="add-text-input"]').setValue('x'.repeat(1000))

    expect(w.find('[data-test="script-charcount"]').text()).toBe('1000 / 4096')
    expect(w.find('[data-test="composer-cost"]').text()).toBe('≈ $0.015')
  })

  it('▶ opens openai.fm in a new tab and makes no API call', async () => {
    const w = await mountPage()
    postedGenerations = 0
    const preview = w.find('[data-test="voice-preview"]')

    expect(preview.attributes('href')).toBe('https://www.openai.fm/')
    expect(preview.attributes('target')).toBe('_blank')
    await preview.trigger('click')
    await flushPromises()
    expect(postedGenerations).toBe(0)
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
  })

  it('shows each Queue item with its number, cost and a queued Status dot', async () => {
    const w = await mountPage()
    await addText(w, 'x'.repeat(1000))
    await addText(w, 'y'.repeat(2000))

    const rows = w.findAll('[data-test="queue-row"]')
    expect(rows.map((r) => r.find('[data-test="queue-row-handle"]').text())).toEqual(['01', '02'])
    expect(rows.map((r) => r.find('[data-test="queue-row-cost"]').text())).toEqual(['$0.015', '$0.03'])
    const dot = rows[0]!.find('[data-test="queue-row-status"]')
    expect(dot.attributes('aria-label')).toBe('Sorban áll')
    expect(w.find('[data-test="queue-count-badge"]').text()).toBe('2')
  })

  it('✕ removes only that Queue item', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')

    await w.findAll('[data-test="remove-item"]')[1]!.trigger('click')
    await flushPromises()

    const texts = w.findAll('[data-test="queue-row"]').map((r) => r.text())
    expect(texts).toHaveLength(2)
    expect(texts[0]).toContain('first')
    expect(texts[1]).toContain('third')
  })

  it('Alt+↑ / Alt+↓ on the handle moves the item and renumbers it', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')
    const order = () => w.findAll('[data-test="queue-row"]').map((r) => r.text().match(/(first|second|third)/)![0])

    await w.findAll('[data-test="queue-row-handle"]')[2]!.trigger('keydown', { key: 'ArrowUp', altKey: true })
    await flushPromises()
    expect(order()).toEqual(['first', 'third', 'second'])
    expect(w.findAll('[data-test="queue-row"]')[1]!.find('[data-test="queue-row-handle"]').text()).toBe('02')

    await w.findAll('[data-test="queue-row-handle"]')[0]!.trigger('keydown', { key: 'ArrowDown', altKey: true })
    await flushPromises()
    expect(order()).toEqual(['third', 'first', 'second'])

    // Already at the top: Alt+↑ is a no-op.
    await w.findAll('[data-test="queue-row-handle"]')[0]!.trigger('keydown', { key: 'ArrowUp', altKey: true })
    await flushPromises()
    expect(order()).toEqual(['third', 'first', 'second'])
  })

  it('dragging an item by its number moves it and renumbers the Queue (#153)', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')
    const order = () => w.findAll('[data-test="queue-row"]').map((r) => r.text().match(/(first|second|third)/)![0])

    // The list is driven by SortableJS; fire its onUpdate as a real drop of the third
    // item onto the top would (happy-dom has no pointer drag).
    const list = w.find('[data-test="queue-row"]').element.parentElement!
    const sortable = Sortable.get(list)
    expect(sortable).toBeTruthy()
    sortable!.options.onUpdate!({
      oldIndex: 2,
      newIndex: 0,
      item: w.findAll('[data-test="queue-row"]')[2]!.element,
      from: list,
    } as unknown as Sortable.SortableEvent)
    for (let i = 0; i < 3; i++) await flushPromises()

    expect(order()).toEqual(['third', 'first', 'second'])
    expect(w.findAll('[data-test="queue-row-handle"]').map((h) => h.text())).toEqual(['01', '02', '03'])

    // The page's Queue took the new order, not just the panel's list: adding an item
    // re-renders from the Queue and keeps it.
    await addText(w, 'fourth')
    expect(w.findAll('[data-test="queue-row"]').map((r) => r.text().match(/(first|second|third|fourth)/)![0]))
      .toEqual(['third', 'first', 'second', 'fourth'])
  })

  it('keeps focus on the moved item\'s handle after Alt+↑ / Alt+↓', async () => {
    const w = await mountPage({ attachTo: document.body })
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')
    const handles = () => w.findAll('[data-test="queue-row-handle"]')
    const focusedRowText = () => document.activeElement?.closest('[data-test="queue-row"]')?.textContent ?? ''

    ;(handles()[2]!.element as HTMLElement).focus()
    await handles()[2]!.trigger('keydown', { key: 'ArrowUp', altKey: true })
    await flushPromises()
    expect(focusedRowText()).toContain('third')

    await handles()[1]!.trigger('keydown', { key: 'ArrowUp', altKey: true })
    await flushPromises()
    expect(focusedRowText()).toContain('third')

    await handles()[0]!.trigger('keydown', { key: 'ArrowDown', altKey: true })
    await flushPromises()
    expect(focusedRowText()).toContain('third')
  })

  it('names each voice bar pill by its field and current value', async () => {
    const w = await mountPage()
    expect(w.find('[data-test="voice"]').attributes('aria-label')).toBe('Hang: Nova')
    expect(w.find('[data-test="model"]').attributes('aria-label')).toBe('Modell: tts-1')
    expect(w.find('[data-test="format"]').attributes('aria-label')).toBe('Formátum: FLAC')
  })

  it('applies a Voice picked in the voice bar to the next Queue item', async () => {
    const w = await mountPage()
    await pickOption(w, 'voice', 'coral')
    await addText(w, 'with coral')

    expect(w.find('[data-test="queue-row"]').text()).toContain('coral')
  })
})

describe('Generate: Status dot in English (#120)', () => {
  // $i18n.setLocale is untyped in this repo (vue-i18n augmentation does not bind); cast only it.
  const i18n = () => useNuxtApp().$i18n as unknown as { setLocale: (c: string) => Promise<void> }
  // Warm the lazily imported catalogs first: a cold switch flakes in the full suite.
  beforeAll(async () => {
    await i18n().setLocale('en')
    await i18n().setLocale('hu')
    await i18n().setLocale('en')
  })
  afterAll(() => i18n().setLocale('hu'))

  it('reads the queued state as "Queued"', async () => {
    const w = await mountPage()
    await addText(w, 'hello')
    expect(w.find('[data-test="queue-row-status"]').attributes('aria-label')).toBe('Queued')
  })
})

describe('Generate: the voice bar and waiting Queue items (pcsontos/issue-tracker#210)', () => {
  const settings = (w: VueWrapper) =>
    (w.findComponent({ name: 'QueuePanel' }).props('items') as { voiceId: string; model: string; format: string }[])
      .map((i) => `${i.voiceId} ${i.model} ${i.format}`)

  it('a changed Voice, Model or Format reaches only the items added afterwards', async () => {
    const w = await mountPage()
    for (const text of ['first', 'second', 'third']) await addText(w, text)
    await pickOption(w, 'voice', 'coral')
    await pickOption(w, 'model', 'kokoro')
    await pickOption(w, 'format', 'wav')
    await addText(w, 'fourth')

    const old = 'nova tts-1 flac'
    expect(settings(w)).toEqual([old, old, old, 'coral kokoro wav'])
  })

  it('"Apply voice bar" changes only the selected items, and their cost follows', async () => {
    const w = await mountPage()
    for (const text of ['first', 'second', 'third']) await addText(w, text)
    await pickOption(w, 'voice', 'coral')
    await pickOption(w, 'model', 'kokoro')
    await pickOption(w, 'format', 'wav')
    await w.findAll('[data-test="queue-row-checkbox"]')[1]!.trigger('click')
    await flushPromises()

    const apply = w.find('[data-test="queue-apply-voice-bar"]')
    expect(apply.text()).toBe('Hangsáv alkalmazása')
    await apply.trigger('click')
    await flushPromises()

    const old = 'nova tts-1 flac'
    expect(settings(w)).toEqual([old, 'coral kokoro wav', old])
    const costs = w.findAll('[data-test="queue-row-cost"]').map((c) => c.text())
    expect(costs[1]).toBe('Nem elérhető')
    expect(costs[0]).toMatch(/^\$/)
    // The selection stays, so the items can be generated or corrected again.
    expect(w.find('[data-test="queue-selection-bar"]').text()).toContain('1 kijelölve / 3')
  })
})

describe('Generate: Queue selection and Clear queue (#122)', () => {
  const rowTexts = (w: VueWrapper) =>
    w.findAll('[data-test="queue-row"]').map((r) => r.text().match(/(first|second|third)/)![0])

  it('shows the selection bar only while at least one Queue item is selected', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    expect(w.find('[data-test="queue-selection-bar"]').exists()).toBe(false)
    // Each checkbox is named by its Queue item's position, so screen readers can tell them apart.
    expect(w.findAll('[data-test="queue-row-checkbox"]').map((c) => c.attributes('aria-label')))
      .toEqual(['1. elem kijelölése a(z) 2 közül', '2. elem kijelölése a(z) 2 közül'])

    await w.findAll('[data-test="queue-row-checkbox"]')[1]!.trigger('click')
    await flushPromises()
    const bar = w.find('[data-test="queue-selection-bar"]')
    expect(bar.exists()).toBe(true)
    expect(bar.text()).toContain('1 kijelölve / 2')
    expect(w.find('[data-test="queue-delete-selected"]').text()).toBe('Törlés')

    await w.findAll('[data-test="queue-row-checkbox"]')[1]!.trigger('click')
    await flushPromises()
    expect(w.find('[data-test="queue-selection-bar"]').exists()).toBe(false)
  })

  it('"Select all" toggles every Queue item and is indeterminate for a partial selection', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')
    const checked = () => w.findAll('[data-test="queue-row-checkbox"]').map((c) => c.attributes('aria-checked'))

    await w.findAll('[data-test="queue-row-checkbox"]')[0]!.trigger('click')
    await flushPromises()
    const selectAll = () => w.find('[data-test="queue-select-all"]')
    expect(selectAll().attributes('aria-checked')).toBe('mixed')

    await selectAll().trigger('click')
    await flushPromises()
    expect(checked()).toEqual(['true', 'true', 'true'])
    expect(selectAll().attributes('aria-checked')).toBe('true')
    expect(w.find('[data-test="queue-selection-bar"]').text()).toContain('3 kijelölve / 3')

    await selectAll().trigger('click')
    await flushPromises()
    expect(checked()).toEqual(['false', 'false', 'false'])
    expect(w.find('[data-test="queue-selection-bar"]').exists()).toBe(false)
  })

  it('"Delete selected" removes exactly the selected Queue items', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')

    await w.findAll('[data-test="queue-row-checkbox"]')[0]!.trigger('click')
    await w.findAll('[data-test="queue-row-checkbox"]')[2]!.trigger('click')
    await flushPromises()
    await w.find('[data-test="queue-delete-selected"]').trigger('click')
    await flushPromises()

    expect(rowTexts(w)).toEqual(['second'])
    expect(w.find('[data-test="queue-selection-bar"]').exists()).toBe(false)
    expect(w.find('[data-test="queue-row-checkbox"]').attributes('aria-checked')).toBe('false')
  })

  it('"Clear queue" in the "⋯" menu empties the Queue', async () => {
    const w = await mountPage({ attachTo: document.body })
    await addText(w, 'first')
    await addText(w, 'second')
    await w.findAll('[data-test="queue-row-checkbox"]')[0]!.trigger('click')
    await flushPromises()

    const more = w.find('[data-test="queue-more"]')
    expect(more.attributes('aria-label')).toBe('További műveletek')
    await more.trigger('keydown', { key: 'Enter' })
    for (let i = 0; i < 3; i++) await flushPromises()
    // The menu teleports to <body>: reach it through this wrapper's own component tree, so a
    // menu left over from an earlier test can never be the one found.
    const menu = w.findComponent({ name: 'DropdownMenuContent' })
    const clearItem = menu.find('[data-test="queue-clear"]').element.closest<HTMLElement>('[role="menuitem"]')!
    expect(clearItem.textContent).toContain('Sor törlése')
    expect(clearItem.textContent).toContain('2 elem')
    clearItem.click()
    for (let i = 0; i < 3; i++) await flushPromises()

    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
    expect(w.find('[data-test="queue-empty"]').exists()).toBe(true)
    expect(w.find('[data-test="queue-selection-bar"]').exists()).toBe(false)
  })

  const costLabel = (w: VueWrapper) => w.find('[data-test="queue-cost-label"]').text()
  const totalCost = (w: VueWrapper) => w.find('[data-test="queue-total-cost"]').text()
  const unavailableNote = (w: VueWrapper) => w.find('[data-test="queue-unavailable-note"]')

  it('the estimated cost sums the selected Queue items, otherwise the whole Queue', async () => {
    const w = await mountPage()
    // tts-1 (configured default) is priced at $15 per 1M characters.
    await addText(w, 'x'.repeat(1000))
    await addText(w, 'y'.repeat(2000))
    await addText(w, 'z'.repeat(500))

    expect(costLabel(w)).toBe('Becsült költség')
    expect(totalCost(w)).toBe('$0.0525')

    await w.findAll('[data-test="queue-row-checkbox"]')[1]!.trigger('click')
    await flushPromises()
    expect(costLabel(w)).toBe('Becsült költség · 1 kijelölt')
    expect(totalCost(w)).toBe('$0.03')

    await w.findAll('[data-test="queue-row-checkbox"]')[2]!.trigger('click')
    await flushPromises()
    expect(costLabel(w)).toBe('Becsült költség · 2 kijelölt')
    expect(totalCost(w)).toBe('$0.0375')
    // Per-item costs do not follow the selection.
    expect(w.findAll('[data-test="queue-row-cost"]').map((c) => c.text())).toEqual(['$0.015', '$0.03', '$0.0075'])

    await w.findAll('[data-test="queue-row-checkbox"]')[1]!.trigger('click')
    await w.findAll('[data-test="queue-row-checkbox"]')[2]!.trigger('click')
    await flushPromises()
    expect(costLabel(w)).toBe('Becsült költség')
    expect(totalCost(w)).toBe('$0.0525')
  })

  it('counts only the selected Queue items\' "unavailable" prices', async () => {
    const w = await mountPage()
    // kokoro is a Gateway model with no reported rate: its price is unavailable.
    await pickOption(w, 'model', 'kokoro')
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')

    expect(unavailableNote(w).text()).toBe('+3 nem elérhető')
    expect(totalCost(w)).toBe('$0.00')

    await w.findAll('[data-test="queue-row-checkbox"]')[0]!.trigger('click')
    await flushPromises()
    expect(unavailableNote(w).text()).toBe('+1 nem elérhető')
  })
})
