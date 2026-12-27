<script setup lang="ts">
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/plugins/regions'
import type { Region } from 'wavesurfer.js/plugins/regions'

// Library player bar (#137, Paper "Könyvtár — Desktop" › Player bar): the dark bar under
// the table and the inspector that plays the active Recording. wavesurfer.js owns a <canvas>
// and WebAudio, so the instance is built on mount, torn down on unmount and rebuilt when
// `src` changes; it is mocked in component tests.
const props = defineProps<{ src: string; title: string }>()

const { t } = useI18n()

const waveformEl = ref<HTMLElement | null>(null)
const ready = ref(false)
const playing = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const unavailable = ref(false)
// Szakasz: while on, a section of the clip (draggable and resizable) repeats on its own.
const sectionOn = ref(false)
// Pixels per second of audio; 0 fits the whole clip into the bar.
const zoom = ref(0)

// `m:ss`, with 0:00 for the start (formatDuration leaves an unknown length empty instead).
function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
const time = computed(() => `${clock(currentTime.value)} / ${clock(duration.value)}`)

// How far past the section's end one step of playback can carry the playhead (wavesurfer
// reports the time a few times a second); a jump further than this is the user moving it.
const RUN_OUT_S = 0.5

let ws: WaveSurfer | null = null
let regions: RegionsPlugin | null = null
let section: Region | null = null
// Where a zoomed waveform is scrolled to.
let scrollLeft = 0

function teardown() {
  ws?.destroy()
  ws = null
  regions = null
  section = null
}

function build(src: string) {
  if (ws) teardown()
  ready.value = false
  playing.value = false
  currentTime.value = 0
  duration.value = 0
  unavailable.value = false
  sectionOn.value = false
  zoom.value = 0
  scrollLeft = 0
  const container = waveformEl.value
  if (!container) return
  // The canvas cannot read CSS variables: take the theme's accent as a colour value.
  const accent = getComputedStyle(container).getPropertyValue('--er-accent').trim() || '#f2552c'
  const instance = WaveSurfer.create({
    container,
    height: 44,
    barWidth: 2,
    barGap: 3,
    barRadius: 2,
    // Scaled to the loudest peak, so a quiet Recording still fills the bar (as in Paper).
    normalize: true,
    waveColor: 'rgb(255 255 255 / 32%)',
    progressColor: accent,
    cursorColor: '#ffffff',
    cursorWidth: 2,
  })
  const regionsPlugin = instance.registerPlugin(RegionsPlugin.create())
  // Playback running past the end of the section replays it from its start. `region-out`
  // also fires when the playhead is moved out of the section (a click on the waveform, paused
  // or not), and that must neither start playback nor pull the playhead back: only a playing
  // player just past the section's end is repeated. `play()` without a stop-at-end:
  // `play(true)` would make wavesurfer pause at the end right after the restart, as
  // `region-out` fires once the playhead is already past it.
  regionsPlugin.on('region-out', (region: Region) => {
    if (!sectionOn.value || region !== section || !instance.isPlaying()) return
    const past = instance.getCurrentTime() - region.end
    if (past >= 0 && past < RUN_OUT_S) region.play()
  })
  instance.on('ready', (length: number) => {
    ready.value = true
    duration.value = length
  })
  instance.on('play', () => {
    playing.value = true
  })
  instance.on('pause', () => {
    playing.value = false
  })
  instance.on('finish', () => {
    playing.value = false
    // A section that ends with the clip is never left, so it is repeated from here.
    if (sectionOn.value && section) void section.play()
  })
  instance.on('timeupdate', (at: number) => {
    currentTime.value = at
  })
  instance.on('scroll', (_start, _end, left) => {
    if (container.isConnected) scrollLeft = left
  })
  instance.on('error', () => {
    // Destroying a player aborts its load, which wavesurfer reports as an error on the
    // destroyed instance: only the current player may mark the audio unavailable.
    if (instance !== ws) return
    unavailable.value = true
    playing.value = false
  })
  // Load failures arrive through `error` above.
  instance.load(src).catch(() => {})
  ws = instance
  regions = regionsPlugin
}

function togglePlay() {
  // With Szakasz on, playback starting outside the section starts at the section instead.
  if (section && !playing.value && (currentTime.value < section.start || currentTime.value >= section.end)) {
    void section.play()
    return
  }
  void ws?.playPause()
}

function onZoom(value: number | undefined) {
  zoom.value = value ?? 0
  if (ready.value) ws?.zoom(zoom.value)
}

// USlider names its focusable thumb "Thumb" and offers no prop for it: give it the control's
// name, again whenever the slider is rendered anew or the language changes.
const zoomControl = ref<HTMLElement | null>(null)
watch(
  [zoomControl, () => t('shell.library.player.zoom')],
  ([el, label]) => el?.querySelector('[role="slider"]')?.setAttribute('aria-label', label),
  { flush: 'post' },
)

function toggleSection() {
  if (!ws || !regions) return
  if (sectionOn.value) {
    section?.remove()
    section = null
    sectionOn.value = false
    return
  }
  const length = duration.value || ws.getDuration()
  section = regions.addRegion({
    start: length * 0.25,
    end: length * 0.75,
    drag: true,
    resize: true,
    // A region is a DOM element, so unlike the canvas it can take the theme variable.
    color: 'color-mix(in srgb, var(--er-accent) 18%, transparent)',
  })
  sectionOn.value = true
}

onMounted(() => build(props.src))
watch(() => props.src, (src) => build(src))
onBeforeUnmount(teardown)
// The page is kept alive while another one is shown (pcsontos/issue-tracker#260): the player
// stays, at the same position, but falls silent.
onDeactivated(() => ws?.pause())
// The waveform scrolls in a shadow root, which the page's own scroll restoring does not see.
onActivated(() => {
  if (scrollLeft) ws?.setScroll(scrollLeft)
})
const loopHintOpen = useOpenState()
</script>

<template>
  <section
    data-test="waveform-player"
    :aria-label="t('shell.library.player.label')"
    class="flex h-[88px] shrink-0 items-center gap-5 bg-(--ui-color-neutral-900) pr-7 pl-8 text-white dark:border-t dark:border-default dark:bg-(--ui-color-neutral-950)"
  >
    <UButton
      v-if="!unavailable"
      data-test="waveform-play"
      color="primary"
      :icon="playing ? 'i-lucide-pause' : 'i-lucide-play'"
      :disabled="!ready"
      :aria-label="playing ? t('shell.library.player.pause') : t('shell.library.player.play')"
      class="size-11 shrink-0 justify-center rounded-full text-white disabled:bg-primary"
      :ui="{ leadingIcon: 'size-4' }"
      @click="togglePlay"
    />
    <div class="flex w-[200px] shrink-0 flex-col gap-1">
      <p data-test="player-title" class="truncate text-sm leading-[18px] font-semibold text-white">{{ title }}</p>
      <p data-test="player-time" class="font-mono text-xs text-white/60 tabular-nums">{{ time }}</p>
    </div>
    <!-- v-show, not v-if: the next Recording's player is built into this element at once. -->
    <div v-show="!unavailable" ref="waveformEl" data-test="waveform-canvas" class="h-11 w-[620px] min-w-0 shrink" />
    <p v-if="unavailable" data-test="waveform-unavailable" role="alert" class="w-[620px] min-w-0 shrink text-sm text-white/60">
      {{ t('shell.library.player.unavailable') }}
    </p>
    <div class="flex-1" />
    <template v-if="!unavailable">
      <UTooltip v-model:open="loopHintOpen" :text="t('shell.library.player.loopHint')">
        <UButton
          data-test="waveform-loop-toggle"
          color="neutral"
          variant="ghost"
          icon="i-lucide-repeat-2"
          :disabled="!ready"
          :aria-pressed="sectionOn"
          class="h-8 gap-1.5 rounded-full px-2.5 text-sm font-semibold"
          :class="sectionOn
            ? 'bg-[color-mix(in_srgb,var(--er-accent)_18%,transparent)] text-(--er-accent) hover:bg-[color-mix(in_srgb,var(--er-accent)_26%,transparent)]'
            : 'text-white/60 hover:bg-white/10 hover:text-white'"
          :ui="{ leadingIcon: 'size-3.5' }"
          @click="toggleSection"
        >
          {{ t('shell.library.player.loop') }}
        </UButton>
      </UTooltip>
      <div ref="zoomControl" class="flex shrink-0 items-center gap-2">
        <UIcon name="i-lucide-zoom-in" class="size-3.5 shrink-0 text-white/60" aria-hidden="true" />
        <USlider
          data-test="waveform-zoom"
          :model-value="zoom"
          :min="0"
          :max="200"
          :step="10"
          size="xs"
          :disabled="!ready"
          :aria-label="t('shell.library.player.zoom')"
          class="w-16"
          :ui="{ track: 'bg-white/20', range: 'bg-white', thumb: 'size-2.5 bg-white ring-white' }"
          @update:model-value="onZoom"
        />
      </div>
    </template>
  </section>
</template>
