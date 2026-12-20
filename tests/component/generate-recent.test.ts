import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery, setResponseStatus } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import AppLayout from '~/layouts/default.vue'

// #124: Recently generated on the Generate screen, tested at the page seam (#113):
// mount /generate and fake only the HTTP API. The faked Library is a plain array the
// GET handler reads newest first; a successful POST adds a Recording to it, as the real
// server does. happy-dom cannot play audio, so play/pause on the media element are spied.

registerEndpoint('/api/tts/catalog', () => ({
  voices: [{ id: 'nova', label: 'Nova', source: 'builtin' }],
  models: [{ id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' }],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' },
}))

interface FakeRecording {
  id: string
  filename: string
  audioUrl: string
  createdAt: string
  audioProperties?: { duration?: number }
}

let library: FakeRecording[] = []
let listQueries: Record<string, unknown>[] = []
let nextId = 0
let listFails = false

function recording(id: string, createdAt: string, duration?: number): FakeRecording {
  return {
    id,
    filename: `${id}.mp3`,
    audioUrl: `/api/generations/${id}/audio`,
    createdAt,
    audioProperties: duration === undefined ? {} : { duration },
  }
}

registerEndpoint('/api/generations', {
  method: 'GET',
  handler: defineEventHandler((event) => {
    const query = getQuery(event)
    listQueries.push(query)
    if (listFails) {
      setResponseStatus(event, 500)
      return { error: { code: 'INTERNAL', message: 'boom' } }
    }
    const pageSize = Number(query.pageSize ?? 20)
    const sorted = [...library].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return { generations: sorted.slice(0, pageSize), total: library.length, page: 1, pageSize }
  }),
})
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(() => {
    nextId++
    const id = `new-${nextId}`
    library.push(recording(id, `2099-01-01T00:00:0${nextId}.000Z`))
    return { id, audioUrl: `/api/generations/${id}/audio` }
  }),
})

let wrapper: VueWrapper | undefined
let play: ReturnType<typeof vi.spyOn>
let pause: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  library = []
  listQueries = []
  nextId = 0
  listFails = false
  play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  play.mockRestore()
  pause.mockRestore()
  localStorage.clear()
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(GeneratePage) }),
})

async function settle() {
  for (let i = 0; i < 6; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 1))
  }
}

async function mountPage() {
  wrapper = await mountSuspended(Host)
  await settle()
  return wrapper
}

const recentNames = (w: VueWrapper) =>
  w.findAll('[data-test="recent-row"]').map((r) => r.find('[data-test="recent-filename"]').text())

describe('Generate: Recently generated (#124)', () => {
  it('lists the most recent Recordings, newest first, with their length', async () => {
    library = [
      recording('older', '2026-12-10T08:00:00.000Z', 42.4),
      recording('newest', '2026-12-12T08:00:00.000Z', 61),
      recording('middle', '2026-12-11T08:00:00.000Z'),
    ]
    const w = await mountPage()

    expect(recentNames(w)).toEqual(['newest.mp3', 'middle.mp3', 'older.mp3'])
    const durations = w.findAll('[data-test="recent-duration"]').map((d) => d.text())
    expect(durations).toEqual(['1:01', '', '0:42'])
    // Asks the server for a short, newest-first page rather than the whole Library.
    expect(listQueries.at(-1)).toMatchObject({ sort: 'createdAt', order: 'desc', pageSize: '5' })
    expect(w.find('[data-test="recent-empty"]').exists()).toBe(false)
  })

  it('shows an empty state while the Library has no Recordings', async () => {
    const w = await mountPage()

    expect(w.findAll('[data-test="recent-row"]')).toHaveLength(0)
    expect(w.find('[data-test="recent-empty"]').text()).toBe('Itt jelennek meg a legutóbb generált felvételek.')
  })

  it('puts the Recordings of a finished Generate run at the top, without a reload', async () => {
    library = [recording('old', '2026-12-10T08:00:00.000Z')]
    const w = await mountPage()
    expect(recentNames(w)).toEqual(['old.mp3'])

    await w.find('[data-test="add-text-input"]').setValue('first')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await w.find('[data-test="add-text-input"]').setValue('second')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await flushPromises()
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()

    expect(recentNames(w)).toEqual(['new-2.mp3', 'new-1.mp3', 'old.mp3'])
  })

  it('updates the sidebar Library count after a run adds Recordings (#152)', async () => {
    library = [recording('old', '2026-12-10T08:00:00.000Z')]
    const Shell = defineComponent({
      setup: () => () => h(UApp, null, { default: () => h(AppLayout, null, { default: () => h(GeneratePage) }) }),
    })
    wrapper = await mountSuspended(Shell)
    await settle()
    const w = wrapper
    const count = () => w.find('[data-test="nav-library-count"]').text()
    expect(count()).toBe('1')

    await w.find('[data-test="add-text-input"]').setValue('first')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await flushPromises()
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()

    expect(count()).toBe('2')
  })

  it('plays a Recording in place, and starting another one stops the previous', async () => {
    library = [
      recording('a', '2026-12-12T08:00:00.000Z'),
      recording('b', '2026-12-11T08:00:00.000Z'),
    ]
    const w = await mountPage()
    const button = (i: number) => w.findAll('[data-test="recent-play"]')[i]!
    const audios = () => w.findAll<HTMLAudioElement>('[data-test="recent-section"] audio')

    expect(button(0).attributes('aria-label')).toBe('a.mp3 lejátszása')
    await button(0).trigger('click')
    await flushPromises()
    expect(play).toHaveBeenCalledTimes(1)
    expect(audios()).toHaveLength(1)
    expect(audios()[0]!.element.getAttribute('src')).toBe('/api/generations/a/audio')
    expect(button(0).attributes('aria-label')).toBe('a.mp3 szüneteltetése')

    await button(1).trigger('click')
    await flushPromises()
    // One shared player: switching to b stops a (only one ever sounds).
    expect(audios()).toHaveLength(1)
    expect(audios()[0]!.element.getAttribute('src')).toBe('/api/generations/b/audio')
    expect(play).toHaveBeenCalledTimes(2)
    expect(button(0).attributes('aria-label')).toBe('a.mp3 lejátszása')
    expect(button(1).attributes('aria-label')).toBe('b.mp3 szüneteltetése')

    // Clicking the playing one pauses it.
    pause.mockClear()
    await button(1).trigger('click')
    await flushPromises()
    expect(pause).toHaveBeenCalled()
    expect(button(1).attributes('aria-label')).toBe('b.mp3 lejátszása')
  })

  it('stops playback when the user leaves Generate (#153)', async () => {
    library = [recording('a', '2026-12-12T08:00:00.000Z')]
    const w = await mountPage()
    await w.find('[data-test="recent-play"]').trigger('click')
    await flushPromises()
    expect(play).toHaveBeenCalledTimes(1)

    pause.mockClear()
    w.unmount()
    wrapper = undefined
    expect(pause).toHaveBeenCalled()
  })

  it('returns the row to "play" when its Recording ends', async () => {
    library = [recording('a', '2026-12-12T08:00:00.000Z')]
    const w = await mountPage()
    const button = () => w.find('[data-test="recent-play"]')

    await button().trigger('click')
    await flushPromises()
    expect(button().attributes('aria-label')).toBe('a.mp3 szüneteltetése')

    await w.find('[data-test="recent-section"] audio').trigger('ended')
    expect(button().attributes('aria-label')).toBe('a.mp3 lejátszása')
  })

  it('says when each Recording was made: the time for today, the date before that', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 14, 18, 0))
    try {
      library = [
        recording('today', new Date(2026, 11, 14, 14, 2).toISOString()),
        recording('earlier', new Date(2026, 11, 10, 9, 5).toISOString()),
      ]
      const w = await mountPage()

      const made = w.findAll('[data-test="recent-created"]').map((c) => c.text())
      expect(made).toEqual(['ma, 14:02', '2026-12-10 09:05'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('says the list could not be read, rather than showing an empty Library', async () => {
    listFails = true
    const w = await mountPage()

    expect(w.find('[data-test="recent-empty"]').exists()).toBe(false)
    expect(w.find('[data-test="recent-error"]').text()).toBe('A legutóbbi felvételek nem tölthetők be.')
  })

  it('returns the row to "play" when playback is paused from outside (media keys)', async () => {
    library = [recording('a', '2026-12-12T08:00:00.000Z')]
    const w = await mountPage()
    const button = () => w.find('[data-test="recent-play"]')

    await button().trigger('click')
    await flushPromises()
    expect(button().attributes('aria-label')).toBe('a.mp3 szüneteltetése')

    // The spied play() never starts the element, so it reads as paused, as after a media key.
    await w.find('[data-test="recent-section"] audio').trigger('pause')
    expect(button().attributes('aria-label')).toBe('a.mp3 lejátszása')
  })

  it('stops playback when the playing Recording drops out of the list after a run', async () => {
    library = ['r1', 'r2', 'r3', 'r4', 'r5'].map((id, i) => recording(id, `2026-12-1${i}T08:00:00.000Z`))
    const w = await mountPage()
    // The oldest of the five is the last row.
    await w.findAll('[data-test="recent-play"]')[4]!.trigger('click')
    await flushPromises()
    pause.mockClear()

    await w.find('[data-test="add-text-input"]').setValue('first')
    await w.find('[data-test="add-text-submit"]').trigger('click')
    await flushPromises()
    await w.find('[data-test="action-generate"]').trigger('click')
    await settle()

    expect(recentNames(w)).toEqual(['new-1.mp3', 'r5.mp3', 'r4.mp3', 'r3.mp3', 'r2.mp3'])
    expect(pause).toHaveBeenCalled()
    const pressed = w.findAll('[data-test="recent-play"]').map((b) => b.attributes('aria-label'))
    expect(pressed.every((label) => label!.endsWith('lejátszása'))).toBe(true)
  })
})

