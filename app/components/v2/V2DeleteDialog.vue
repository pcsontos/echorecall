<script setup lang="ts">
// Delete confirmation (#135, Paper "Dialógusok" › "Megerősítés — felvételek törlése" and
// "Megerősítés — egy tétel törlése"): asked before Recordings are deleted. The page owns
// `open`, the texts and what confirm / cancel do; a dismiss (Escape, backdrop) is a cancel.
// The data-test names are the old ConfirmDialog's.
defineProps<{ open: boolean; title: string; message: string; confirmLabel: string }>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
const { t } = useI18n()

function onOpenChange(value: boolean) {
  if (!value) emit('cancel')
}
</script>

<template>
  <UModal
    :open="open"
    :title="title"
    :description="message"
    :ui="{ content: 'max-w-110 rounded-2xl' }"
    @update:open="onOpenChange"
  >
    <template #content>
      <div data-test="confirm-dialog" class="flex flex-col gap-6 p-7">
        <div class="flex gap-4">
          <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-error/10">
            <UIcon name="i-lucide-trash-2" class="size-4.5 text-error" />
          </span>
          <div class="flex flex-col gap-1.5">
            <h2 class="text-lg leading-[22px] font-bold tracking-[-0.015em] text-highlighted">{{ title }}</h2>
            <p class="text-sm leading-[21px] text-muted">{{ message }}</p>
          </div>
        </div>
        <div class="flex justify-end gap-2">
          <UButton data-test="confirm-cancel" color="neutral" variant="outline" size="lg" @click="emit('cancel')">
            {{ t('shell.library.delete.cancel') }}
          </UButton>
          <UButton data-test="confirm-ok" color="error" size="lg" @click="emit('confirm')">
            {{ confirmLabel }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
