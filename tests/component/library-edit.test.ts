import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, readBody, setResponseStatus } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import { clearNuxtState } from '#imports'
import LibraryPage from '~/pages/library.vue'
import { useStartupReread } from '~/composables/useStartupReread'

// #133: editing a Recording's Tags in the inspector, and the inspector's Visible fields
// dialog, tested at the page seam (#113): mount /library and fake only the HTTP API.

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
    metadata: { title: `Lesson ${n}`, artist: 'EchoRecall', album: 'Hungarian lessons' },
  }
}

// The fake Library, newest first. PATCH applies the body like the real API: a filename is
// slugged and keeps the extension; "???" cannot be slugged and is refused.
let recordings: RecordingFixture[] = []
// Tags written by another tool and not Re-read yet, per Recording: a tag edit is refused.
let outside: Record<string, Record<string, unknown>> = {}
let rereadOutcome: string | null = null
// Recordings that do not match the list's filter; they can still be read by id.
let offList = new Set<string>()
// The Tags sent are merged into the row; null clears one.
const mergeTags = (saved: Record<string, unknown>, sent: unknown) =>
  Object.fromEntries(Object.entries({ ...saved, ...(sent as Record<string, unknown>) }).filter(([, v]) => v !== null))
let patches: { id: string; body: Record<string, unknown> }[] = []
let failPatch = false
// When set, a PATCH waits for this promise (the test decides when the Save finishes).
let patchGate: Promise<void> | null = null
registerEndpoint(
  '/api/generations',
  defineEventHandler((event) => {
    const q = getQuery(event)
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    const listed = recordings.filter((r) => !offList.has(r.id))
    return { generations: listed.slice((page - 1) * pageSize, page * pageSize), total: listed.length, page, pageSize }
  }),
)
for (const n of [1, 2, 3]) {
  const id = `r${String(n).padStart(2, '0')}`
  registerEndpoint(
    `/api/generations/${id}`,
    defineEventHandler(async (event) => {
      if (event.method === 'GET') return recordings.find((r) => r.id === id)
      const body = (await readBody<Record<string, unknown>>(event)) ?? {}
      patches.push({ id, body })
      if (patchGate) await patchGate
      if (failPatch) {
        setResponseStatus(event, 502)
        return { error: { code: 'TAGGING_FAILED', message: 'tagging failed' } }
      }
      // Refused too when the edit was based on other values than the row holds.
      const saved = recordings.find((r) => r.id === id)!.metadata
      const outdated = Object.entries((body.base ?? {}) as Record<string, unknown>)
        .some(([k, v]) => JSON.stringify(saved[k] ?? null) !== JSON.stringify(v))
      if ((outside[id] && body.metadata) || outdated) {
        setResponseStatus(event, 409)
        return { error: { code: 'FILE_CHANGED', message: 'changed outside' } }
      }
      if (body.filename === '???') {
        setResponseStatus(event, 400)
        return { error: { code: 'INVALID_FILENAME', message: 'bad name' } }
      }
      recordings = recordings.map((r) => {
        if (r.id !== id) return r
        const filename = typeof body.filename === 'string' ? `${body.filename.trim().toLowerCase().replace(/\s+/g, '-')}.mp3` : r.filename
        return { ...r, filename, metadata: mergeTags(r.metadata, body.metadata) }
      })
      return recordings.find((r) => r.id === id)
    }),
  )
}

for (const id of ['r01', 'r02', 'r03']) {
  registerEndpoint(`/api/generations/${id}/reread`, {
    method: 'POST',
    handler: defineEventHandler(() => {
      if (rereadOutcome) return { outcome: rereadOutcome }
      const metadata = outside[id]
      outside = {}
      if (!metadata) return { outcome: 'unchanged' }
      recordings = recordings.map((r) => (r.id === id ? { ...r, metadata } : r))
      return { outcome: 'updated' }
    }),
  })
}

registerEndpoint('/api/library/reread', { method: 'POST', handler: () => ({ updated: 1, unchanged: 0, unreadable: 0 }) })

const FIELDS_KEY = 'echorecall:viewprefs:inspectorFields'

let wrapper: VueWrapper | undefined
beforeEach(() => {
  recordings = [makeRecording(3), makeRecording(2), makeRecording(1)]
  patches = []
  failPatch = false
  patchGate = null
  outside = {}
  rereadOutcome = null
  offList = new Set()
  localStorage.removeItem(FIELDS_KEY)
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  clearNuxtState(['reread-run', 'startup-reread-changed'])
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
async function openRow(w: VueWrapper, index: number) {
  await w.findAll('[data-test="library-row"]')[index]!.trigger('click')
  await settle()
}
const input = (w: VueWrapper, id: string) => w.find(`[data-test="field-${id}"]`)
const value = (w: VueWrapper, id: string) => (input(w, id).element as HTMLInputElement).value
const marked = (w: VueWrapper, id: string) => w.find(`[data-test="field-${id}-edited"]`).exists()
const dirtyText = (w: VueWrapper) => w.find('[data-test="inspector-dirty"]')

describe('Library: editing Tags (#133)', () => {
  it('marks an edited field, counts it as unsaved, and Save writes the Tags and clears the marker', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    expect(marked(w, 'title')).toBe(false)
    expect(dirtyText(w).exists()).toBe(false)
    expect(w.find('[data-test="inspector-save"]').attributes('disabled')).toBeDefined()

    await input(w, 'title').setValue('Lesson 3 (fixed)')
    await settle()
    expect(marked(w, 'title')).toBe(true)
    expect(marked(w, 'artist')).toBe(false)
    expect(dirtyText(w).text()).toBe('1 nem mentett módosítás')
    // The header follows the edited Title.
    expect(w.find('[data-test="inspector-title"]').text()).toBe('Lesson 3 (fixed)')

    await w.find('[data-test="inspector-save"]').trigger('click')
    await settle()
    expect(patches).toEqual([
      { id: 'r03', body: { metadata: { title: 'Lesson 3 (fixed)' }, base: { title: 'Lesson 3' } } },
    ])
    expect(marked(w, 'title')).toBe(false)
    expect(dirtyText(w).exists()).toBe(false)
    expect(value(w, 'title')).toBe('Lesson 3 (fixed)')
    expect(w.findAll('[data-test="library-row"]')[0]!.text()).toContain('Lesson 3 (fixed)')
  })

  it('saves BPM and Rating as whole numbers, Rating held to 0–5 (#153)', async () => {
    const w = await mountPage()
    await openRow(w, 0)

    await input(w, 'bpm').setValue('128.7')
    await input(w, 'rating').setValue('9')
    await settle()
    await w.find('[data-test="inspector-save"]').trigger('click')
    await settle()
    expect(patches.at(-1)!.body.metadata).toMatchObject({ bpm: 128, rating: 5 })

    await input(w, 'rating').setValue('-2')
    await input(w, 'bpm').setValue('fast')
    await settle()
    await w.find('[data-test="inspector-save"]').trigger('click')
    await settle()
    const saved = patches.at(-1)!.body.metadata as Record<string, unknown>
    expect(saved.rating).toBe(0)
    // Not a number: the Tag is cleared rather than written as text.
    expect(saved.bpm).toBeNull()
  })
})

describe('Library: unsaved edits (#133)', () => {
  it('Discard restores the saved values', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'artist').setValue('Someone else')
    await input(w, 'genre').setValue('Speech')
    await settle()
    expect(marked(w, 'artist')).toBe(true)
    expect(marked(w, 'genre')).toBe(true)

    await w.find('[data-test="inspector-discard"]').trigger('click')
    await settle()
    expect(value(w, 'artist')).toBe('EchoRecall')
    expect(value(w, 'genre')).toBe('')
    expect(marked(w, 'artist')).toBe(false)
    expect(dirtyText(w).exists()).toBe(false)
    expect(patches).toEqual([])
  })

  it('keeps an edit on Recording A after moving to B and back, and counts the Recordings with edits', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'album').setValue('Album A')
    await settle()

    await openRow(w, 1)
    expect(value(w, 'album')).toBe('Hungarian lessons')
    expect(marked(w, 'album')).toBe(false)
    // B has no edits of its own: nothing to save or discard here, but A's edit still counts.
    expect(dirtyText(w).text()).toBe('1 nem mentett módosítás')
    expect(w.find('[data-test="inspector-discard"]').exists()).toBe(false)
    expect(w.find('[data-test="inspector-save"]').attributes('disabled')).toBeDefined()
    await input(w, 'album').setValue('Album B')
    await settle()
    expect(dirtyText(w).text()).toBe('2 nem mentett módosítás')

    await w.find('[data-test="tags-prev"]').trigger('click')
    await settle()
    expect(value(w, 'album')).toBe('Album A')
    expect(marked(w, 'album')).toBe(true)
  })

  it('saves with ⌘S and with Ctrl+S', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'comment').setValue('B1')
    await settle()
    const event = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
    window.dispatchEvent(event)
    await settle()
    expect(event.defaultPrevented).toBe(true)
    expect(patches.map((p) => (p.body.metadata as Record<string, unknown>).comment)).toEqual(['B1'])

    await input(w, 'comment').setValue('B2')
    await settle()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }))
    await settle()
    expect(patches.map((p) => (p.body.metadata as Record<string, unknown>).comment)).toEqual(['B1', 'B2'])
    expect(dirtyText(w).exists()).toBe(false)
  })

  it('locks the fields while a Save is running', async () => {
    let release!: () => void
    patchGate = new Promise((r) => { release = r })
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'title').setValue('New title')
    await settle()
    await w.find('[data-test="inspector-save"]').trigger('click')
    await settle()
    expect(input(w, 'title').attributes('disabled')).toBeDefined()
    expect(w.find('[data-test="rename-filename"]').attributes('disabled')).toBeDefined()

    release()
    await settle()
    expect(input(w, 'title').attributes('disabled')).toBeUndefined()
  })

  it('does not save with ⌘S while the Visible fields dialog is open', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'title').setValue('New title')
    await settle()
    await w.find('[data-test="inspector-fields-gear"]').trigger('click')
    await settle()
    const event = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true })
    window.dispatchEvent(event)
    await settle()
    expect(event.defaultPrevented).toBe(true)
    expect(patches).toEqual([])
  })

  it('keeps the edits and says why when Save fails, without hiding the table', async () => {
    failPatch = true
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'title').setValue('New title')
    await settle()
    await w.find('[data-test="inspector-save"]').trigger('click')
    await settle()
    expect(w.find('[data-test="inspector-save-error"]').text()).toBe('Nem sikerült frissíteni a metaadatokat.')
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
    expect(w.findAll('[data-test="library-row"]')).toHaveLength(3)
    expect(value(w, 'title')).toBe('New title')
    expect(marked(w, 'title')).toBe(true)
  })
})

describe('Library: renaming the file (#133)', () => {
  const filename = (w: VueWrapper) => w.find('[data-test="inspector-filename"]').text()
  async function rename(w: VueWrapper, name: string, key = 'Enter') {
    await w.find('[data-test="rename-filename"]').trigger('click')
    await settle()
    const field = w.find('[data-test="edit-filename"]')
    expect((field.element as HTMLInputElement).value).toBe('lesson-3')
    await field.setValue(name)
    await field.trigger('keydown', { key })
    await settle()
  }

  it('renames with the pencil, keeps the extension, and Save sends the new name', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await rename(w, 'Third lesson')
    expect(w.find('[data-test="edit-filename"]').exists()).toBe(false)
    expect(filename(w)).toContain('Third lesson')
    expect(w.find('[data-test="filename-ext"]').text()).toBe('.mp3')
    expect(w.find('[data-test="filename-edited"]').exists()).toBe(true)
    expect(dirtyText(w).text()).toBe('1 nem mentett módosítás')

    await w.find('[data-test="inspector-save"]').trigger('click')
    await settle()
    expect(patches).toEqual([{ id: 'r03', body: { filename: 'Third lesson' } }])
    expect(filename(w)).toContain('third-lesson')
    expect(w.find('[data-test="filename-ext"]').text()).toBe('.mp3')
    expect(w.find('[data-test="filename-edited"]').exists()).toBe(false)
  })

  it('refuses an empty name with a visible reason, and Escape leaves the name as it was', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await rename(w, '   ')
    expect(w.find('[data-test="filename-error"]').text()).toBe('A fájlnév nem lehet üres.')
    expect(w.find('[data-test="edit-filename"]').exists()).toBe(true)
    expect(dirtyText(w).exists()).toBe(false)

    await w.find('[data-test="edit-filename"]').trigger('keydown', { key: 'Escape' })
    await settle()
    expect(w.find('[data-test="edit-filename"]').exists()).toBe(false)
    expect(filename(w)).toContain('lesson-3')
    expect(dirtyText(w).exists()).toBe(false)
  })

  it('⌘S while renaming saves the name being typed; an empty one blocks the Save', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await w.find('[data-test="rename-filename"]').trigger('click')
    await settle()
    const field = w.find('[data-test="edit-filename"]')
    await field.setValue('')
    await field.trigger('keydown', { key: 's', metaKey: true })
    await settle()
    expect(w.find('[data-test="filename-error"]').exists()).toBe(true)
    expect(patches).toEqual([])

    await field.setValue('Third lesson')
    await field.trigger('keydown', { key: 's', metaKey: true })
    await settle()
    expect(patches).toEqual([{ id: 'r03', body: { filename: 'Third lesson' } }])
    expect(filename(w)).toContain('third-lesson')
  })

  it('says why when the server refuses the name, and keeps it for another try', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await rename(w, '???')
    await w.find('[data-test="inspector-save"]').trigger('click')
    await settle()
    expect(w.find('[data-test="inspector-save-error"]').text()).toBe('A fájlnév üres vagy nem használható. Próbálj másikat.')
    expect(filename(w)).toContain('???')
    expect(w.find('[data-test="filename-edited"]').exists()).toBe(true)
  })
})

describe('Library: Visible fields dialog (#133)', () => {
  const el = (testId: string) => document.body.querySelector<HTMLElement>(`[data-test="${testId}"]`)
  async function click(testId: string) {
    el(testId)!.click()
    await settle()
  }
  async function openDialog(w: VueWrapper) {
    await w.find('[data-test="inspector-fields-gear"]').trigger('click')
    await settle()
    expect(el('inspector-fields-dialog')).not.toBeNull()
  }
  const shown = (w: VueWrapper) =>
    w.findAll('[data-test="inspector-fields"] [data-test^="field-"], [data-test="source-text"]')
      .map((e) => e.attributes('data-test')!)
      .filter((id) => !id.endsWith('-edited'))

  it('lists the source text, the Notes tag and every Tags field, source text first', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await openDialog(w)
    const rows = [...document.body.querySelectorAll('[data-test="inspector-fields-dialog"] li')].map((li) => li.textContent!.trim())
    expect(rows).toEqual([
      'Forrásszöveg', 'Jegyzet', 'Cím', 'Előadó', 'Album', 'Megjegyzés', 'Dátum', 'Sorszám', 'Műfaj',
      'Kódoló', 'Nyelv', 'Album előadó', 'Zeneszerző', 'BPM', 'Értékelés',
    ])
    expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain('Szerkesztő mezői')
  })

  it('hides fields and the source text, and the choice survives a reload', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    expect(shown(w).slice(0, 4)).toEqual(['source-text', 'field-text', 'field-title', 'field-artist'])

    await openDialog(w)
    await click('field-toggle-sourceText')
    await click('field-toggle-artist')
    await click('inspector-fields-apply')
    expect(el('inspector-fields-dialog')).toBeNull()
    expect(shown(w).slice(0, 3)).toEqual(['field-text', 'field-title', 'field-album'])

    w.unmount()
    const again = await mountPage()
    await openRow(again, 0)
    expect(shown(again)).not.toContain('source-text')
    expect(shown(again)).not.toContain('field-artist')
  })

  it('reorders fields with Alt+↑ / Alt+↓ on the handle, applied only on Apply', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await openDialog(w)
    const press = async (testId: string, key: string) => {
      el(testId)!.focus()
      el(testId)!.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true }))
      await settle()
    }
    await press('field-grip-title', 'ArrowUp')
    await press('field-grip-title', 'ArrowUp')
    await press('field-grip-artist', 'ArrowDown')
    expect(document.activeElement?.getAttribute('data-test')).toBe('field-grip-artist')
    expect(shown(w).slice(0, 4)).toEqual(['source-text', 'field-text', 'field-title', 'field-artist'])

    await click('inspector-fields-apply')
    expect(shown(w).slice(0, 5)).toEqual(['field-title', 'source-text', 'field-text', 'field-album', 'field-artist'])
  })

  it('discards the working copy on Cancel, and Restore defaults shows every field again', async () => {
    localStorage.setItem(FIELDS_KEY, JSON.stringify([{ id: 'title', visible: false }]))
    const w = await mountPage()
    await openRow(w, 0)
    expect(shown(w)).not.toContain('field-title')

    await openDialog(w)
    await click('field-toggle-artist')
    await click('inspector-fields-cancel')
    expect(shown(w)).toContain('field-artist')

    await openDialog(w)
    await click('inspector-fields-reset')
    await click('inspector-fields-apply')
    expect(shown(w).slice(0, 3)).toEqual(['source-text', 'field-text', 'field-title'])
  })
})

describe('Library: a file changed outside EchoRecall (pcsontos/issue-tracker#247)', () => {
  const saveError = (w: VueWrapper) => w.find('[data-test="inspector-save-error"]')
  const offer = (w: VueWrapper) => w.find('[data-test="inspector-reread"]')
  const notice = (w: VueWrapper) => w.find('[data-test="inspector-saved-changed"]')
  async function press(w: VueWrapper, test: string) {
    await w.find(`[data-test="${test}"]`).trigger('click')
    await settle()
  }
  async function refusedSave() {
    outside = { r03: { title: 'Lesson 3', artist: 'Outside' } }
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'title').setValue('Mine')
    await settle()
    await press(w, 'inspector-save')
    return w
  }

  it('a refused Save offers a Re-read, which keeps the unsaved edit; Save then writes only that', async () => {
    const w = await refusedSave()
    expect(saveError(w).attributes('role')).toBe('alert')
    expect(saveError(w).text()).toContain('EchoRecallon kívül')
    expect(saveError(w).find('[data-test="inspector-reread"]').exists()).toBe(true)
    expect(w.find('[data-test="library-table"]').exists()).toBe(true)
    expect(w.find('[data-test="library-error"]').exists()).toBe(false)
    expect(value(w, 'title')).toBe('Mine')
    expect(notice(w).exists()).toBe(false)

    await press(w, 'inspector-reread')
    expect(saveError(w).exists()).toBe(false)
    expect(value(w, 'title')).toBe('Mine')
    expect(value(w, 'artist')).toBe('Outside')
    expect(value(w, 'album')).toBe('')
    expect(marked(w, 'title')).toBe(true)
    expect(marked(w, 'artist')).toBe(false)
    expect(notice(w).element.closest('[role="status"]')).not.toBeNull()
    expect(document.activeElement?.getAttribute('data-test')).toBe('inspector-save')
    // Saving stays the user's step.
    expect(patches).toHaveLength(1)

    await press(w, 'inspector-save')
    expect(patches.at(-1)!.body).toEqual({ metadata: { title: 'Mine' }, base: { title: 'Lesson 3' } })
    expect(recordings[0]!.metadata).toEqual({ title: 'Mine', artist: 'Outside' })
    expect(notice(w).exists()).toBe(false)
    expect(dirtyText(w).exists()).toBe(false)
  })

  // pcsontos/issue-tracker#255
  it('refuses a Save from a page older than the start-up Re-read; the new value is shown, then the edit can be saved', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    // The start-up Re-read has updated the row, the page still shows the old value.
    recordings = recordings.map((r) => (r.id === 'r03' ? { ...r, metadata: { title: 'Outside', artist: 'Outside' } } : r))
    await input(w, 'title').setValue('Mine')
    await settle()
    await press(w, 'inspector-save')
    expect(offer(w).exists()).toBe(true)
    expect(recordings[0]!.metadata.title).toBe('Outside')

    await press(w, 'inspector-reread')
    expect(value(w, 'title')).toBe('Mine')
    expect(value(w, 'artist')).toBe('Outside')
    expect(notice(w).exists()).toBe(true)

    await press(w, 'inspector-save')
    expect(saveError(w).exists()).toBe(false)
    expect(recordings[0]!.metadata).toEqual({ title: 'Mine', artist: 'Outside' })
  })

  it('shows the new saved value of each Tag in conflict, also of a cleared one', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'text').setValue('My notes')
    await input(w, 'album').setValue('Mine')
    await settle()
    outside = { r03: { title: 'Lesson 3', artist: 'Outside', notes: 'Their notes' } }
    await press(w, 'inspector-save')
    await press(w, 'inspector-reread')
    const shown = w.findAll('[data-test="inspector-conflict"]').map((c) => c.text())
    expect(shown).toEqual(['Jegyzet: Their notes', 'Album: (üres)'])
    expect(notice(w).element.closest('[role="status"]')!.textContent).toContain('Their notes')
  })

  it('drops the refused Save once the start-up Re-read has brought in the new values', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    recordings = recordings.map((r) => (r.id === 'r03' ? { ...r, metadata: { title: 'Outside' } } : r))
    await input(w, 'title').setValue('Mine')
    await settle()
    await press(w, 'inspector-save')
    expect(offer(w).exists()).toBe(true)

    await useStartupReread().run()
    await settle()
    expect(saveError(w).exists()).toBe(false)
    expect(notice(w).exists()).toBe(true)
    expect(value(w, 'title')).toBe('Mine')
  })

  it('a Re-read after a refused Save also refreshes a Recording that has left the page', async () => {
    const w = await mountPage()
    await openRow(w, 0)
    // Its own Re-read takes it off the list; it stays open.
    outside = { r03: { title: 'Lesson 3', artist: 'First' } }
    offList = new Set(['r03'])
    await press(w, 'row-select-r03')
    await press(w, 'reread-tags')
    document.body.querySelector<HTMLButtonElement>('[data-test="reread-done"]')!.click()
    await settle()
    expect(w.find('[data-test="row-select-r03"]').exists()).toBe(false)
    expect(value(w, 'artist')).toBe('First')

    outside = { r03: { title: 'Lesson 3', artist: 'Second' } }
    await input(w, 'artist').setValue('Mine')
    await settle()
    await press(w, 'inspector-save')
    await press(w, 'inspector-reread')
    expect(notice(w).exists()).toBe(true)
    await press(w, 'inspector-save')
    expect(saveError(w).exists()).toBe(false)
    expect(recordings[0]!.metadata.artist).toBe('Mine')
  })

  it('says so when the file cannot be read, and keeps the edit', async () => {
    rereadOutcome = 'unreadable'
    const w = await refusedSave()
    await press(w, 'inspector-reread')
    expect(saveError(w).text()).toContain('nem olvasható')
    expect(offer(w).exists()).toBe(false)
    expect(value(w, 'title')).toBe('Mine')
    expect(document.activeElement?.getAttribute('data-test')).toBe('inspector-save')
  })

  it('keeps the focus in the inspector when the file already holds the same edit', async () => {
    const w = await refusedSave()
    outside = { r03: { title: 'Mine', artist: 'Outside' } }
    await press(w, 'inspector-reread')
    expect(w.find('[data-test="inspector-save"]').attributes('disabled')).toBeDefined()
    expect(document.activeElement?.getAttribute('data-test')).toBe('tag-inspector')
  })

  it('keeps the refused Save while other Recordings are Re-read, and drops it with its own', async () => {
    const w = await refusedSave()
    const { r03 } = outside
    await press(w, 'row-select-r02')
    await press(w, 'reread-tags')
    expect(offer(w).exists()).toBe(true)
    document.body.querySelector<HTMLButtonElement>('[data-test="reread-done"]')!.click()
    await settle()
    outside = { r03: r03! }
    await press(w, 'row-select-r03')
    await press(w, 'reread-tags')
    expect(saveError(w).exists()).toBe(false)
    expect(value(w, 'title')).toBe('Mine')
    expect(value(w, 'artist')).toBe('Outside')
  })

  it('offers no Re-read when a Save fails for another reason', async () => {
    failPatch = true
    const w = await mountPage()
    await openRow(w, 0)
    await input(w, 'title').setValue('Mine')
    await settle()
    await press(w, 'inspector-save')
    expect(saveError(w).exists()).toBe(true)
    expect(offer(w).exists()).toBe(false)
  })

  it('does not show a refused Save on another Recording opened meanwhile', async () => {
    let release!: () => void
    patchGate = new Promise((r) => { release = r })
    const w = await refusedSave()
    await openRow(w, 1)
    release()
    await settle()
    expect(patches).toHaveLength(1)
    expect(saveError(w).exists()).toBe(false)
  })
})
