import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError, defineEventHandler, getQuery } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import V2LibraryPage from '~/pages/v2/library.vue'

// #132: the v2 Library tracer bullet — the Library as a table with a read-only Tags
// inspector, tested at the page seam (#113): mount /v2/library and fake only the HTTP API.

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
  audioProperties?: { duration?: number }
}

function makeRecording(n: number): RecordingFixture {
  const id = `r${String(n).padStart(2, '0')}`
  return {
    id,
    text: `Source text ${n}`,
    voiceId: 'nova',
    model: null,
    format: 'mp3',
    speed: null,
    createdAt: `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`,
    filename: `lesson-${n}.mp3`,
    audioUrl: `/api/generations/${id}/audio`,
    metadata: { title: `Lesson ${n}`, album: 'Hungarian lessons' },
    audioProperties: { duration: 40 + n },
  }
}

// The fake Library: `recordings` is the whole Library in its default (newest first) order;
// the endpoint sorts by Title on request and pages like the real API.
let recordings: RecordingFixture[] = []
let listQueries: Record<string, unknown>[] = []
// When set, the next list reads fail (the Library cannot be read).
let failReads = false
registerEndpoint(
  '/api/generations',
  defineEventHandler((event) => {
    const q = getQuery(event)
    listQueries.push(q)
    if (failReads) throw createError({ statusCode: 500, statusMessage: 'read failed' })
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    let list = [...recordings]
    if (q.sort === 'title') {
      list.sort((a, b) => String(a.metadata.title).localeCompare(String(b.metadata.title)))
      if (q.order === 'desc') list.reverse()
    }
    list = list.slice((page - 1) * pageSize, page * pageSize)
    return { generations: list, total: recordings.length, page, pageSize }
  }),
)

let wrapper: VueWrapper | undefined
beforeEach(() => {
  recordings = [makeRecording(3), makeRecording(1), makeRecording(2)]
  listQueries = []
  failReads = false
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

// app.vue wraps every page in <UApp> (tooltip provider); mount the page the same way.
const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(V2LibraryPage) }),
})

async function settle() {
  for (let i = 0; i < 5; i++) await flushPromises()
}
async function mountPage(options: { settled?: boolean } = {}) {
  wrapper = await mountSuspended(Host)
  if (options.settled !== false) await settle()
  return wrapper
}

const rowTexts = (w: VueWrapper) => w.findAll('[data-test="library-row"]').map((r) => r.text())

describe('v2 Library loading (#132)', () => {
  it('shows no Recording count until the first read settles', async () => {
    const w = await mountPage({ settled: false })
    expect(w.find('[data-test="library-count"]').exists()).toBe(false)
    await settle()
    expect(w.find('[data-test="library-count"]').text()).toBe('3')
  })

  it('says when the Library cannot be read, and reads it again on Retry', async () => {
    failReads = true
    const w = await mountPage()
    expect(w.find('[data-test="library-error"]').text()).toContain('Nem sikerült betölteni a könyvtárat')
    expect(w.find('[data-test="library-empty"]').exists()).toBe(false)

    failReads = false
    await w.find('[data-test="library-retry"]').trigger('click')
    await settle()
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(3)
  })
})

describe('v2 Library table (#132)', () => {
  it('lists the Recordings with title, filename, Album and Duration, and the total in the header', async () => {
    const w = await mountPage()
    const list = w.findAll('[data-test="library-row"]')
    expect(list).toHaveLength(3)
    expect(list[0]!.text()).toContain('Lesson 3')
    expect(list[0]!.text()).toContain('lesson-3.mp3')
    expect(w.find('[data-test="v2-library-table"]').text()).toContain('Hungarian lessons')
    expect(w.find('[data-test="v2-library-table"]').text()).toContain('0:43')
    expect(w.find('[data-test="library-count"]').text()).toBe('3')
    expect(w.find('[data-test="library-empty"]').exists()).toBe(false)
  })

  it('shows the empty state when the Library is empty', async () => {
    recordings = []
    const w = await mountPage()
    expect(w.find('[data-test="library-empty"]').exists()).toBe(true)
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(0)
    expect(w.find('[data-test="library-count"]').text()).toBe('0')
    expect(w.find('[data-test="page-status"]').exists()).toBe(false)
  })

  it('sorts by Title and reloads, toggling the order on the next click', async () => {
    const w = await mountPage()
    await w.find('[data-test="sort-title"]').trigger('click')
    await settle()
    expect(listQueries.at(-1)).toMatchObject({ sort: 'title', order: 'asc', page: '1' })
    expect(rowTexts(w).map((t) => t.split('lesson')[0]!.trim())).toEqual(['Lesson 1', 'Lesson 2', 'Lesson 3'])

    await w.find('[data-test="sort-title"]').trigger('click')
    await settle()
    expect(listQueries.at(-1)).toMatchObject({ sort: 'title', order: 'desc' })
    expect(rowTexts(w)[0]).toContain('Lesson 3')
  })

  it('pages through the Library with ‹ ›', async () => {
    recordings = Array.from({ length: 25 }, (_, i) => makeRecording(i + 1))
    const w = await mountPage()
    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 2')
    expect(w.find('[data-test="page-prev"]').attributes('disabled')).toBeDefined()
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(20)

    await w.find('[data-test="page-next"]').trigger('click')
    await settle()
    expect(listQueries.at(-1)).toMatchObject({ page: '2' })
    expect(w.find('[data-test="page-status"]').text()).toBe('2 / 2')
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(5)
    expect(w.find('[data-test="page-next"]').attributes('disabled')).toBeDefined()
  })
})

describe('v2 Library Tags inspector (#132)', () => {
  it('starts empty, and shows the clicked Recording with its Tags, filename and source text', async () => {
    recordings = [
      {
        ...makeRecording(1),
        filename: 'harmadik-lecke.mp3',
        text: 'A múlt idő használata.',
        metadata: {
          title: 'Harmadik lecke', artist: 'EchoRecall', genre: 'Speech',
          album: 'Magyar nyelvleckék', recordedAt: '2026-12-12', comment: 'B1 szint',
        },
      },
      makeRecording(2),
    ]
    const w = await mountPage()
    expect(w.find('[data-test="tags-empty"]').text()).toBe('Válassz egy felvételt a címkéi megtekintéséhez.')
    expect(w.find('[data-test="inspector-fields"]').exists()).toBe(false)

    await w.findAll('[data-test="library-row"]')[0]!.trigger('click')
    await settle()
    expect(w.find('[data-test="tags-empty"]').exists()).toBe(false)
    expect(w.findAll('[data-test="library-row"]')[0]!.attributes('aria-pressed')).toBe('true')
    const inspector = w.find('[data-test="tag-inspector"]')
    expect(inspector.find('[data-test="inspector-title"]').text()).toBe('Harmadik lecke')
    expect(inspector.find('[data-test="inspector-filename"]').text()).toContain('harmadik-lecke')
    expect(inspector.find('[data-test="filename-ext"]').text()).toBe('.mp3')
    const field = (name: string) => (inspector.find(`[data-test="field-${name}"]`).element as HTMLInputElement).value
    expect(field('title')).toBe('Harmadik lecke')
    expect(field('artist')).toBe('EchoRecall')
    expect(field('genre')).toBe('Speech')
    expect(field('album')).toBe('Magyar nyelvleckék')
    expect(field('date')).toBe('2026-12-12')
    expect(field('comment')).toBe('B1 szint')
    expect(inspector.find('[data-test="source-text"]').text()).toBe('A múlt idő használata.')
  })

  it('moves to the previous/next Recording across a page boundary, disabled at the ends', async () => {
    recordings = Array.from({ length: 21 }, (_, i) => makeRecording(i + 1))
    const w = await mountPage()
    const title = () => w.find('[data-test="inspector-title"]').text()
    const disabled = (name: string) => w.find(`[data-test="${name}"]`).attributes('disabled') !== undefined

    await w.findAll('[data-test="library-row"]')[0]!.trigger('click')
    await settle()
    expect(title()).toBe('Lesson 1')
    expect(disabled('tags-prev')).toBe(true)
    expect(disabled('tags-next')).toBe(false)

    await w.find('[data-test="tags-next"]').trigger('click')
    await settle()
    expect(title()).toBe('Lesson 2')

    // Jump to the last row of page 1, then step over the boundary onto page 2.
    await w.findAll('[data-test="library-row"]')[19]!.trigger('click')
    await settle()
    expect(title()).toBe('Lesson 20')
    // One read of page 2, and the inspector never drops to its empty state on the way.
    const readsBefore = listQueries.length
    let emptied = false
    const observer = new MutationObserver(() => {
      if (w.find('[data-test="tags-empty"]').exists()) emptied = true
    })
    observer.observe(w.element.parentElement ?? document.body, { childList: true, subtree: true })
    await w.find('[data-test="tags-next"]').trigger('click')
    await settle()
    observer.disconnect()
    expect(title()).toBe('Lesson 21')
    expect(listQueries.length - readsBefore).toBe(1)
    expect(emptied).toBe(false)
    expect(w.find('[data-test="page-status"]').text()).toBe('2 / 2')
    expect(disabled('tags-next')).toBe(true)

    // And back over the boundary onto page 1's last row.
    await w.find('[data-test="tags-prev"]').trigger('click')
    await settle()
    expect(title()).toBe('Lesson 20')
    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 2')
  })
})
