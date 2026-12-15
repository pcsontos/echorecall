import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, setResponseStatus } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import V2LibraryPage from '~/pages/v2/library.vue'
import V2Layout from '~/layouts/v2.vue'

// #135: selecting Recordings in the v2 Library and deleting them, one or many, tested at the
// page seam (#113): mount /v2/library and fake only the HTTP API.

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
  }
}

// The fake Library, newest first, paged like the real API. DELETE removes a Recording,
// unless its id is in `failDeletes`.
let recordings: RecordingFixture[] = []
let deletes: string[] = []
let failDeletes = new Set<string>()
// When set, list reads fail (the Library cannot be read).
let failReads = false
// When set, a DELETE waits for this promise (the test decides when it finishes).
let deleteGate: Promise<void> | null = null
registerEndpoint(
  '/api/generations',
  defineEventHandler((event) => {
    const q = getQuery(event)
    if (failReads) {
      setResponseStatus(event, 500)
      return { error: { code: 'READ_FAILED', message: 'read failed' } }
    }
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    return { generations: recordings.slice((page - 1) * pageSize, page * pageSize), total: recordings.length, page, pageSize }
  }),
)
for (let n = 1; n <= 25; n++) {
  const id = `r${String(n).padStart(2, '0')}`
  registerEndpoint(`/api/generations/${id}`, {
    method: 'DELETE',
    handler: defineEventHandler(async (event) => {
      deletes.push(id)
      if (deleteGate) await deleteGate
      if (failDeletes.has(id)) {
        setResponseStatus(event, 500)
        return { error: { code: 'DELETE_FAILED', message: 'delete failed' } }
      }
      recordings = recordings.filter((r) => r.id !== id)
      setResponseStatus(event, 204)
      return null
    }),
  })
}

let wrapper: VueWrapper | undefined
beforeEach(() => {
  recordings = [makeRecording(3), makeRecording(2), makeRecording(1)]
  deletes = []
  failDeletes = new Set()
  failReads = false
  deleteGate = null
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(V2LibraryPage) }),
})

async function settle() {
  for (let i = 0; i < 5; i++) await flushPromises()
}
async function mountPage() {
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  return wrapper
}
async function check(w: VueWrapper, id: string) {
  await w.find(`[data-test="row-select-${id}"]`).trigger('click')
  await settle()
}
const selectionBar = (w: VueWrapper) => w.find('[data-test="selection-bar"]')

describe('v2 Library selection (#135)', () => {
  it('shows the selection bar with the count while Recordings are checked, and hides it when none are', async () => {
    const w = await mountPage()
    expect(selectionBar(w).exists()).toBe(false)

    await check(w, 'r03')
    expect(selectionBar(w).text()).toContain('1 kijelölve')
    await check(w, 'r01')
    expect(selectionBar(w).text()).toContain('2 kijelölve')
    expect(w.find('[data-test="row-select-r03"]').attributes('aria-checked')).toBe('true')

    await check(w, 'r03')
    await check(w, 'r01')
    expect(selectionBar(w).exists()).toBe(false)
  })

  it('select-all selects the current page only, and clears it again', async () => {
    recordings = Array.from({ length: 25 }, (_, i) => makeRecording(25 - i))
    const w = await mountPage()
    await w.find('[data-test="select-all"]').trigger('click')
    await settle()
    expect(selectionBar(w).text()).toContain('20 kijelölve')

    // The next page's Recordings are not selected; selecting one adds to the count.
    await w.find('[data-test="page-next"]').trigger('click')
    await settle()
    expect(w.find('[data-test="select-all"]').attributes('aria-checked')).toBe('false')
    await check(w, 'r05')
    expect(selectionBar(w).text()).toContain('21 kijelölve')

    await w.find('[data-test="page-prev"]').trigger('click')
    await settle()
    await w.find('[data-test="select-all"]').trigger('click')
    await settle()
    expect(selectionBar(w).text()).toContain('1 kijelölve')
  })
})

const dialog = () => document.body.querySelector('[data-test="confirm-dialog"]')
async function clickDialog(w: VueWrapper, test: 'confirm-ok' | 'confirm-cancel') {
  // The dialog teleports to document.body: reach its buttons through the component tree.
  await w.findAllComponents({ name: 'UButton' }).find((b) => b.attributes('data-test') === test)!.trigger('click')
  await settle()
}
const rowTitles = (w: VueWrapper) => w.findAll('[data-test="library-row"]').map((r) => r.find('span').text())

describe('v2 Library bulk delete (#135)', () => {
  it('asks first, and Cancel deletes nothing', async () => {
    const w = await mountPage()
    await check(w, 'r03')
    await check(w, 'r02')
    await w.find('[data-test="bulk-delete"]').trigger('click')
    await settle()
    expect(dialog()?.textContent).toContain('Törlöd a kijelölt 2 felvételt?')
    expect(dialog()?.textContent).toContain('2 felvétel törlése')

    await clickDialog(w, 'confirm-cancel')
    expect(dialog()).toBeNull()
    expect(deletes).toEqual([])
    expect(selectionBar(w).text()).toContain('2 kijelölve')
  })

  it('deletes the selected Recordings on Confirm and updates the count, table and pager', async () => {
    recordings = Array.from({ length: 22 }, (_, i) => makeRecording(22 - i))
    const w = await mountPage()
    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 2')
    await check(w, 'r22')
    await check(w, 'r21')
    await check(w, 'r20')
    await w.find('[data-test="bulk-delete"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')

    expect(deletes.sort()).toEqual(['r20', 'r21', 'r22'])
    expect(w.find('[data-test="library-count"]').text()).toBe('19')
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(19)
    expect(rowTitles(w)).not.toContain('Lesson 22')
    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 1')
    expect(selectionBar(w).exists()).toBe(false)
  })

  it('keeps the Recordings it could not delete selected, and says so', async () => {
    failDeletes = new Set(['r02'])
    const w = await mountPage()
    await check(w, 'r03')
    await check(w, 'r02')
    await w.find('[data-test="bulk-delete"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')

    expect(w.find('[data-test="library-count"]').text()).toBe('2')
    expect(selectionBar(w).text()).toContain('1 kijelölve')
    expect(w.find('[data-test="row-select-r02"]').attributes('aria-checked')).toBe('true')
    expect(w.find('[data-test="delete-error"]').text()).toContain('1 felvételt nem sikerült törölni; kijelölve maradt,')
    // The table stays: a failed delete is not "the Library cannot be read".
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(2)
  })

  it('reads the last page again when deleting empties it', async () => {
    recordings = Array.from({ length: 21 }, (_, i) => makeRecording(21 - i))
    const w = await mountPage()
    await w.find('[data-test="page-next"]').trigger('click')
    await settle()
    expect(w.find('[data-test="page-status"]').text()).toBe('2 / 2')
    await check(w, 'r01')
    await w.find('[data-test="bulk-delete"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')

    expect(w.find('[data-test="page-status"]').text()).toBe('1 / 1')
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(20)
  })
})

async function openRow(w: VueWrapper, index: number) {
  await w.findAll('[data-test="library-row"]')[index]!.trigger('click')
  await settle()
}

describe('v2 Library: deleting from the inspector (#135)', () => {
  it('asks first, and Cancel keeps the Recording in the inspector', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await w.find('[data-test="delete-item"]').trigger('click')
    await settle()
    expect(dialog()?.textContent).toContain('Törlöd ezt a felvételt?')
    expect(dialog()?.textContent).toContain('A „Lesson 3” és a hangfájlja véglegesen törlődik.')

    await clickDialog(w, 'confirm-cancel')
    expect(deletes).toEqual([])
    expect(w.find('[data-test="inspector-title"]').text()).toBe('Lesson 3')
  })

  it('deletes only the active Recording on Confirm and empties the inspector', async () => {
    const w = await mountPage()
    await check(w, 'r01')
    await openRow(w, 1)
    await w.find('[data-test="delete-item"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')

    expect(deletes).toEqual(['r02'])
    expect(w.find('[data-test="library-count"]').text()).toBe('2')
    expect(rowTitles(w)).toEqual(['Lesson 3', 'Lesson 1'])
    expect(w.find('[data-test="tags-empty"]').exists()).toBe(true)
    expect(w.find('[data-test="delete-item"]').exists()).toBe(false)
    // The selection is untouched by deleting another Recording.
    expect(selectionBar(w).text()).toContain('1 kijelölve')
  })

  it('says so when the delete fails, and keeps the Recording in the inspector', async () => {
    failDeletes = new Set(['r03'])
    const w = await mountPage()
    await openRow(w, 0)
    await w.find('[data-test="delete-item"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')

    expect(w.find('[data-test="delete-error"]').text()).toContain('Nem sikerült törölni a felvételt')
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
    expect(w.find('[data-test="inspector-title"]').text()).toBe('Lesson 3')
  })

  it('drops the unsaved Tags edits of a deleted Recording', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await w.find('[data-test="field-title"]').setValue('Lesson 3 (draft)')
    await openRow(w, 1)
    await w.find('[data-test="field-title"]').setValue('Lesson 2 (draft)')
    await settle()
    expect(w.find('[data-test="inspector-dirty"]').text()).toBe('2 nem mentett módosítás')

    await check(w, 'r03')
    await w.find('[data-test="bulk-delete"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')
    expect(w.find('[data-test="inspector-dirty"]').text()).toBe('1 nem mentett módosítás')
  })
})

describe('v2 Library: deleting, edge cases (#135)', () => {
  it('shows a failed read after a successful delete as the Library error, not as a failed delete', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await w.find('[data-test="delete-item"]').trigger('click')
    await settle()
    failReads = true
    await clickDialog(w, 'confirm-ok')

    expect(deletes).toEqual(['r03'])
    expect(w.find('[data-test="delete-error"]').exists()).toBe(false)
    expect(w.find('[data-test="library-error"]').text()).toContain('Nem sikerült betölteni a könyvtárat')
  })

  it('empties the inspector and drops the edits when the active Recording is deleted with the selection', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await w.find('[data-test="field-title"]').setValue('Lesson 3 (draft)')
    await settle()
    await check(w, 'r03')
    await w.find('[data-test="bulk-delete"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')

    expect(w.find('[data-test="tags-empty"]').exists()).toBe(true)
    expect(w.find('[data-test="inspector-dirty"]').exists()).toBe(false)
  })

  it('keeps a Recording selected while the deletes run selected afterwards', async () => {
    let open!: () => void
    deleteGate = new Promise((resolve) => (open = resolve))
    const w = await mountPage()
    await check(w, 'r03')
    await w.find('[data-test="bulk-delete"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')
    // The delete is still running: select another Recording meanwhile.
    await check(w, 'r01')
    open()
    await settle()

    expect(deletes).toEqual(['r03'])
    expect(selectionBar(w).text()).toContain('1 kijelölve')
    expect(w.find('[data-test="row-select-r01"]').attributes('aria-checked')).toBe('true')
  })

  it('names the Recording on each row checkbox', async () => {
    const w = await mountPage()
    expect(w.find('[data-test="row-select-r02"]').attributes('aria-label')).toBe('Lesson 2 kijelölése')
  })
})

describe('v2 Library: the sidebar count after deleting (#135)', () => {
  // The page inside the v2 shell, as the app renders it.
  const Shell = defineComponent({
    setup: () => () => h(UApp, null, { default: () => h(V2Layout, null, { default: () => h(V2LibraryPage) }) }),
  })
  const navCount = (w: VueWrapper) => w.find('[data-test="v2-nav-library-count"]').text()

  it('updates the sidebar Library count after a bulk delete and an inspector delete', async () => {
    wrapper = await mountSuspended(Shell, { attachTo: document.body })
    await settle()
    const w = wrapper
    expect(navCount(w)).toBe('3')

    await check(w, 'r03')
    await w.find('[data-test="bulk-delete"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')
    expect(navCount(w)).toBe('2')

    await openRow(w, 0)
    await w.find('[data-test="delete-item"]').trigger('click')
    await settle()
    await clickDialog(w, 'confirm-ok')
    expect(navCount(w)).toBe('1')
  })
})
