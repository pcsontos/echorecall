<script setup lang="ts">
import type { LibraryItem } from '../../composables/useLibrary'
import { formatDuration } from '../../utils/formatDuration'

// v2 "Recently generated" (#124, Paper "Generálás" › Recent): the last Recordings of the
// Library, newest first, each as a row with a round play button, the file name, its
// length and when it was made; "Open in Library →" leads to the full Library. Until the
// first read settles (`loaded`), neither the list nor the empty state shows; a read that
// `failed` with nothing to show says so instead of passing for an empty Library.
const props = defineProps<{ recordings: LibraryItem[]; loaded: boolean; failed: boolean }>()
const { t } = useI18n()
const titleId = useId()

// When a Recording was made, in local time (Paper: "ma, 14:02"): the time alone for
// today, otherwise the date the way the Tags show it plus the time. The list is read on
// the client only, so the server's time zone never reaches this.
const pad = (n: number) => String(n).padStart(2, '0')
function createdLabel(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`
  const now = new Date()
  const sameDay = at.getFullYear() === now.getFullYear()
    && at.getMonth() === now.getMonth()
    && at.getDate() === now.getDate()
  if (sameDay) return t('shell.generate.recent.today', { time })
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${time}`
}

// Inline play: one shared, control-less <audio> for the whole section, so starting a
// Recording stops whichever was playing (only one ever sounds). `playingId` drives the
// play/pause icon; it clears when the Recording ends, fails to load or is paused, here or
// from outside (media keys, OS controls).
const audio = ref<HTMLAudioElement | null>(null)
const src = ref<string | undefined>()
const playingId = ref<string | null>(null)

async function toggle(rec: LibraryItem) {
  const el = audio.value
  if (!el) return
  if (playingId.value === rec.id) {
    el.pause()
    playingId.value = null
    return
  }
  el.pause()
  src.value = rec.audioUrl
  playingId.value = rec.id
  await nextTick()
  try {
    await el.play()
  } catch {
    // Autoplay refused or the file is gone: show the row as stopped again.
    if (playingId.value === rec.id) playingId.value = null
  }
}

function onPlaybackStopped() {
  playingId.value = null
}

// Switching Recordings pauses the element first, and that `pause` event arrives after the
// new play() has started: only a player still paused when the event lands has stopped.
function onPause() {
  if (audio.value?.paused) onPlaybackStopped()
}

// A run's reload can push the playing Recording out of the list: stop it, or it would play
// on with no row left to stop it from.
watch(
  () => props.recordings.map((r) => r.id),
  (ids) => {
    if (playingId.value !== null && !ids.includes(playingId.value)) {
      audio.value?.pause()
      onPlaybackStopped()
    }
  },
)

// Leaving the page must silence the player at once.
onBeforeUnmount(() => audio.value?.pause())
</script>

<template>
  <section
    data-test="recent-section"
    :aria-labelledby="titleId"
    class="flex flex-col gap-2.5 border-t border-default pt-2"
  >
    <div class="flex items-center justify-between pt-3.5">
      <h2 :id="titleId" class="text-base leading-[18px] font-semibold text-highlighted">
        {{ t('shell.generate.recent.title') }}
      </h2>
      <ULink
        to="/library"
        data-test="recent-open-library"
        class="text-sm leading-4 font-medium text-muted hover:text-highlighted"
      >
        {{ t('shell.generate.recent.openLibrary') }} →
      </ULink>
    </div>

    <!-- The shared player: no controls of its own, the row buttons drive it. Native, as
         @nuxt/ui has no audio component, and AudioPlayer always renders its own controls. -->
    <audio
      ref="audio"
      :src="src"
      preload="none"
      class="hidden"
      @ended="onPlaybackStopped"
      @error="onPlaybackStopped"
      @pause="onPause"
    />
    <ul v-if="recordings.length > 0" class="flex flex-col">
      <li
        v-for="rec in recordings"
        :key="rec.id"
        data-test="recent-row"
        class="flex h-11 shrink-0 items-center gap-3.5"
      >
        <UButton
          data-test="recent-play"
          color="neutral"
          variant="solid"
          square
          :icon="playingId === rec.id ? 'i-lucide-pause' : 'i-lucide-play'"
          :aria-label="t(playingId === rec.id ? 'shell.generate.recent.pause' : 'shell.generate.recent.play', { name: rec.filename })"
          class="size-8 shrink-0 justify-center rounded-full"
          :ui="{ leadingIcon: 'size-3' }"
          @click="toggle(rec)"
        />
        <span data-test="recent-filename" class="min-w-0 flex-1 truncate font-mono text-sm text-highlighted">{{ rec.filename }}</span>
        <span data-test="recent-duration" class="w-16 shrink-0 text-right font-mono text-xs text-muted">{{ formatDuration(rec.audioProperties?.duration) }}</span>
        <span data-test="recent-created" class="w-32 shrink-0 text-right text-sm leading-4 text-muted">{{ createdLabel(rec.createdAt) }}</span>
      </li>
    </ul>
    <p v-else-if="failed" data-test="recent-error" role="alert" class="py-3 text-sm text-error">
      {{ t('shell.generate.recent.loadError') }}
    </p>
    <p v-else-if="loaded" data-test="recent-empty" class="py-3 text-sm text-muted">
      {{ t('shell.generate.recent.empty') }}
    </p>
  </section>
</template>
