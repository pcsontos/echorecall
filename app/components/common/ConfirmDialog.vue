<script setup lang="ts">
// Confirmation dialog of the screens (Paper "Dialógusok" › "Megerősítés — sor cseréje
// (Generálás)", "Megerősítés — felvételek törlése" and "Megerősítés — egy tétel törlése"):
// an icon in a round badge, a title, a message, Cancel and the confirm button. `tone="error"`
// marks a destructive action (red badge and confirm). The page owns `open`, the texts and what
// confirm / cancel do; a dismiss (Escape, backdrop) is a cancel. Its z-index keeps it above an open
// popover, whichever of the two came to <body> later.
withDefaults(
  defineProps<{
    open: boolean
    title: string
    message: string
    confirmLabel: string
    cancelLabel: string
    icon: string
    tone?: 'neutral' | 'error'
  }>(),
  { tone: 'neutral' },
)
const emit = defineEmits<{ confirm: []; cancel: [] }>()

function onOpenChange(value: boolean) {
  if (!value) emit('cancel')
}
</script>

<template>
  <UModal
    :open="open"
    :title="title"
    :description="message"
    :ui="{ overlay: 'z-50', content: 'z-50 max-w-110 rounded-2xl' }"
    @update:open="onOpenChange"
  >
    <template #content>
      <div data-test="confirm-dialog" class="flex flex-col gap-6 p-7">
        <div class="flex gap-4">
          <span
            class="flex size-10 shrink-0 items-center justify-center rounded-full"
            :class="tone === 'error' ? 'bg-error/10' : 'bg-elevated'"
          >
            <UIcon :name="icon" class="size-4.5" :class="tone === 'error' ? 'text-error' : 'text-highlighted'" />
          </span>
          <div class="flex flex-col gap-1.5">
            <h2 class="text-lg leading-[22px] font-bold tracking-[-0.015em] text-highlighted">{{ title }}</h2>
            <p class="text-sm leading-[21px] text-muted">{{ message }}</p>
          </div>
        </div>
        <div class="flex justify-end gap-2">
          <UButton data-test="confirm-cancel" color="neutral" variant="outline" size="lg" @click="emit('cancel')">
            {{ cancelLabel }}
          </UButton>
          <UButton data-test="confirm-ok" :color="tone" size="lg" @click="emit('confirm')">
            {{ confirmLabel }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
