<script setup lang="ts">
import type { Metadata } from '#core/client'
import type { LibraryItem } from '../../composables/useLibrary'

// v2 Tags inspector (#132, Paper "Könyvtár" › Inspector), read-only for now: the active
// Recording's title, filename + extension, its Tags and the source text. ↑/↓ in the
// header move to the previous/next Recording (the page resolves them across pages).
// Editing, the edited-field markers and Save come with #133.
const props = defineProps<{ item: LibraryItem | null; hasPrev: boolean; hasNext: boolean }>()
const emit = defineEmits<{ prev: []; next: [] }>()

const { t } = useI18n()

// The filename split into its base and the extension shown dimmed beside it.
const filenameParts = computed(() => {
  const filename = props.item?.filename ?? ''
  const dot = filename.lastIndexOf('.')
  return dot > 0 ? { base: filename.slice(0, dot), ext: filename.slice(dot) } : { base: filename, ext: '' }
})

/** The fields in Paper's layout: one per row, or two side by side (the first wider for Album). */
const FIELD_ROWS: { key: keyof Metadata; label: string; grow?: string; mono?: boolean }[][] = [
  [{ key: 'title', label: 'title' }],
  [{ key: 'artist', label: 'artist' }, { key: 'genre', label: 'genre' }],
  [{ key: 'album', label: 'album', grow: 'grow-[1.4]' }, { key: 'recordedAt', label: 'date', mono: true }],
  [{ key: 'comment', label: 'comment' }],
]

function value(key: keyof Metadata): string {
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
          {{ item.metadata?.title || item.filename }}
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
          :key="f.key"
          :label="t(`library.inspector.fields.${f.label}`)"
          :class="f.grow ?? 'grow'"
          class="basis-0"
          :ui="{ label: 'text-sm font-medium text-muted' }"
        >
          <UInput
            :data-test="`field-${f.label}`"
            :model-value="value(f.key)"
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
    <p v-else data-test="tags-empty" class="px-6 py-5 text-sm text-muted">
      {{ t('library.inspector.empty') }}
    </p>
  </aside>
</template>
