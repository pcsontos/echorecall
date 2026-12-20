import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, readBody, setResponseStatus } from 'h3'
import { defineComponent, h } from 'vue'
import { CalendarDate } from '@internationalized/date'
import { UApp } from '#components'
import LibraryPage from '~/pages/library.vue'

// #138: "Könyvtár takarítása" from the Library header's ⋯ menu: delete every Recording
// that matches a voice and/or creation date range. Tested at the page seam (#113): mount
// /library and fake only the HTTP API (the list, the catalog and bulk-clean).

interface RecordingFixture {
  id: string
  text: string
  voiceId: string
  model: null
  format: string
  speed: null
  createdAt: string
  filename: string
  audioUrl: string
  metadata: Record<string, unknown>
}

function makeRecording(n: number, voiceId: string): RecordingFixture {
  const id = `r${String(n).padStart(2, '0')}`
  return {
    id,
    text: `Source text ${n}`,
    voiceId,
    model: null,
    format: 'mp3',
    speed: null,
    // Midday UTC, so the local calendar day is the same in every timezone the tests run in.
    createdAt: `2026-11-${String(n).padStart(2, '0')}T12:00:00.000Z`,
    filename: `lesson-${n}.mp3`,
    audioUrl: `/api/generations/${id}/audio`,
    metadata: { title: `Lesson ${n}` },
  }
}

type Filter = { voiceId?: string; from?: string; to?: string }
const matches = (r: RecordingFixture, f: Filter) =>
  (!f.voiceId || r.voiceId === f.voiceId) && (!f.from || r.createdAt >= f.from) && (!f.to || r.createdAt <= f.to)

// The fake Library, newest first, paged like the real API, filtered by voice and creation
// date like the real one. Bulk-clean removes the matches (rejecting an empty filter) and
// reports their ids.
let recordings: RecordingFixture[] = []
let cleans: Filter[] = []
let failClean = false
// When set, a bulk-clean waits for this promise (the test decides when it finishes).
let cleanGate: Promise<void> | null = null
registerEndpoint(
  '/api/generations',
  defineEventHandler((event) => {
    const q = getQuery(event) as Record<string, string | undefined>
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    const list = recordings.filter((r) => matches(r, q))
    return { generations: list.slice((page - 1) * pageSize, page * pageSize), total: list.length, page, pageSize }
  }),
)
registerEndpoint('/api/tts/catalog', () => ({
  voices: [
    { id: 'nova', label: 'Nova', source: 'builtin' },
    { id: 'robot', label: 'Robot', source: 'gateway' },
  ],
  models: [],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/library/bulk-clean', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    const filter = (await readBody<Filter>(event)) ?? {}
    cleans.push(filter)
    if (cleanGate) await cleanGate
    if (failClean || (!filter.voiceId && !filter.from && !filter.to)) {
      setResponseStatus(event, failClean ? 500 : 400)
      return { error: { code: failClean ? 'UNKNOWN' : 'EMPTY_INPUT', message: 'no' } }
    }
    const gone = recordings.filter((r) => matches(r, filter))
    recordings = recordings.filter((r) => !matches(r, filter))
    return { deleted: gone.length, ids: gone.map((r) => r.id) }
  }),
})

let wrapper: VueWrapper | undefined
beforeEach(() => {
  // r05 nova · r04 robot · r03 nova · r02 robot · r01 robot
  recordings = [
    makeRecording(5, 'nova'),
    makeRecording(4, 'robot'),
    makeRecording(3, 'nova'),
    makeRecording(2, 'robot'),
    makeRecording(1, 'robot'),
  ]
  cleans = []
  failClean = false
  cleanGate = null
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(LibraryPage) }),
})

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}
async function mountPage() {
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  return wrapper
}

/** Open the header's ⋯ menu and pick "Könyvtár takarítása". */
async function openCleanup(w: VueWrapper) {
  await w.find('[data-test="library-menu"]').trigger('keydown', { key: 'Enter' })
  await settle()
  const menu = w.findAllComponents({ name: 'DropdownMenuContent' }).find((m) => m.html() !== '')
  if (!menu) throw new Error('no open menu')
  const item = menu.findAll('[role="menuitem"]').find((i) => i.text() === 'Könyvtár takarítása')
  if (!item) throw new Error('no cleanup item')
  ;(item.element as HTMLElement).click()
  await settle()
}
/** Pick a voice in the dialog's Hang menu (by emitting on the real select). */
async function pickVoice(w: VueWrapper, id: string) {
  const select = w
    .findAllComponents({ name: 'USelectMenu' })
    .find((c) => c.find('[data-test="bulk-voice"]').exists() || c.attributes('data-test') === 'bulk-voice')
  if (!select) throw new Error('no voice select')
  select.vm.$emit('update:modelValue', id)
  await settle()
}
/** Pick a creation date range in the dialog's calendar. */
async function pickRange(w: VueWrapper, from: CalendarDate, to: CalendarDate) {
  // The dialog teleports to <body>.
  document.body.querySelector<HTMLElement>('[data-test="bulk-range"]')!.click()
  await settle()
  const calendar = w.findAllComponents({ name: 'UCalendar' }).at(-1)!
  calendar.vm.$emit('update:modelValue', { start: from, end: to })
  await settle()
}
async function click(testId: string) {
  document.body.querySelector<HTMLElement>(`[data-test="${testId}"]`)!.click()
  await settle()
}
const rowTitles = (w: VueWrapper) => w.findAll('[data-test="library-row"]').map((r) => r.find('span').text())
const dialog = () => document.body.querySelector('[data-test="bulk-clean-dialog"]')
const count = () => document.body.querySelector('[data-test="bulk-count"]')?.textContent?.trim()
const impact = () => document.body.querySelector('[data-test="bulk-impact"]')?.textContent?.replace(/\s+/g, ' ').trim()
const confirmButton = () => document.body.querySelector<HTMLButtonElement>('[data-test="bulk-confirm"]')

describe('Library cleanup (#138)', () => {
  it('opens from the header ⋯ menu; with no filter the delete button is disabled', async () => {
    const w = await mountPage()
    expect(dialog()).toBeNull()

    await openCleanup(w)

    expect(dialog()?.textContent).toContain('Könyvtár takarítása')
    expect(confirmButton()?.disabled).toBe(true)
  })

  it('picking a voice shows how many Recordings match, and the delete button carries that number', async () => {
    const w = await mountPage()
    await openCleanup(w)

    await pickVoice(w, 'robot')

    expect(count()).toBe('3')
    expect(impact()).toBe('3 felvétel felel meg a szűrőknek. A törlés nem vonható vissza.')
    expect(confirmButton()?.textContent?.trim()).toBe('3 felvétel törlése')
    expect(confirmButton()?.disabled).toBe(false)
  })

  it('counts the matches of a date range, alone or with a voice', async () => {
    const w = await mountPage()
    await openCleanup(w)

    await pickRange(w, new CalendarDate(2026, 11, 2), new CalendarDate(2026, 11, 4))
    expect(document.body.querySelector('[data-test="bulk-range"]')?.textContent?.trim()).toBe('2026-11-02 – 2026-11-04')
    expect(count()).toBe('3')

    await pickVoice(w, 'robot')
    expect(count()).toBe('2')
    expect(confirmButton()?.textContent?.trim()).toBe('2 felvétel törlése')
  })

  it('with 0 matches the delete button is disabled', async () => {
    const w = await mountPage()
    await openCleanup(w)

    await pickRange(w, new CalendarDate(2026, 11, 20), new CalendarDate(2026, 11, 21))

    expect(count()).toBe('0')
    expect(confirmButton()?.disabled).toBe(true)
  })

  it('Cancel deletes nothing', async () => {
    const w = await mountPage()
    await openCleanup(w)
    await pickVoice(w, 'robot')

    await click('bulk-cancel')

    expect(dialog()).toBeNull()
    expect(cleans).toEqual([])
    expect(w.find('[data-test="library-count"]').text()).toBe('5')
  })

  it('deletes the matches on confirm; the table, count, pager, selection and inspector follow', async () => {
    // r25 … r01, newest first; r06 … r01 are Robot's: page 1 holds r25 … r06, page 2 r05 … r01.
    recordings = Array.from({ length: 25 }, (_, i) => makeRecording(25 - i, 25 - i <= 6 ? 'robot' : 'nova'))
    const w = await mountPage()
    await w.find('[data-test="row-select-r10"]').trigger('click')
    await w.find('[data-test="page-next"]').trigger('click')
    await settle()
    await w.find('[data-test="row-select-r02"]').trigger('click')
    await w.findAll('[data-test="library-row"]')[2]!.trigger('click')
    await settle()
    expect(w.find('[data-test="inspector-title"]').text()).toBe('Lesson 3')
    expect(w.find('[data-test="selection-bar"]').text()).toContain('2 kijelölve')

    await openCleanup(w)
    await pickVoice(w, 'robot')
    expect(count()).toBe('6')
    await click('bulk-confirm')

    expect(cleans).toEqual([{ voiceId: 'robot' }])
    expect(dialog()).toBeNull()
    expect(w.find('[data-test="library-count"]').text()).toBe('19')
    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 1')
    expect(rowTitles(w)).toHaveLength(19)
    expect(rowTitles(w)).not.toContain('Lesson 6')
    expect(w.find('[data-test="tags-empty"]').exists()).toBe(true)
    // The deleted r02 leaves the selection; r10 stays selected.
    expect(w.find('[data-test="selection-bar"]').text()).toContain('1 kijelölve')
    expect(w.find('[data-test="row-select-r10"]').attributes('aria-checked')).toBe('true')
  })

  it('says so above the table when the cleanup fails, and deletes nothing', async () => {
    failClean = true
    const w = await mountPage()
    await openCleanup(w)
    await pickVoice(w, 'robot')
    await click('bulk-confirm')

    expect(w.find('[data-test="delete-error"]').text()).toContain('Nem sikerült a könyvtár takarítása.')
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
    expect(rowTitles(w)).toHaveLength(5)
  })

  it('offers the catalog voices, and opens with no filter again after a cancel', async () => {
    const w = await mountPage()
    await openCleanup(w)
    const select = w.findAllComponents({ name: 'USelectMenu' }).find((c) => c.find('[data-test="bulk-voice"]').exists())
    expect((select!.props('items') as { label: string }[]).map((i) => i.label)).toEqual(['Bármely hang', 'Nova', 'Robot'])
    await pickVoice(w, 'robot')
    await click('bulk-cancel')

    await openCleanup(w)
    expect(document.body.querySelector('[data-test="bulk-impact"]')?.textContent).toContain(
      'Válassz hangot és/vagy dátumtartományt.',
    )
    expect(confirmButton()?.disabled).toBe(true)
  })

  it('a half-picked date range (first day only) neither counts nor deletes', async () => {
    const w = await mountPage()
    await openCleanup(w)
    document.body.querySelector<HTMLElement>('[data-test="bulk-range"]')!.click()
    await settle()
    const calendar = w.findAllComponents({ name: 'UCalendar' }).at(-1)!
    calendar.vm.$emit('update:modelValue', { start: new CalendarDate(2026, 11, 3), end: undefined })
    await settle()

    expect(count()).toBeUndefined()
    expect(impact()).toBe('Válassz hangot és/vagy dátumtartományt.')
    expect(confirmButton()?.disabled).toBe(true)

    calendar.vm.$emit('update:modelValue', { start: new CalendarDate(2026, 11, 3), end: new CalendarDate(2026, 11, 3) })
    await settle()
    expect(count()).toBe('1')
  })

  it('Escape and ✕ close the dialog without deleting anything', async () => {
    const w = await mountPage()
    await openCleanup(w)
    await pickVoice(w, 'robot')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(dialog()).toBeNull()

    await openCleanup(w)
    await pickVoice(w, 'robot')
    await click('bulk-close')
    expect(dialog()).toBeNull()

    expect(cleans).toEqual([])
    expect(w.find('[data-test="library-count"]').text()).toBe('5')
  })

  it('locks the filters while the cleanup runs', async () => {
    let finish!: () => void
    cleanGate = new Promise((resolve) => (finish = resolve))
    const w = await mountPage()
    await openCleanup(w)
    await pickVoice(w, 'robot')
    await click('bulk-confirm')

    const voice = w.findAllComponents({ name: 'USelectMenu' }).find((c) => c.find('[data-test="bulk-voice"]').exists())!
    expect(voice.props('disabled')).toBe(true)
    expect(document.body.querySelector<HTMLButtonElement>('[data-test="bulk-range"]')?.disabled).toBe(true)
    expect(count()).toBe('3')

    finish()
    await settle()
    expect(dialog()).toBeNull()
    expect(w.find('[data-test="library-count"]').text()).toBe('2')
  })
})
