import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, readBody, setResponseStatus } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import LibraryPage from '~/pages/library.vue'

// #136: the "Tömeges címkézés" dialog of the Library (several Tags across the selected
// Recordings, with a preview), tested at the page seam (#113): mount /library and fake
// only the HTTP API.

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
    metadata: { title: `Lesson ${n}`, artist: 'EchoRecall', album: 'Hungarian lessons', genre: 'Speech' },
  }
}

// The fake Library, newest first, paged like the real API. GET reads one Recording; PATCH
// merges the Tags sent like the real API (null clears one), unless its id is in `failPatches`
// or, as after an outside edit, in `changedOutside`.
let recordings: RecordingFixture[] = []
let patches: { id: string; body: { metadata?: Record<string, unknown> } }[] = []
let failPatches = new Set<string>()
let changedOutside = new Set<string>()
// When set, the PATCH of `heldId` waits for this promise (the test decides when it finishes).
let heldId: string | null = null
// When set, list reads wait for this promise.
let readGate: Promise<void> | null = null
let patchGate: Promise<void> | null = null
registerEndpoint(
  '/api/generations',
  defineEventHandler(async (event) => {
    const q = getQuery(event)
    if (readGate) await readGate
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    return { generations: recordings.slice((page - 1) * pageSize, page * pageSize), total: recordings.length, page, pageSize }
  }),
)
for (let n = 1; n <= 25; n++) {
  const id = `r${String(n).padStart(2, '0')}`
  registerEndpoint(
    `/api/generations/${id}`,
    defineEventHandler(async (event) => {
      if (event.method === 'GET') return recordings.find((r) => r.id === id)
      const body = (await readBody<{ metadata?: Record<string, unknown> }>(event)) ?? {}
      patches.push({ id, body })
      if (patchGate && id === heldId) await patchGate
      if (failPatches.has(id)) {
        setResponseStatus(event, 502)
        return { error: { code: 'TAGGING_FAILED', message: 'tagging failed' } }
      }
      if (changedOutside.has(id)) {
        setResponseStatus(event, 409)
        return { error: { code: 'FILE_CHANGED', message: 'changed outside' } }
      }
      const merged = (r: RecordingFixture) =>
        Object.fromEntries(Object.entries({ ...r.metadata, ...body.metadata }).filter(([, v]) => v !== null))
      recordings = recordings.map((r) => (r.id === id ? { ...r, metadata: merged(r) } : r))
      return recordings.find((r) => r.id === id)
    }),
  )
}

let wrapper: VueWrapper | undefined
beforeEach(() => {
  recordings = [makeRecording(3), makeRecording(2), makeRecording(1)]
  patches = []
  failPatches = new Set()
  changedOutside = new Set()
  heldId = null
  readGate = null
  patchGate = null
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
async function mountPage() {
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  return wrapper
}
async function check(w: VueWrapper, id: string) {
  await w.find(`[data-test="row-select-${id}"]`).trigger('click')
  await settle()
}
async function openDialog(w: VueWrapper) {
  await w.find('[data-test="open-bulk-tag-edit"]').trigger('click')
  await settle()
}
// The dialog teleports to document.body: read it there, drive its controls through the
// component tree.
const dialog = () => document.body.querySelector('[data-test="bulk-tag-edit-dialog"]')
const preview = () => document.body.querySelector('[data-test="bulk-preview"]')?.textContent ?? ''
function button(w: VueWrapper, test: string, index = 0) {
  return w.findAllComponents({ name: 'UButton' }).filter((b) => b.attributes('data-test') === test)[index]!
}
async function click(w: VueWrapper, test: string, index = 0) {
  await button(w, test, index).trigger('click')
  await settle()
}
async function setField(w: VueWrapper, index: number, field: string) {
  const menus = w.findAllComponents({ name: 'USelectMenu' }).filter((c) => c.find('[data-test="bulk-field"]').exists())
  menus[index]!.vm.$emit('update:modelValue', field)
  await settle()
}
async function setValue(w: VueWrapper, index: number, value: string) {
  const inputs = w.findAllComponents({ name: 'UInput' }).filter((c) => c.find('[data-test="bulk-value"]').exists())
  await inputs[index]!.find('input').setValue(value)
  await settle()
}
const rowCount = () => document.body.querySelectorAll('[data-test="bulk-tag-edit-dialog"] [data-test="bulk-value"]').length
const tableRow = (w: VueWrapper, id: string) =>
  w.find(`[data-test="row-select-${id}"]`).element.closest('tr')?.textContent ?? ''

describe('Library bulk tag edit (#136)', () => {
  it('opens from the selection bar with the count, one field row and a preview of the first selected Recording', async () => {
    const w = await mountPage()
    await check(w, 'r02')
    await check(w, 'r03')
    await check(w, 'r01')
    await openDialog(w)

    expect(dialog()?.textContent).toContain('Tömeges címkézés')
    expect(dialog()?.textContent).toContain('3 kijelölt felvételre')
    expect(button(w, 'bulk-apply').text()).toBe('Alkalmazás 3 felvételre')
    expect(rowCount()).toBe(1)

    await setField(w, 0, 'album')
    await setValue(w, 0, 'Magyar B1')
    // The first one selected, whatever the table order.
    expect(preview()).toContain('lesson-2')
    expect(preview()).not.toContain('lesson-2.mp3')
    expect(preview()).toMatch(/Hungarian lessons\s*→\s*Magyar B1/)
    expect(preview()).toContain('+ még 2 felvétel')
    // Nothing is written before Apply.
    expect(patches).toEqual([])
  })

  it('writes every field row to each selected Recording in one update, and leaves the other Tags alone', async () => {
    const w = await mountPage()
    await check(w, 'r03')
    await check(w, 'r02')
    await openDialog(w)
    await setField(w, 0, 'album')
    await setValue(w, 0, 'Magyar B1')
    await click(w, 'bulk-add-field')
    expect(rowCount()).toBe(2)
    await setField(w, 1, 'genre')
    await setValue(w, 1, 'Lesson')
    expect(preview()).toMatch(/Speech\s*→\s*Lesson/)

    await click(w, 'bulk-apply')

    expect(patches.map((p) => p.id).sort()).toEqual(['r02', 'r03'])
    for (const p of patches) {
      const n = Number(p.id.slice(1))
      expect(p.body.metadata).toEqual({ album: 'Magyar B1', genre: 'Lesson' })
      expect(recordings.find((r) => r.id === p.id)!.metadata).toEqual({ title: `Lesson ${n}`, artist: 'EchoRecall', album: 'Magyar B1', genre: 'Lesson' })
    }
    expect(document.body.querySelector('[data-test="bulk-result"]')?.textContent).toContain('2 frissítve, 0 sikertelen')
    // The table shows the saved values; the Recording not selected is unchanged.
    expect(tableRow(w, 'r03')).toContain('Magyar B1')
    expect(tableRow(w, 'r01')).toContain('Hungarian lessons')
  })

  it('a removed row is not written, and an empty value clears its field', async () => {
    const w = await mountPage()
    await check(w, 'r03')
    await openDialog(w)
    await setField(w, 0, 'genre')
    await setValue(w, 0, 'Lesson')
    await click(w, 'bulk-add-field')
    await setField(w, 1, 'album')
    // ✕ on the first row (genre) removes it.
    await click(w, 'bulk-remove-field', 0)
    expect(rowCount()).toBe(1)
    expect(preview()).toMatch(/Hungarian lessons\s*→\s*törlődik/)

    await click(w, 'bulk-apply')

    expect(patches).toHaveLength(1)
    expect(patches[0]!.body.metadata).toEqual({ album: null })
  })

  it('offers each field once across the rows', async () => {
    const w = await mountPage()
    await check(w, 'r03')
    await openDialog(w)
    await setField(w, 0, 'album')
    await click(w, 'bulk-add-field')
    const menus = w.findAllComponents({ name: 'USelectMenu' }).filter((c) => c.find('[data-test="bulk-field"]').exists())
    const second = (menus[1]!.props('items') as { id: string }[]).map((i) => i.id)
    expect(second).not.toContain('album')
    expect(second).toContain('genre')
    expect(menus[1]!.props('modelValue')).not.toBe('album')
  })

  it('a new row starts with a field often shared (Album, then Genre, then Artist), never Title first', async () => {
    const w = await mountPage()
    await check(w, 'r03')
    await openDialog(w)
    await click(w, 'bulk-add-field')
    await click(w, 'bulk-add-field')
    const menus = w.findAllComponents({ name: 'USelectMenu' }).filter((c) => c.find('[data-test="bulk-field"]').exists())
    expect(menus.map((m) => m.props('modelValue'))).toEqual(['album', 'genre', 'artist'])
  })

  it('reports a partial failure, and the table shows what was saved', async () => {
    failPatches = new Set(['r02'])
    const w = await mountPage()
    await check(w, 'r03')
    await check(w, 'r02')
    await check(w, 'r01')
    await openDialog(w)
    await setField(w, 0, 'album')
    await setValue(w, 0, 'Magyar B1')
    await click(w, 'bulk-apply')

    expect(document.body.querySelector('[data-test="bulk-result"]')?.textContent).toContain('2 frissítve, 1 sikertelen')
    expect(tableRow(w, 'r03')).toContain('Magyar B1')
    expect(tableRow(w, 'r02')).toContain('Hungarian lessons')
    expect(tableRow(w, 'r01')).toContain('Magyar B1')
    // The table stays (a failed update is the dialog's to report).
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
  })

  it('says how many failed because their file changed outside EchoRecall, and keeps the selection', async () => {
    failPatches = new Set(['r02'])
    changedOutside = new Set(['r01'])
    const w = await mountPage()
    for (const id of ['r03', 'r02', 'r01']) await check(w, id)
    await openDialog(w)
    await setValue(w, 0, 'Magyar B1')
    // Already there before the result, or a screen reader may miss the text.
    const region = dialog()?.querySelector('[role="status"]')
    expect(region).toBeTruthy()
    await click(w, 'bulk-apply')
    const result = document.body.querySelector('[data-test="bulk-result"]')
    expect(region!.contains(result)).toBe(true)
    expect(result?.textContent).toContain('1 frissítve, 2 sikertelen')
    expect(result?.textContent).toContain('1 felvétel fájlja az EchoRecallon kívül változott')
    expect(tableRow(w, 'r03')).toContain('Magyar B1')
    expect(tableRow(w, 'r01')).toContain('Hungarian lessons')
    expect(w.find('[data-test="reread-tags"]').attributes('disabled')).toBeUndefined()
  })

  it('previews a first selected Recording that is on another page, read by its id', async () => {
    recordings = Array.from({ length: 25 }, (_, i) => makeRecording(25 - i))
    const w = await mountPage()
    await w.find('[data-test="page-next"]').trigger('click')
    await settle()
    await check(w, 'r02')
    await w.find('[data-test="page-prev"]').trigger('click')
    await settle()
    await check(w, 'r25')
    await openDialog(w)
    await setField(w, 0, 'album')
    await setValue(w, 0, 'Magyar B1')

    expect(preview()).toContain('lesson-2')
    expect(preview()).toContain('+ még 1 felvétel')
  })

  it('Cancel closes the dialog without writing', async () => {
    const w = await mountPage()
    await check(w, 'r03')
    await openDialog(w)
    await setValue(w, 0, 'x')
    await click(w, 'bulk-cancel')
    expect(dialog()).toBeNull()
    expect(patches).toEqual([])
  })

  it('keeps the table when the last update fails, while the page is read again', async () => {
    failPatches = new Set(['r03'])
    let release!: () => void
    const w = await mountPage()
    await check(w, 'r02')
    await check(w, 'r03')
    await openDialog(w)
    await setValue(w, 0, 'Magyar B1')
    // r02 is written, r03 (the last) fails, and the reload after them has not answered yet.
    readGate = new Promise((r) => (release = r))
    await click(w, 'bulk-apply')
    expect(patches.map((p) => p.id)).toEqual(['r02', 'r03'])
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
    expect(w.find('[data-test="library-table"]').exists()).toBe(true)
    release()
    await settle()
    expect(document.body.querySelector('[data-test="bulk-result"]')?.textContent).toContain('1 frissítve, 1 sikertelen')
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
  })

  it('after Apply, the preview starts from the saved values', async () => {
    const w = await mountPage()
    await check(w, 'r03')
    await openDialog(w)
    await setValue(w, 0, 'Magyar B1')
    await click(w, 'bulk-apply')
    expect(preview()).toMatch(/Magyar B1\s*→\s*Magyar B1/)
  })

  it('warns when a selected Recording has unsaved Tags edits', async () => {
    const w = await mountPage()
    await w.findAll('[data-test="library-row"]')[0]!.trigger('click')
    await settle()
    await w.find('[data-test="field-album"]').setValue('Draft album')
    await settle()
    await check(w, 'r03')
    await check(w, 'r02')
    await openDialog(w)
    expect(document.body.querySelector('[data-test="bulk-unsaved"]')?.textContent).toContain('1 kijelölt felvételnek')
  })

  it('no warning when no selected Recording has unsaved edits', async () => {
    const w = await mountPage()
    await check(w, 'r03')
    await openDialog(w)
    expect(document.body.querySelector('[data-test="bulk-unsaved"]')).toBeNull()
  })
})
