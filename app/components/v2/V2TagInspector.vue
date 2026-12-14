<script setup lang="ts">
import type { Metadata } from '#core/client'
import type { LibraryItem } from '../../composables/useLibrary'
import { recordingTitle } from '../../utils/recordingTitle'
import { splitFilename } from '../../utils/splitFilename'

// v2 Tags inspector (#132, Paper "Könyvtár" › Inspector), read-only for now: the active
// Recording's title, filename + extension, its Tags and the source text. ↑/↓ in the
// header move to the previous/next Recording (the page resolves them across pages).
// Editing, the edited-field markers and Save come with #133.
const props = defineProps<{ item: LibraryItem | null; hasPrev: boolean; hasNext: boolean }>()
const emit = defineEmits<{ prev: []; next: [] }>()

const { t } = useI18n()

// The filename split into its base and the extension shown dimmed beside it.
const filenameParts = computed(() => splitFilename(props.item?.filename ?? ''))

/**
 * One Tags field in the inspector: the Metadata it shows, its id (the label's i18n key
 * under `library.inspector.fields` and the `field-<id>` data-test), and Paper's layout
 * extras (a wider flex share, a mono font).
 */
interface InspectorField {
  metaKey: keyof Metadata
  id: string
  grow?: string
  mono?: boolean
}
/** Paper's field layout: one field per row, or two side by side (Album wider than Date). */
const FIELD_ROWS: InspectorField[][] = [
  [{ metaKey: 'title', id: 'title' }],
  [{ metaKey: 'artist', id: 'artist' }, { metaKey: 'genre', id: 'genre' }],
  [{ metaKey: 'album', id: 'album', grow: 'grow-[1.4]' }, { metaKey: 'recordedAt', id: 'date', mono: true }],
  [{ metaKey: 'comment', id: 'comment' }],
]

/** A Tags field's value as text ('' when the Recording has none). */
function fieldText(key: keyof Metadata): string {
  const v = props.item?.metadata?.[key]
  return v == null ? '' : String(v)
}
</script>

<template>
  <aside
    data-test="tag-inspector"
    :aria-label="t('shell.library.inspector.title')"
    class="flex w-[400px] shrink-0 flex-col border-l border-default bg-default"
  >
    <header class="flex flex-col gap-3.5 border-b border-default px-6 pt-7 pb-5">
      <div class="flex items-center justify-between">
        <p class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">
          {{ t('shell.library.inspector.title') }}
        </p>
        <div class="flex gap-1">
          <UButton
            data-test="tags-prev"
            color="neutral"
            variant="outline"
            size="xs"
            icon="i-lucide-chevron-up"
            class="size-7 justify-center"
            :aria-label="t('library.tags.prev')"
            :disabled="!hasPrev"
            @click="emit('prev')"
          />
          <UButton
            data-test="tags-next"
            color="neutral"
            variant="outline"
            size="xs"
            icon="i-lucide-chevron-down"
            class="size-7 justify-center"
            :aria-label="t('library.tags.next')"
            :disabled="!hasNext"
            @click="emit('next')"
          />
        </div>
      </div>
      <template v-if="item">
        <h2 data-test="inspector-title" class="text-lg leading-[26px] font-bold tracking-[-0.02em] text-highlighted">
          {{ recordingTitle(item) }}
        </h2>
        <p data-test="inspector-filename" class="flex items-center gap-2 font-mono text-xs">
          <span class="truncate text-muted">{{ filenameParts.base }}</span>
          <span data-test="filename-ext" class="text-dimmed">{{ filenameParts.ext }}</span>
        </p>
      </template>
    </header>

    <div v-if="item" data-test="inspector-fields" class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
      <div v-for="(fields, i) in FIELD_ROWS" :key="i" class="flex gap-2.5">
        <UFormField
          v-for="f in fields"
          :key="f.id"
          :label="t(`library.inspector.fields.${f.id}`)"
          :class="f.grow ?? 'grow'"
          class="basis-0"
          :ui="{ label: 'text-sm font-medium text-muted' }"
        >
          <UInput
            :data-test="`field-${f.id}`"
            :model-value="fieldText(f.metaKey)"
            readonly
            size="lg"
            class="w-full"
            :ui="{ base: f.mono ? 'font-mono text-sm' : 'text-sm' }"
          />
        </UFormField>
      </div>

      <section class="flex flex-col gap-1.5 rounded-md bg-muted p-3.5">
        <h3 class="text-xs font-semibold tracking-[0.06em] text-muted uppercase">
          {{ t('shell.library.inspector.sourceText') }}
        </h3>
        <p data-test="source-text" class="text-sm leading-[21px] whitespace-pre-line text-highlighted">{{ item.text }}</p>
      </section>
    </div>
    <UEmpty
      v-else
      data-test="tags-empty"
      variant="naked"
      icon="i-lucide-tags"
      :description="t('shell.library.inspector.empty')"
      class="px-6 py-10"
    />
  </aside>
</template>
