<script setup lang="ts" generic="T extends string">
import type { Ref } from 'vue'
import { moveArrayElement, useSortable } from '@vueuse/integrations/useSortable'

// v2 Visible fields dialog (#121 for the Generate Tags section, Paper "Dialógusok" ›
// Látható mezők (Generálás); generalised in #133 for the Library inspector, › Látható mezők
// (Címkeszerkesztő); #134 for the Library columns, › Oszlopok beállítása (Könyvtár)). Edits
// a local working copy of a field set: a switch per field, reorder by dragging the handle or
// Alt+↑ / Alt+↓ on it. The last visible field cannot be switched off, nor can a `locked` one
// (the Library's Title column), which shows `lockedLabel` in place of its switch but still
// moves. Only Apply commits (the page persists it); Cancel, ✕ and Escape discard;
// "Restore defaults" refills the working copy from `defaults`.
interface FieldPref {
  id: T
  visible: boolean
}
const props = defineProps<{
  fields: FieldPref[]
  /** The "Restore defaults" field set: every field, visible, in the canonical order. */
  defaults: () => FieldPref[]
  /** A field's label. */
  label: (id: T) => string
  title: string
  description: string
  /** data-test prefix of a field row's parts: `<prefix>-row-<id>`, `-grip-`, `-toggle-`. */
  fieldTestPrefix: string
  /** data-test prefix of the dialog itself: `<prefix>-dialog` (the list), `-close`, `-reset`, `-cancel`, `-apply`. */
  dialogTestPrefix: string
  /** Fields that are always visible: no switch, `lockedLabel` in its place. */
  locked?: T[]
  lockedLabel?: string
}>()
const emit = defineEmits<{ apply: [FieldPref[]] }>()
const open = defineModel<boolean>('open', { required: true })
const { t } = useI18n()

const clone = (fields: readonly FieldPref[]) => fields.map((f) => ({ ...f }))
const working = ref(clone(props.fields)) as Ref<FieldPref[]>
watch(open, (isOpen) => {
  if (isOpen) working.value = clone(props.fields)
})

const visibleCount = computed(() => working.value.filter((f) => f.visible).length)

function toggle(index: number, visible: boolean) {
  if (!visible && visibleCount.value <= 1) return
  working.value = working.value.map((f, i) => (i === index ? { ...f, visible } : f))
}

const list = ref<HTMLElement | null>(null)
useSortable(list, working, {
  animation: 150,
  handle: '.field-drag-handle',
  watchElement: true,
  onUpdate: (e) => {
    const { oldIndex, newIndex } = e
    if (oldIndex === undefined || newIndex === undefined) return
    moveArrayElement(working, oldIndex, newIndex, e)
  },
})

const announcement = ref('')
async function move(index: number, delta: -1 | 1) {
  const target = index + delta
  if (target < 0 || target >= working.value.length) return
  const next = [...working.value]
  const [moved] = next.splice(index, 1)
  next.splice(target, 0, moved!)
  working.value = next
  announcement.value = t('shell.generate.fields.moved', { field: props.label(moved!.id), position: target + 1, total: next.length })
  await nextTick()
  list.value?.querySelectorAll<HTMLElement>('.field-drag-handle')[target]?.focus()
}

function restoreDefaults() {
  working.value = props.defaults()
}
function apply() {
  emit('apply', clone(working.value))
  open.value = false
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="title"
    :description="description"
    :ui="{
      content: 'max-w-110 divide-y-0 rounded-2xl',
      header: 'px-7 pt-6 pb-4 sm:px-7',
      title: 'text-lg leading-5.5 font-bold tracking-[-0.015em]',
      description: 'text-[13px]',
      close: 'top-6 end-6',
      body: 'px-4 pt-0 pb-3 sm:px-4 sm:pt-0 sm:pb-3',
      footer: 'gap-2 border-t border-default px-7 pt-4 pb-6 sm:px-7',
    }"
  >
    <template #close>
      <UButton
        :data-test="`${dialogTestPrefix}-close`"
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-lucide-x"
        :aria-label="t('shell.generate.fields.close')"
        class="text-muted"
        @click="open = false"
      />
    </template>

    <template #body>
      <ol ref="list" :data-test="`${dialogTestPrefix}-dialog`" class="flex flex-col">
        <li
          v-for="(field, index) in working"
          :key="field.id"
          :data-test="`${fieldTestPrefix}-row-${field.id}`"
          class="flex h-11 items-center gap-3 rounded-[6px] bg-default px-3"
        >
          <UButton
            :data-test="`${fieldTestPrefix}-grip-${field.id}`"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-grip-vertical"
            class="field-drag-handle -mx-1.5 cursor-grab text-dimmed"
            :aria-label="t('shell.generate.fields.handle', { field: props.label(field.id), position: index + 1, total: working.length })"
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            @keydown.alt.up.prevent="move(index, -1)"
            @keydown.alt.down.prevent="move(index, 1)"
          />
          <span :id="`${fieldTestPrefix}-label-${field.id}`" class="flex-1 text-sm font-medium" :class="field.visible ? 'text-highlighted' : 'text-muted'">
            {{ props.label(field.id) }}
          </span>
          <span v-if="locked?.includes(field.id)" class="text-xs text-muted">{{ lockedLabel }}</span>
          <USwitch
            v-else
            :data-test="`${fieldTestPrefix}-toggle-${field.id}`"
            :model-value="field.visible"
            :disabled="field.visible && visibleCount <= 1"
            :aria-labelledby="`${fieldTestPrefix}-label-${field.id}`"
            color="neutral"
            @update:model-value="(v: boolean) => toggle(index, v)"
          />
        </li>
      </ol>
      <p :data-test="`${fieldTestPrefix}-announcement`" role="status" aria-live="polite" class="sr-only">{{ announcement }}</p>
    </template>

    <template #footer>
      <UButton
        :data-test="`${dialogTestPrefix}-reset`"
        color="neutral"
        variant="link"
        class="me-auto px-0 text-[13px] font-medium text-muted"
        @click="restoreDefaults"
      >
        {{ t('shell.generate.fields.reset') }}
      </UButton>
      <UButton :data-test="`${dialogTestPrefix}-cancel`" color="neutral" variant="outline" class="h-10 rounded-[10px] px-4" @click="open = false">
        {{ t('generate.metadataFields.cancel') }}
      </UButton>
      <UButton :data-test="`${dialogTestPrefix}-apply`" color="neutral" variant="solid" class="h-10 rounded-[10px] px-4 font-semibold" @click="apply">
        {{ t('generate.metadataFields.apply') }}
      </UButton>
    </template>
  </UModal>
</template>
