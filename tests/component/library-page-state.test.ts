import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, readBody, setResponseStatus } from 'h3'
import { clearNuxtState, useRouter, useToast } from '#imports'
import App from '~/app.vue'
import { resetWavesurferMock, wavesurferState } from './wavesurfer-mock'

// pcsontos/issue-tracker#260: the Library keeps its state across page switches. Tested on the
// whole app with real route changes, since the page is kept alive by app.vue; only the HTTP API
// and the audio player are faked.

vi.mock('wavesurfer.js', async () => ({
  default: (await import('./wavesurfer-mock')).WaveSurferMock,
}))
vi.mock('wavesurfer.js/plugins/regions', async () => ({
  default: (await import('./wavesurfer-mock')).RegionsPluginMock,
}))
const { useColorModeMock } = vi.hoisted(() => ({ useColorModeMock: vi.fn() }))
mockNuxtImport('useColorMode', () => useColorModeMock)

function makeRecording(n: number) {
  const id = `r${n}`
  return {
    id,
    text: `Source text ${n}`,
    voiceId: 'nova',
    model: null,
    format: 'mp3',
    speed: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    filename: `lesson-${n}.mp3`,
    audioUrl: `/api/generations/${id}/audio`,
    metadata: { title: `Lesson ${n}` } as Record<string, string>,
  }
}

let recordings: ReturnType<typeof makeRecording>[]
// The queries of the Library's own reads (the sidebar's count and Recently generated ask for fewer rows).
let listReads: Record<string, unknown>[]
let deleted: string[]
let patched: string[]
// When set, deletes and updates wait until the test releases them.
let gate: Promise<void> | undefined
let catalogReads: number
let listFails: boolean

registerEndpoint('/api/generations', {
  method: 'GET',
  handler: defineEventHandler((event) => {
    const q = getQuery(event)
    const page = Number(q.page ?? 1)
    const pageSize = Number(q.pageSize ?? 20)
    if (pageSize > 5) {
      listReads.push(q)
      if (listFails) {
        setResponseStatus(event, 500)
        return {}
      }
    }
    const found = recordings.filter((r) => !q.q || r.metadata.title!.includes(String(q.q)))
    return { generations: found.slice((page - 1) * pageSize, page * pageSize), total: found.length, page, pageSize }
  }),
})
let answerGeneration: (() => void) | undefined
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async () => {
    await new Promise<void>((resolve) => { answerGeneration = resolve })
    recordings = [makeRecording(100), ...recordings]
    return { id: 'r100' }
  }),
})
for (let n = 1; n <= 30; n++) {
  const id = `r${n}`
  registerEndpoint(`/api/generations/${id}`, { method: 'GET', handler: () => recordings.find((r) => r.id === id) })
  registerEndpoint(`/api/generations/${id}`, {
    method: 'DELETE',
    handler: defineEventHandler(async () => {
      await gate
      deleted.push(id)
      recordings = recordings.filter((r) => r.id !== id)
      return {}
    }),
  })
  registerEndpoint(`/api/generations/${id}`, {
    method: 'PATCH',
    handler: defineEventHandler(async (event) => {
      const { metadata } = await readBody<{ metadata: Record<string, string> }>(event)
      await gate
      patched.push(id)
      recordings = recordings.map((r) => (r.id === id ? { ...r, metadata: { ...r.metadata, ...metadata } } : r))
      return recordings.find((r) => r.id === id)
    }),
  })
}
registerEndpoint('/api/library/reread', { method: 'POST', handler: () => ({ updated: 0, unchanged: 0, unreadable: 0 }) })
registerEndpoint('/api/library/filter-values', () => ({ genres: ['Lesson'], languages: ['hu'] }))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' },
}))
registerEndpoint('/api/tts/catalog', () => {
  catalogReads++
  const voices = [{ id: 'nova', label: 'Nova', source: 'builtin' }]
  return { voices, models: [{ id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' }], voicesByModel: {}, rates: {} }
})

let w: VueWrapper
async function openApp(route = '/library') {
  w = await mountSuspended(App, { route, attachTo: document.body })
  await settle()
}
beforeEach(async () => {
  useColorModeMock.mockReturnValue({ preference: 'system', value: 'light' })
  recordings = Array.from({ length: 30 }, (_, i) => makeRecording(i + 1))
  listReads = []
  deleted = []
  patched = []
  gate = undefined
  answerGeneration = undefined
  catalogReads = 0
  listFails = false
  localStorage.clear()
  useToast().clear()
  resetWavesurferMock()
  await openApp()
})
afterEach(async () => {
  answerGeneration?.()
  await settle()
  w.unmount()
  clearNuxtState('reread-run')
})

async function settle() {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 2))
  }
}
async function goTo(path: string) {
  await useRouter().push(path)
  await settle()
}
const get = (test: string) => w.find(`[data-test="${test}"]`)
const value = (test: string) => (get(test).element as HTMLInputElement).value
async function click(test: string) {
  await get(test).trigger('click')
  await settle()
}
const titles = () => w.findAll('[data-test="library-row"]').map((r) => r.text())
async function search(text: string) {
  const before = listReads.length
  await get('library-search').setValue(text)
  await expect.poll(() => listReads.length).toBeGreaterThan(before)
  await settle()
}

describe('the Library keeps its state across page switches (pcsontos/issue-tracker#260)', () => {
  it.each(['/generate', '/settings'])('survives a visit to %s', async (away) => {
    await search('Lesson')
    await w.findComponent({ name: 'LibraryFilters' }).vm.$emit('update:query', {
      sort: 'title', order: 'asc', page: 1, pageSize: 20, q: 'Lesson', format: 'mp3',
    })
    await settle()
    await click('page-next')
    await click('row-select-r21')
    await click('library-row')
    await get('field-title').setValue('Mine')
    await settle()

    await goTo(away)
    expect(get('library').exists()).toBe(false)
    listReads = []
    await goTo('/library')

    expect(value('library-search')).toBe('Lesson')
    expect(get('filter-format').text()).toContain('MP3')
    expect(get('page-status').text()).toBe('2 / 2')
    expect(get('selection-count').text()).toBe('1 kijelölve')
    expect(value('field-title')).toBe('Mine')
    // Read again, once, with the same query.
    expect(listReads).toEqual([
      expect.objectContaining({ q: 'Lesson', format: 'mp3', sort: 'title', order: 'asc', page: '2' }),
    ])
  })
})

describe('what is up to date on return', () => {
  it('shows Recordings made meanwhile; the open Recording stays open when it moves off the page', async () => {
    await w.findAll('[data-test="library-row"]').at(-1)!.trigger('click')
    await settle()
    expect(value('field-title')).toBe('Lesson 20')
    await goTo('/settings')
    recordings = [makeRecording(100), ...recordings]
    await goTo('/library')
    expect(titles()[0]).toContain('Lesson 100')
    expect(titles().join()).not.toContain('Lesson 20')
    expect(value('field-title')).toBe('Lesson 20')
    // A second visit elsewhere does not lose it either.
    await goTo('/settings')
    await goTo('/library')
    expect(value('field-title')).toBe('Lesson 20')
  })

  /** Open the last row, which one new Recording moves off the page, and edit its Title. */
  async function editLastRow() {
    await w.findAll('[data-test="library-row"]').at(-1)!.trigger('click')
    await get('field-title').setValue('Mine')
    await settle()
  }
  function holdWrites() {
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    return async () => {
      release()
      await settle()
    }
  }

  it.each([
    ['bulk tagging', 'open-bulk-tag-edit', 'bulk-apply', 'away'],
    ['bulk tagging', 'open-bulk-tag-edit', 'bulk-apply', 'after the return'],
    ['delete', 'bulk-delete', 'confirm-ok', 'away'],
    ['delete', 'bulk-delete', 'confirm-ok', 'after the return'],
  ])('the open Recording stays open when a %s (%s) ends %s', async (_name, opener, confirm, when) => {
    await editLastRow()
    await click('row-select-r1')
    const release = holdWrites()
    await click(opener)
    await clickInDialog(confirm)
    await goTo('/settings')
    recordings = [makeRecording(100), makeRecording(101), ...recordings]
    if (when === 'away') await release()
    await goTo('/library')
    await release()
    expect(titles().join()).not.toContain('Lesson 20')
    expect(value('field-title')).toBe('Mine')
    expect(get('waveform-player').exists()).toBe(true)
  })

  it('saving the open Recording off the page keeps it open, with the saved values', async () => {
    await editLastRow()
    await goTo('/settings')
    recordings = [makeRecording(100), ...recordings]
    await goTo('/library')
    await click('inspector-save')
    expect(patched).toEqual(['r20'])
    expect(value('field-title')).toBe('Mine')
    // Nothing is left to save, and a further edit starts from the saved value.
    await get('field-title').setValue('Mine too')
    await click('inspector-save')
    expect(patched).toEqual(['r20', 'r20'])
    expect(recordings.find((r) => r.id === 'r20')!.metadata.title).toBe('Mine too')
  })

  it('deleting the open Recording off the page closes it', async () => {
    await editLastRow()
    await goTo('/settings')
    recordings = [makeRecording(100), ...recordings]
    await goTo('/library')
    await click('delete-item')
    await clickInDialog('confirm-ok')
    expect(deleted).toEqual(['r20'])
    expect(get('field-title').exists()).toBe(false)
  })

  it('a search still closes the open Recording that it does not find', async () => {
    await editLastRow()
    await search('Lesson 1')
    expect(get('field-title').exists()).toBe(false)
  })

  it('a failed read keeps the rows, without a message', async () => {
    await goTo('/settings')
    listFails = true
    await goTo('/library')
    // The page load, then the read on return, which $fetch tries twice.
    expect(listReads).toHaveLength(3)
    expect(titles()).toHaveLength(20)
    expect(get('library-error').exists()).toBe(false)
  })

  it('the cleanup offers the voices the Gateway has now', async () => {
    const openCleanup = async () => {
      await get('library-menu').trigger('keydown', { key: 'Enter' })
      await settle()
      onScreen('[role="menuitem"]')[0]!.click()
      await settle()
    }
    await openCleanup()
    expect(overlays()).toHaveLength(1)
    await goTo('/settings')
    expect(overlays()).toEqual([])
    await goTo('/library')
    const before = catalogReads
    await openCleanup()
    expect(catalogReads).toBe(before + 1)
  })

  it('a reload starts in the default state', async () => {
    await search('Lesson 2')
    await click('row-select-r2')
    await click('library-row')
    w.unmount()
    await openApp()
    expect(value('library-search')).toBe('')
    expect(get('selection-bar').exists()).toBe(false)
    expect(get('field-title').exists()).toBe(false)
  })
})

it('a Generate run that ends while the Library is shown reads the list again once', async () => {
  await goTo('/generate')
  await get('add-text-input').setValue('new one')
  await click('add-text-submit')
  await click('action-generate')
  await goTo('/library')
  await click('row-select-r1')
  await w.findAll('[data-test="library-row"]').at(-1)!.trigger('click')
  await get('field-title').setValue('Mine')
  await settle()
  listReads = []

  answerGeneration!()
  await settle()

  expect(listReads).toHaveLength(1)
  expect(titles()[0]).toContain('Lesson 100')
  expect(get('selection-count').text()).toBe('1 kijelölve')
  expect(value('field-title')).toBe('Mine')
})

it('playback stops on leaving, and the same player waits for Play on return', async () => {
  await click('library-row')
  const player = wavesurferState.instance!
  player.emit('ready', 52)
  player.emit('play')
  player.emit('timeupdate', 21)
  await goTo('/settings')
  expect(player.pause).toHaveBeenCalledTimes(1)
  player.emit('pause')

  await goTo('/library')
  expect(wavesurferState.instance).toBe(player)
  expect(player.destroy).not.toHaveBeenCalled()
  expect(player.playPause).not.toHaveBeenCalled()
  expect(get('player-time').text()).toBe('0:21 / 0:52')
  await click('waveform-play')
  expect(player.playPause).toHaveBeenCalledTimes(1)
})

it('a zoomed waveform comes back scrolled where it was', async () => {
  await click('library-row')
  const player = wavesurferState.instance!
  player.emit('ready', 52)
  player.emit('scroll', 10, 20, 900, 1400)
  await goTo('/settings')
  await goTo('/library')
  expect(player.setScroll).toHaveBeenCalledExactlyOnceWith(900)
})

it('the shortcuts work only while the Library is shown', async () => {
  const press = async (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    document.body.dispatchEvent(event)
    await settle()
    return event.defaultPrevented
  }
  await click('library-row')
  await get('field-title').setValue('Mine')

  await goTo('/settings')
  expect(await press({ key: 's', metaKey: true })).toBe(false)
  expect(await press({ key: 's', ctrlKey: true })).toBe(false)
  expect(await press({ key: '/' })).toBe(false)
  expect(patched).toEqual([])

  await goTo('/library')
  expect(await press({ key: '/' })).toBe(true)
  expect(document.activeElement).toBe(get('library-search').element)
  expect(await press({ key: 's', metaKey: true })).toBe(true)
  expect(patched).toEqual(['r1'])
})

// Dialogs and menus teleport to <body>; only an open one counts (a closed one may still animate out).
const onScreen = (selector: string) =>
  [...document.body.querySelectorAll<HTMLElement>(selector)].filter((el) => el.dataset.state !== 'closed')
const overlays = () => onScreen('[role="dialog"], [role="alertdialog"], [role="menu"]')
/** A button in a dialog, reached through the app's own component tree. */
async function clickInDialog(test: string) {
  await w.findAllComponents({ name: 'UButton' }).find((b) => b.attributes('data-test') === test)!.trigger('click')
  await settle()
}

describe('dialogs and menus on leaving', () => {
  it.each(['delete-item', 'bulk-delete', 'open-bulk-tag-edit', 'reread-tags', 'inspector-fields-gear', 'open-columns-dialog'])(
    'the dialog of %s closes as if cancelled',
    async (opener) => {
      await click('row-select-r1')
      await click('library-row')
      await click(opener)
      expect(overlays()).toHaveLength(1)
      await goTo('/settings')
      expect(overlays()).toEqual([])
      await goTo('/library')
      expect(overlays()).toEqual([])
      expect(deleted).toEqual([])
      expect(patched).toEqual([])
    },
  )

  it.each(['library-menu', 'filter-format', 'filter-genre', 'filter-language', 'filter-recorded-date'])(
    'the menu of %s closes',
    async (opener) => {
      if (opener === 'filter-recorded-date') await click(opener)
      else await get(opener).trigger('keydown', { key: 'Enter' })
      await settle()
      expect(overlays()).toHaveLength(1)
      await goTo('/settings')
      expect(overlays()).toEqual([])
      await goTo('/library')
      expect(overlays()).toEqual([])
    },
  )

  it('a delete already started runs to its end', async () => {
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    await click('row-select-r1')
    await click('row-select-r2')
    await click('bulk-delete')
    await clickInDialog('confirm-ok')
    await goTo('/settings')
    release()
    await settle()
    expect(deleted).toEqual(['r1', 'r2'])
    await goTo('/library')
    expect(titles()[0]).toContain('Lesson 3')
    expect(get('selection-bar').exists()).toBe(false)
  })

  it('a bulk tagging already started runs to its end', async () => {
    let release = () => {}
    gate = new Promise((resolve) => { release = resolve })
    await click('row-select-r1')
    await click('row-select-r2')
    await click('open-bulk-tag-edit')
    await clickInDialog('bulk-apply')
    await goTo('/settings')
    expect(overlays()).toEqual([])
    release()
    await settle()
    expect(patched).toEqual(['r1', 'r2'])
    expect(overlays()).toEqual([])
    await goTo('/library')
    expect(get('selection-count').text()).toBe('2 kijelölve')
  })
})

it('the scroll positions come back', async () => {
  await click('library-row')
  const table = get('library-table').element
  const column = table.parentElement!
  const wide = table.querySelector('table')!.parentElement!
  const fields = get('inspector-fields').element
  column.scrollTop = 120
  wide.scrollLeft = 60
  fields.scrollTop = 40
  for (const el of [column, wide, fields]) el.dispatchEvent(new Event('scroll'))
  await goTo('/settings')
  // happy-dom keeps the positions; a browser drops them when it detaches the page.
  column.scrollTop = 0
  wide.scrollLeft = 0
  fields.scrollTop = 0
  await goTo('/library')
  expect([column.scrollTop, wide.scrollLeft, fields.scrollTop]).toEqual([120, 60, 40])
})
