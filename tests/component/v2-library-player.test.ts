import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, getQuery } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import V2LibraryPage from '~/pages/v2/library.vue'
import { resetWavesurferMock, wavesurferState } from './wavesurfer-mock'

// #137: the bottom player bar of the v2 Library, tested at the page seam (#113): mount
// /v2/library and fake only the HTTP API. wavesurfer.js is mocked (happy-dom has neither
// canvas nor WebAudio), so these tests assert what the bar does with it, not its drawing.

vi.mock('wavesurfer.js', async () => ({
  default: (await import('./wavesurfer-mock')).WaveSurferMock,
}))
vi.mock('wavesurfer.js/plugins/regions', async () => ({
  default: (await import('./wavesurfer-mock')).RegionsPluginMock,
}))

function makeRecording(n: number) {
  const id = `r${n}`
  return {
    id,
    text: `Source text ${n}`,
    voiceId: 'nova',
    model: null,
    format: 'mp3',
    speed: null,
    createdAt: `2026-12-0${n}T10:00:00.000Z`,
    filename: `lesson-${n}.mp3`,
    audioUrl: `/api/generations/${id}/audio`,
    metadata: { title: `Lesson ${n}` },
    audioProperties: { duration: 52 },
  }
}

const recordings = [makeRecording(2), makeRecording(1)]
registerEndpoint(
  '/api/generations',
  defineEventHandler((event) => {
    const q = getQuery(event)
    return { generations: recordings, total: recordings.length, page: Number(q.page ?? 1), pageSize: Number(q.pageSize ?? 20) }
  }),
)

let wrapper: VueWrapper | undefined
beforeEach(() => resetWavesurferMock())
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
  wrapper = await mountSuspended(Host)
  await settle()
  return wrapper
}
async function selectRow(w: VueWrapper, index: number) {
  await w.findAll('[data-test="library-row"]')[index]!.trigger('click')
  await settle()
}
const bar = (w: VueWrapper) => w.find('[data-test="waveform-player"]')

describe('v2 Library player bar (#137)', () => {
  it('is hidden until a Recording is active, then loads its audio and shows its title', async () => {
    const w = await mountPage()
    expect(bar(w).exists()).toBe(false)

    await selectRow(w, 0)
    expect(bar(w).exists()).toBe(true)
    expect(wavesurferState.instance!.load).toHaveBeenCalledWith('/api/generations/r2/audio')
    expect(bar(w).text()).toContain('Lesson 2')
  })

  it('loads the new audio when another Recording becomes active, dropping the old player', async () => {
    const w = await mountPage()
    await selectRow(w, 0)
    const first = wavesurferState.instance!

    await selectRow(w, 1)
    expect(first.destroy).toHaveBeenCalled()
    expect(wavesurferState.instance).not.toBe(first)
    expect(wavesurferState.instance!.load).toHaveBeenCalledWith('/api/generations/r1/audio')
    expect(bar(w).text()).toContain('Lesson 1')
  })

  it('plays and pauses once the audio is ready, and shows the current time against the length', async () => {
    const w = await mountPage()
    await selectRow(w, 0)
    const play = () => bar(w).find('[data-test="waveform-play"]')
    const ws = wavesurferState.instance!
    expect(play().attributes('disabled')).toBeDefined()

    ws.emit('ready', 52)
    await settle()
    expect(play().attributes('disabled')).toBeUndefined()
    expect(bar(w).find('[data-test="player-time"]').text()).toBe('0:00 / 0:52')

    await play().trigger('click')
    expect(ws.playPause).toHaveBeenCalledTimes(1)
    ws.emit('play')
    ws.emit('timeupdate', 21.3)
    await settle()
    expect(play().attributes('aria-label')).toBe('Szünet')
    expect(bar(w).find('[data-test="player-time"]').text()).toBe('0:21 / 0:52')

    ws.emit('pause')
    await settle()
    expect(play().attributes('aria-label')).toBe('Lejátszás')
  })

  it('says the audio is unavailable when it cannot load, and plays the next Recording normally', async () => {
    const w = await mountPage()
    await selectRow(w, 0)
    wavesurferState.instance!.emit('error', new Error('decode failed'))
    await settle()
    const notice = bar(w).find('[data-test="waveform-unavailable"]')
    expect(notice.attributes('role')).toBe('alert')
    expect(notice.text()).toBe('Ennek a felvételnek a hangja nem játszható le.')
    expect(bar(w).text()).toContain('Lesson 2')
    expect(bar(w).find('[data-test="waveform-play"]').exists()).toBe(false)

    await selectRow(w, 1)
    expect(bar(w).find('[data-test="waveform-unavailable"]').exists()).toBe(false)
    expect(bar(w).find('[data-test="waveform-play"]').exists()).toBe(true)
  })

  it('ignores a late error from the player of a Recording already left', async () => {
    const w = await mountPage()
    await selectRow(w, 0)
    const first = wavesurferState.instance!
    await selectRow(w, 1)

    // Destroying a player aborts its load, which wavesurfer reports as an error.
    first.emit('error', new Error('AbortError'))
    await settle()
    expect(bar(w).find('[data-test="waveform-unavailable"]').exists()).toBe(false)
  })

  describe('Szakasz (the loop section)', () => {
    async function readyBar() {
      const w = await mountPage()
      await selectRow(w, 0)
      wavesurferState.instance!.emit('ready', 40)
      await settle()
      return w
    }
    const loopToggle = (w: VueWrapper) => bar(w).find('[data-test="waveform-loop-toggle"]')
    function playingAt(at: number) {
      wavesurferState.instance!.isPlaying.mockReturnValue(true)
      wavesurferState.instance!.getCurrentTime.mockReturnValue(at)
    }

    it('marks a draggable section over the middle of the clip and repeats only that part', async () => {
      const w = await readyBar()
      expect(loopToggle(w).attributes('aria-pressed')).toBe('false')

      await loopToggle(w).trigger('click')
      expect(loopToggle(w).attributes('aria-pressed')).toBe('true')
      expect(wavesurferState.regions!.addRegion).toHaveBeenCalledWith(
        expect.objectContaining({ start: 10, end: 30, drag: true, resize: true }),
      )
      const section = wavesurferState.lastRegion!

      // Playback reaching the end of the section starts it again.
      playingAt(30.05)
      wavesurferState.regions!.emit('region-out', section)
      expect(section.play).toHaveBeenCalledTimes(1)
    })

    it('lets the playhead be moved out of the section without starting or pulling it back', async () => {
      const w = await readyBar()
      await loopToggle(w).trigger('click')
      const section = wavesurferState.lastRegion!
      const ws = wavesurferState.instance!

      // Clicking the waveform outside the section while paused…
      ws.getCurrentTime.mockReturnValue(35)
      wavesurferState.regions!.emit('region-out', section)
      // …and while playing, before it and far past it.
      playingAt(4)
      wavesurferState.regions!.emit('region-out', section)
      playingAt(36)
      wavesurferState.regions!.emit('region-out', section)
      expect(section.play).not.toHaveBeenCalled()
    })

    it('repeats a section that reaches the end of the clip', async () => {
      const w = await readyBar()
      await loopToggle(w).trigger('click')
      const section = wavesurferState.lastRegion!

      // A section ending with the clip is never left: playback finishes instead.
      wavesurferState.instance!.emit('finish')
      expect(section.play).toHaveBeenCalledTimes(1)
    })

    it('starts playback at the section when the playhead is outside it', async () => {
      const w = await readyBar()
      await loopToggle(w).trigger('click')
      const section = wavesurferState.lastRegion!

      await bar(w).find('[data-test="waveform-play"]').trigger('click')
      expect(section.play).toHaveBeenCalledTimes(1)
      expect(wavesurferState.instance!.playPause).not.toHaveBeenCalled()
    })

    it('when switched off, removes the section and plays through', async () => {
      const w = await readyBar()
      await loopToggle(w).trigger('click')
      const section = wavesurferState.lastRegion!

      await loopToggle(w).trigger('click')
      expect(loopToggle(w).attributes('aria-pressed')).toBe('false')
      expect(section.remove).toHaveBeenCalled()
      wavesurferState.regions!.emit('region-out', section)
      expect(section.play).not.toHaveBeenCalled()
    })

    it('starts off again for the next Recording', async () => {
      const w = await readyBar()
      await loopToggle(w).trigger('click')
      await selectRow(w, 1)
      expect(loopToggle(w).attributes('aria-pressed')).toBe('false')
    })
  })

  it('changes the waveform scale with the zoom control, starting fitted for each Recording', async () => {
    const w = await mountPage()
    await selectRow(w, 0)
    wavesurferState.instance!.emit('ready', 40)
    await settle()
    const zoom = () => w.findAllComponents({ name: 'USlider' }).find((c) => c.find('[data-test="waveform-zoom"]').exists())!
    expect(zoom().props('modelValue')).toBe(0)
    // Its focusable thumb carries the control's name (USlider would call it "Thumb").
    expect(bar(w).find('[role="slider"]').attributes('aria-label')).toBe('Nagyítás')

    zoom().vm.$emit('update:modelValue', 120)
    await settle()
    expect(wavesurferState.instance!.zoom).toHaveBeenCalledWith(120)

    await selectRow(w, 1)
    expect(zoom().props('modelValue')).toBe(0)
  })
})
