import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, setResponseStatus } from 'h3'
import { defineComponent, h, nextTick } from 'vue'
import { UApp } from '#components'
import LibraryPage from '~/pages/library.vue'

// #134: narrowing and shaping the Library table — search, filter chips and the Columns
// dialog — tested at the page seam (#113): mount /library and fake only the HTTP API.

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
  audioProperties?: { duration?: number; bitrate?: number }
}

function recording(n: number, extra: { format?: string; metadata?: Record<string, unknown> } = {}): RecordingFixture {
  const id = `r${String(n).padStart(2, '0')}`
  const format = extra.format ?? 'mp3'
  return {
    id,
    text: `Source text ${n}`,
    voiceId: 'nova',
    model: null,
    format,
    speed: null,
    createdAt: `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`,
    filename: `lesson-${n}.${format}`,
    audioUrl: `/api/generations/${id}/audio`,
    metadata: { title: `Lesson ${n}`, album: 'Hungarian lessons', ...extra.metadata },
    audioProperties: { duration: 40 + n, bitrate: 128 },
  }
}

// The fake Library filters and pages like the real API (newest first).
let recordings: RecordingFixture[] = []
let listQueries: Record<string, unknown>[] = []
// While set, a read searching for "slow" waits for this promise (an answer that comes late).
let slowRead: Promise<void> | null = null
registerEndpoint(
  '/api/generations',
  defineEventHandler(async (event) => {
    const q = getQuery(event)
    listQueries.push(q)
    if (q.q === 'slow' && slowRead) await slowRead
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    let list = [...recordings]
    if (q.q) {
      const needle = String(q.q).toLowerCase()
      list = list.filter((r) => `${r.metadata.title} ${r.text} ${r.filename}`.toLowerCase().includes(needle))
    }
    if (q.format) list = list.filter((r) => r.format === q.format)
    if (q.genre) list = list.filter((r) => r.metadata.genre === q.genre)
    if (q.language) list = list.filter((r) => ((r.metadata.languages as string[] | undefined) ?? []).includes(String(q.language)))
    if (q.recordedFrom) list = list.filter((r) => String(r.metadata.recordedAt ?? '') >= String(q.recordedFrom))
    if (q.recordedTo) list = list.filter((r) => r.metadata.recordedAt && String(r.metadata.recordedAt) <= String(q.recordedTo))
    const total = list.length
    list = list.slice((page - 1) * pageSize, page * pageSize)
    return { generations: list, total, page, pageSize }
  }),
)

// The genres and languages of the whole Library, whatever page or filter is shown.
let failValues = false
// While set, a read of the values waits for this promise, then answers what it found before.
let slowValues: Promise<void> | null = null
registerEndpoint(
  '/api/library/filter-values',
  defineEventHandler(async (event) => {
    if (failValues) {
      setResponseStatus(event, 500)
      return { error: { code: 'INTERNAL', message: 'boom' } }
    }
    const distinct = (values: unknown[]) => [...new Set(values.filter(Boolean))]
    const found = {
      genres: distinct(recordings.map((r) => r.metadata.genre)),
      languages: distinct(recordings.flatMap((r) => r.metadata.languages ?? [])),
    }
    if (slowValues) await slowValues
    return found
  }),
)
// The inspector's Re-read of r04: the Save is refused, the Re-read brings a new genre.
registerEndpoint('/api/generations/r04', {
  method: 'PATCH',
  handler: defineEventHandler((event) => {
    setResponseStatus(event, 409)
    return { error: { code: 'FILE_CHANGED', message: 'changed outside' } }
  }),
})
registerEndpoint('/api/generations/r04', { method: 'GET', handler: () => recordings.find((r) => r.id === 'r04') })
registerEndpoint('/api/generations/r04/reread', {
  method: 'POST',
  handler: defineEventHandler(() => {
    setGenre('r04', 'Outside')
    return { outcome: 'updated' }
  }),
})
function setGenre(id: string, genre: string) {
  recordings = recordings.map((r) => (r.id === id ? { ...r, metadata: { ...r.metadata, genre } } : r))
}

const COLUMNS_KEY = 'echorecall:viewprefs:libraryTableColumns'
// Where the column choice was kept while the new screens lived under /v2 (#134).
const V2_COLUMNS_KEY = 'echorecall:viewprefs:v2LibraryColumns'

let wrapper: VueWrapper | undefined
beforeEach(() => {
  localStorage.clear()
  recordings = [
    recording(4, { format: 'wav', metadata: { genre: 'Podcast', languages: ['en'], recordedAt: '2026-11-20', artist: 'Anna' } }),
    recording(3, { metadata: { genre: 'Lesson', languages: ['hu'], recordedAt: '2026-11-10' } }),
    recording(2, { metadata: { genre: 'Lesson', languages: ['en'], recordedAt: '2026-10-05' } }),
    recording(1, { metadata: { title: 'Banana song' } }),
  ]
  listQueries = []
  slowRead = null
  failValues = false
  slowValues = null
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(LibraryPage) }),
})

async function settle() {
  for (let i = 0; i < 5; i++) await flushPromises()
}
/** Wait with real time (the search waits for a pause in typing before it reads). */
async function waitFor(check: () => boolean, ms = 1500) {
  const until = Date.now() + ms
  while (!check() && Date.now() < until) {
    await flushPromises()
    await nextTick()
    await new Promise((r) => setTimeout(r, 10))
  }
}
async function mountPage() {
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  return wrapper
}

const rowTitles = (w: VueWrapper) =>
  w.findAll('[data-test="library-row"]').map((r) => r.text().split(/lesson-\d/)[0]!.trim())
const lastQuery = () => listQueries[listQueries.length - 1]!

describe('Library search (#134)', () => {
  it('narrows the table to the Recordings that match what is typed', async () => {
    const w = await mountPage()
    expect(rowTitles(w)).toHaveLength(4)

    await w.find('[data-test="library-search"]').setValue('banana')
    await waitFor(() => rowTitles(w).length === 1)

    expect(rowTitles(w)).toEqual(['Banana song'])
    expect(w.find('[data-test="library-count"]').text()).toBe('1')
    expect(lastQuery().q).toBe('banana')
  })

  it('searches for the text without the spaces around it', async () => {
    const w = await mountPage()
    await w.find('[data-test="library-search"]').setValue('  banana  ')
    await waitFor(() => rowTitles(w).length === 1)
    expect(lastQuery().q).toBe('banana')
  })

  it('shows the answer to the latest search, even when an earlier one answers later', async () => {
    let answerSlow!: () => void
    slowRead = new Promise((r) => (answerSlow = r))
    const w = await mountPage()
    await w.find('[data-test="library-search"]').setValue('slow')
    await waitFor(() => lastQuery().q === 'slow')

    await w.find('[data-test="library-search"]').setValue('banana')
    await waitFor(() => rowTitles(w).length === 1)
    expect(rowTitles(w)).toEqual(['Banana song'])

    answerSlow()
    await settle()
    expect(rowTitles(w)).toEqual(['Banana song'])
    expect(w.find('[data-test="library-count"]').text()).toBe('1')
  })

  it('reads from page 1 when the search changes', async () => {
    recordings = Array.from({ length: 25 }, (_, i) => recording(i + 1))
    const w = await mountPage()
    await w.find('[data-test="page-next"]').trigger('click')
    await settle()
    expect(w.find('[data-test="page-status"]').text()).toBe('2 / 2')

    await w.find('[data-test="library-search"]').setValue('Lesson 1')
    await waitFor(() => lastQuery().q === 'Lesson 1')
    await settle()
    expect(lastQuery().page).toBe('1')
    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 1')
  })

  it('focuses the search field on "/", but not while typing in another field', async () => {
    const w = await mountPage()
    const search = w.find<HTMLInputElement>('[data-test="library-search"]').element

    const slash = document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.activeElement).toBe(search)
    // The "/" is not typed into the field.
    expect(slash).toBe(false)
    search.blur()

    // Typing "/" into an inspector field types it, and the focus stays there.
    await w.find('[data-test="library-row"]').trigger('click')
    await settle()
    const title = w.find<HTMLInputElement>('[data-test="field-title"]').element
    title.focus()
    const typed = title.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.activeElement).toBe(title)
    expect(typed).toBe(true)
  })

  it('leaves "/" alone while a chip menu, the Date calendar or the Columns dialog is open', async () => {
    const w = await mountPage()
    const search = w.find<HTMLInputElement>('[data-test="library-search"]').element

    await w.find('[data-test="filter-recorded-date"]').trigger('click')
    await settle()
    const calendar = w.findAllComponents({ name: 'UCalendar' }).at(-1)!.element as HTMLElement
    calendar.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.activeElement).not.toBe(search)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()

    await w.find('[data-test="filter-genre"]').trigger('keydown', { key: 'Enter' })
    await settle()
    const menu = openMenu(w).element as HTMLElement
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.activeElement).not.toBe(search)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()

    await w.find('[data-test="open-columns-dialog"]').trigger('click')
    await settle()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    await nextTick()
    expect(document.activeElement).not.toBe(search)
  })
})

/** The open chip menu (closed menus stay in the tree, empty). */
function openMenu(w: VueWrapper) {
  const menu = w.findAllComponents({ name: 'DropdownMenuContent' }).find((m) => m.html() !== '')
  if (!menu) throw new Error('no open menu')
  return menu
}

/** Open a chip's menu and pick the item with this text. */
async function pick(w: VueWrapper, chip: string, label: string) {
  await w.find(`[data-test="${chip}"]`).trigger('keydown', { key: 'Enter' })
  await settle()
  // The menu teleports to <body>: reach it through this wrapper's own component tree.
  const items = openMenu(w).findAll('[role="menuitem"], [role="menuitemcheckbox"]')
  const item = items.find((i) => i.text() === label)
  if (!item) throw new Error(`no "${label}" in ${chip}: ${items.map((i) => i.text()).join(', ')}`)
  ;(item.element as HTMLElement).click()
  await settle()
}
const menuLabels = async (w: VueWrapper, chip: string) => {
  await w.find(`[data-test="${chip}"]`).trigger('keydown', { key: 'Enter' })
  await settle()
  const labels = openMenu(w).findAll('[role="menuitem"], [role="menuitemcheckbox"]').map((i) => i.text())
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await settle()
  return labels
}

describe('Library filter chips (#134)', () => {
  it('narrows the table by Format, shows the value on the chip, and ✕ clears it', async () => {
    const w = await mountPage()
    expect(w.find('[data-test="filter-format"]').text()).toBe('Formátum')

    await pick(w, 'filter-format', 'WAV')

    expect(rowTitles(w)).toEqual(['Lesson 4'])
    expect(lastQuery().format).toBe('wav')
    expect(w.find('[data-test="filter-format"]').text()).toBe('Formátum: WAV')

    await w.find('[data-test="filter-format-clear"]').trigger('click')
    await settle()
    expect(rowTitles(w)).toHaveLength(4)
    expect(lastQuery().format).toBeUndefined()
    expect(w.find('[data-test="filter-format"]').text()).toBe('Formátum')
    expect(w.find('[data-test="filter-format-clear"]').exists()).toBe(false)
  })

  it('goes back to page 1 when a filter changes', async () => {
    recordings = Array.from({ length: 25 }, (_, i) => recording(i + 1))
    const w = await mountPage()
    await w.find('[data-test="page-next"]').trigger('click')
    await settle()
    expect(w.find('[data-test="page-status"]').text()).toBe('2 / 2')

    await pick(w, 'filter-format', 'MP3')
    expect(lastQuery().page).toBe('1')
    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 2')

    await w.find('[data-test="page-next"]').trigger('click')
    await settle()
    await w.find('[data-test="filter-format-clear"]').trigger('click')
    await settle()
    expect(lastQuery().page).toBe('1')
  })

  it('narrows by Genre and by Language, offering the values found in the Library', async () => {
    const w = await mountPage()
    expect(await menuLabels(w, 'filter-genre')).toEqual(['Lesson', 'Podcast'])
    expect(await menuLabels(w, 'filter-language')).toEqual(['en', 'hu'])

    await pick(w, 'filter-genre', 'Lesson')
    expect(rowTitles(w)).toEqual(['Lesson 3', 'Lesson 2'])
    expect(w.find('[data-test="filter-genre"]').text()).toBe('Műfaj: Lesson')
    // The other values stay on offer while the table is narrowed.
    expect(await menuLabels(w, 'filter-genre')).toEqual(['Lesson', 'Podcast'])

    await pick(w, 'filter-language', 'en')
    expect(rowTitles(w)).toEqual(['Lesson 2'])
    expect(lastQuery()).toMatchObject({ genre: 'Lesson', language: 'en' })
    expect(w.find('[data-test="filter-language"]').text()).toBe('Nyelv: en')

    await w.find('[data-test="filter-genre-clear"]').trigger('click')
    await settle()
    expect(rowTitles(w)).toEqual(['Lesson 4', 'Lesson 2'])
  })

  // pcsontos/issue-tracker#205
  describe('Genre and Language values', () => {
    const reload = async (w: VueWrapper) => {
      await pick(w, 'filter-format', 'MP3')
      await w.find('[data-test="filter-format-clear"]').trigger('click')
      await settle()
    }

    it('come from the whole Library, not only the loaded page, in alphabetical order', async () => {
      recordings = Array.from({ length: 25 }, (_, i) => recording(i + 1))
      recordings[24]!.metadata = { title: 'Last', genre: 'Útinapló', languages: ['hu', 'de'] }
      recordings[23]!.metadata = { title: 'Last but one', genre: 'Vers' }
      const w = await mountPage()
      expect(w.find('[data-test="page-status"]').text()).toBe('1 / 2')
      expect(await menuLabels(w, 'filter-genre')).toEqual(['Útinapló', 'Vers'])
      expect(await menuLabels(w, 'filter-language')).toEqual(['de', 'hu'])

      await pick(w, 'filter-genre', 'Útinapló')
      expect(rowTitles(w)).toEqual(['Last'])
    })

    it('are read again with the table; a filter whose value is gone stays on its chip', async () => {
      const w = await mountPage()
      await pick(w, 'filter-genre', 'Podcast')
      setGenre('r04', 'Interview')
      await pick(w, 'filter-format', 'WAV')

      expect(await menuLabels(w, 'filter-genre')).toEqual(['Interview', 'Lesson'])
      expect(w.find('[data-test="filter-genre"]').text()).toBe('Műfaj: Podcast')
      expect(rowTitles(w)).toEqual([])
      await w.find('[data-test="filter-genre-clear"]').trigger('click')
      await settle()
      expect(rowTitles(w)).toEqual(['Lesson 4'])
    })

    it('are read again after the Re-read of the open Recording', async () => {
      const w = await mountPage()
      await w.find('[data-test="library-row"]').trigger('click')
      await settle()
      await w.find('[data-test="field-title"]').setValue('Mine')
      await settle()
      await w.find('[data-test="inspector-save"]').trigger('click')
      await settle()
      const reads = listQueries.length
      await w.find('[data-test="inspector-reread"]').trigger('click')
      await settle()

      expect(await menuLabels(w, 'filter-genre')).toEqual(['Lesson', 'Outside'])
      // The table itself is not read again.
      expect(listQueries.length).toBe(reads)
    })

    it('stay as last known when they cannot be read, without touching the table, and come with the next load', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        failValues = true
        const w = await mountPage()
        expect(rowTitles(w)).toHaveLength(4)
        expect(w.find('[data-test="library-error"]').exists()).toBe(false)
        expect(await menuLabels(w, 'filter-genre')).toEqual(['Nincs választható érték'])
        expect(log.mock.calls.some(([m]) => String(m).includes('filter values'))).toBe(true)

        failValues = false
        await reload(w)
        expect(await menuLabels(w, 'filter-genre')).toEqual(['Lesson', 'Podcast'])

        failValues = true
        setGenre('r04', 'Interview')
        await reload(w)
        expect(await menuLabels(w, 'filter-genre')).toEqual(['Lesson', 'Podcast'])
        expect(rowTitles(w)).toHaveLength(4)
      } finally {
        log.mockRestore()
      }
    })

    it('are the latest ones, even when an earlier read answers later', async () => {
      let answerSlow!: () => void
      slowValues = new Promise((r) => (answerSlow = r))
      const w = await mountPage()
      // The table does not wait for the values.
      expect(rowTitles(w)).toHaveLength(4)
      slowValues = null
      setGenre('r04', 'Interview')
      await reload(w)
      answerSlow()
      await settle()
      expect(await menuLabels(w, 'filter-genre')).toEqual(['Interview', 'Lesson'])
    })
  })

  it('narrows by recording Date range, and ✕ clears it', async () => {
    const { CalendarDate } = await import('@internationalized/date')
    const w = await mountPage()
    await w.find('[data-test="filter-recorded-date"]').trigger('click')
    await settle()
    const calendar = w.findAllComponents({ name: 'UCalendar' }).at(-1)!
    // Picking the first day alone does not filter yet: the range is not finished.
    const reads = listQueries.length
    calendar.vm.$emit('update:modelValue', { start: new CalendarDate(2026, 11, 1), end: undefined })
    await settle()
    expect(listQueries.length).toBe(reads)
    expect(w.find('[data-test="filter-recorded-date"]').text()).toBe('Dátum')

    calendar.vm.$emit('update:modelValue', { start: new CalendarDate(2026, 11, 1), end: new CalendarDate(2026, 11, 15) })
    await settle()

    expect(lastQuery()).toMatchObject({ recordedFrom: '2026-11-01', recordedTo: '2026-11-15', page: '1' })
    expect(rowTitles(w)).toEqual(['Lesson 3'])
    expect(w.find('[data-test="filter-recorded-date"]').text()).toMatch(/^Dátum: 2026\. ?11\. ?01\. – 2026\. ?11\. ?15\.$/)

    await w.find('[data-test="filter-recorded-date-clear"]').trigger('click')
    await settle()
    expect(lastQuery().recordedFrom).toBeUndefined()
    expect(rowTitles(w)).toHaveLength(4)
    expect(w.find('[data-test="filter-recorded-date"]').text()).toBe('Dátum')
  })

  it('says when nothing matches, and keeps the chips to clear the filter', async () => {
    const w = await mountPage()
    await w.find('[data-test="library-search"]').setValue('no such thing')
    await waitFor(() => rowTitles(w).length === 0)
    expect(w.find('[data-test="library-empty"]').text()).toContain('Nincs a szűrésnek megfelelő felvétel')
    expect(w.find('[data-test="filter-format"]').exists()).toBe(true)
  })
})

// The data columns' headers, without the selection checkbox's (#135).
const headers = (w: VueWrapper) =>
  w.findAll('[data-test="library-table"] th').filter((th) => !th.find('[data-test="select-all"]').exists()).map((th) => th.text())
// The dialog teleports to <body>; each test unmounts its page, so only its own dialog is there.
const el = (dataTest: string) => {
  const found = document.body.querySelector<HTMLElement>(`[data-test="${dataTest}"]`)
  if (!found) throw new Error(`no [data-test="${dataTest}"]`)
  return found
}
async function click(dataTest: string) {
  el(dataTest).click()
  await settle()
}
async function press(dataTest: string, key: 'ArrowUp' | 'ArrowDown') {
  el(dataTest).focus()
  el(dataTest).dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true }))
  await settle()
}
async function openColumns(w: VueWrapper) {
  await w.find('[data-test="open-columns-dialog"]').trigger('click')
  await settle()
}
const dialogRows = () =>
  [...document.body.querySelectorAll('[data-test="columns-dialog"] li')].map((li) => li.getAttribute('data-test')!.replace('column-row-', ''))

describe('Library Columns dialog (#134)', () => {
  it('starts with Title, Album and Duration; Title cannot be hidden', async () => {
    const w = await mountPage()
    expect(headers(w)).toEqual(['Cím', 'Album', 'Hossz'])

    await openColumns(w)
    expect(document.body.querySelector('[data-test="columns-dialog"]')).not.toBeNull()
    expect(dialogRows()).toEqual(['title', 'artist', 'album', 'year', 'track', 'genre', 'comment', 'date', 'composer', 'duration', 'bitrate'])
    expect(document.body.querySelector('[data-test="column-toggle-title"]')).toBeNull()
    expect(document.body.querySelector('[data-test="column-row-title"]')!.textContent).toContain('Mindig látható')
    expect(document.body.querySelector('[data-test="column-toggle-artist"]')!.getAttribute('aria-checked')).toBe('false')
    expect(document.body.querySelector('[data-test="column-toggle-album"]')!.getAttribute('aria-checked')).toBe('true')
  })

  it('shows and hides columns on Apply; Cancel keeps the table as it was', async () => {
    const w = await mountPage()
    await openColumns(w)
    await click('column-toggle-artist')
    await click('column-toggle-album')
    await click('columns-apply')
    await settle()

    expect(headers(w)).toEqual(['Cím', 'Előadó', 'Hossz'])
    expect(w.find('[data-test="library-table"]').text()).toContain('Anna')
    expect(w.find('[data-test="library-table"]').text()).not.toContain('Hungarian lessons')

    await openColumns(w)
    await click('column-toggle-bitrate')
    await click('columns-cancel')
    await settle()
    expect(headers(w)).toEqual(['Cím', 'Előadó', 'Hossz'])
  })

  it('reorders columns with Alt+↑ / Alt+↓ on the handle', async () => {
    const w = await mountPage()
    await openColumns(w)
    // Hossz is 10th of 11: eight steps up puts it right after Cím.
    for (let i = 0; i < 8; i++) await press('column-grip-duration', 'ArrowUp')
    expect(dialogRows().slice(0, 3)).toEqual(['title', 'duration', 'artist'])
    // Title moves too; it only cannot be hidden.
    await press('column-grip-title', 'ArrowDown')
    expect(dialogRows().slice(0, 3)).toEqual(['duration', 'title', 'artist'])
    await click('columns-apply')
    await settle()

    expect(headers(w)).toEqual(['Hossz', 'Cím', 'Album'])
  })

  it('keeps the choice after a reload, and Restore defaults brings back the starting set', async () => {
    const first = await mountPage()
    await openColumns(first)
    await click('column-toggle-genre')
    await click('columns-apply')
    await settle()
    expect(headers(first)).toEqual(['Cím', 'Album', 'Műfaj', 'Hossz'])
    first.unmount()

    const w = await mountPage()
    expect(headers(w)).toEqual(['Cím', 'Album', 'Műfaj', 'Hossz'])

    await openColumns(w)
    await click('columns-reset')
    await click('columns-apply')
    await settle()
    expect(headers(w)).toEqual(['Cím', 'Album', 'Hossz'])
    // The pre-cutover /library column key (libraryColumns) is not written.
    expect(localStorage.getItem('echorecall:viewprefs:libraryColumns')).toBeNull()
    expect(localStorage.getItem(COLUMNS_KEY)).not.toBeNull()
  })

  it('carries over a column choice saved before the rename, then drops the old key (#153)', async () => {
    localStorage.setItem(V2_COLUMNS_KEY, JSON.stringify([
      { id: 'title', visible: true },
      { id: 'genre', visible: true },
      { id: 'album', visible: false },
      { id: 'duration', visible: true },
    ]))
    const w = await mountPage()
    expect(headers(w)).toEqual(['Cím', 'Műfaj', 'Hossz'])
    expect(JSON.parse(localStorage.getItem(COLUMNS_KEY)!).slice(0, 2)).toEqual([
      { id: 'title', visible: true },
      { id: 'genre', visible: true },
    ])
    expect(localStorage.getItem(V2_COLUMNS_KEY)).toBeNull()
  })

  it('a choice under the new key wins over a leftover old one (#153)', async () => {
    localStorage.setItem(COLUMNS_KEY, JSON.stringify([{ id: 'title', visible: true }, { id: 'artist', visible: true }]))
    localStorage.setItem(V2_COLUMNS_KEY, JSON.stringify([{ id: 'title', visible: true }, { id: 'genre', visible: true }]))
    const w = await mountPage()
    expect(headers(w)).toEqual(['Cím', 'Előadó', 'Album', 'Hossz'])
  })
})
