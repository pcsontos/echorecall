<script setup lang="ts">
import { moveArrayElement, useSortable } from '@vueuse/integrations/useSortable'
import { defaultMetadataFields, type MetadataFieldPref } from '../../composables/useViewPreferences'

// v2 Visible fields dialog for the Tags section (#121, Paper "Dialógusok" › Látható
// mezők (Generálás)). Edits a local working copy of the field set: a switch per field,
// reorder by dragging the handle or Alt+↑ / Alt+↓ on it. The last visible field cannot
// be switched off. Only Apply commits (the page persists it); Cancel, ✕ and Escape
// discard; "Restore defaults" refills the working copy with every field, in order.
const props = defineProps<{ fields: MetadataFieldPref[] }>()
const emit = defineEmits<{ apply: [MetadataFieldPref[]] }>()
const open = defineModel<boolean>('open', { required: true })
const { t } = useI18n()

const clone = (fields: readonly MetadataFieldPref[]) => fields.map((f) => ({ ...f }))
const working = ref<MetadataFieldPref[]>(clone(props.fields))
watch(open, (isOpen) => {
  if (isOpen) working.value = clone(props.fields)
})

const visibleCount = computed(() => working.value.filter((f) => f.visible).length)
const label = (id: string) => t(`generate.metadata.${id}`)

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
  announcement.value = t('shell.generate.fields.moved', { field: label(moved!.id), position: target + 1, total: next.length })
  await nextTick()
  list.value?.querySelectorAll<HTMLElement>('.field-drag-handle')[target]?.focus()
}

function restoreDefaults() {
  working.value = defaultMetadataFields()
}
function apply() {
  emit('apply', clone(working.value))
  open.value = false
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('shell.generate.fields.title')"
    :description="t('shell.generate.fields.description')"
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
        data-test="metadata-fields-close"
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
      <ol ref="list" data-test="metadata-fields-dialog" class="flex flex-col">
        <li
          v-for="(field, index) in working"
          :key="field.id"
          :data-test="`mfield-row-${field.id}`"
          class="flex h-11 items-center gap-3 rounded-[6px] bg-default px-3"
        >
          <UButton
            :data-test="`mfield-grip-${field.id}`"
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-grip-vertical"
            class="field-drag-handle -mx-1.5 cursor-grab text-dimmed"
            :aria-label="t('shell.generate.fields.handle', { field: label(field.id), position: index + 1, total: working.length })"
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            @keydown.alt.up.prevent="move(index, -1)"
            @keydown.alt.down.prevent="move(index, 1)"
          />
          <span :id="`mfield-label-${field.id}`" class="flex-1 text-sm font-medium" :class="field.visible ? 'text-highlighted' : 'text-muted'">
            {{ label(field.id) }}
          </span>
          <USwitch
            :data-test="`mfield-toggle-${field.id}`"
            :model-value="field.visible"
            :disabled="field.visible && visibleCount <= 1"
            :aria-labelledby="`mfield-label-${field.id}`"
            color="neutral"
            @update:model-value="(v: boolean) => toggle(index, v)"
          />
        </li>
      </ol>
      <p data-test="mfield-announcement" role="status" aria-live="polite" class="sr-only">{{ announcement }}</p>
    </template>

    <template #footer>
      <UButton
        data-test="metadata-fields-reset"
        color="neutral"
        variant="link"
        class="me-auto px-0 text-[13px] font-medium text-muted"
        @click="restoreDefaults"
      >
        {{ t('shell.generate.fields.reset') }}
      </UButton>
      <UButton data-test="metadata-fields-cancel" color="neutral" variant="outline" class="h-10 rounded-[10px] px-4" @click="open = false">
        {{ t('generate.metadataFields.cancel') }}
      </UButton>
      <UButton data-test="metadata-fields-apply" color="neutral" variant="solid" class="h-10 rounded-[10px] px-4 font-semibold" @click="apply">
        {{ t('generate.metadataFields.apply') }}
      </UButton>
    </template>
  </UModal>
</template>
