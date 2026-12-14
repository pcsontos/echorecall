<script setup lang="ts">
// Replace queue dialog (#125, Paper "Dialógusok" › "Megerősítés — sor cseréje (Generálás)"):
// asked before a loaded queue file replaces a non-empty Queue. The page owns `open` and
// decides what confirm / cancel do; a dismiss (Escape, backdrop, ✕) is a cancel. The
// data-test names are the old ConfirmDialog's, so the replace tests port unchanged.
defineProps<{ open: boolean; count: number }>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
const { t } = useI18n()

function onOpenChange(value: boolean) {
  if (!value) emit('cancel')
}
</script>

<template>
  <UModal
    :open="open"
    :title="t('shell.generate.replaceQueue.title')"
    :description="t('shell.generate.replaceQueue.message', count)"
    :ui="{ content: 'max-w-110 rounded-2xl' }"
    @update:open="onOpenChange"
  >
    <template #content>
      <div data-test="confirm-dialog" class="flex flex-col gap-6 p-7">
        <div class="flex gap-4">
          <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-elevated">
            <UIcon name="i-lucide-repeat" class="size-4.5 text-highlighted" />
          </span>
          <div class="flex flex-col gap-1.5">
            <h2 class="text-lg leading-[22px] font-bold tracking-[-0.015em] text-highlighted">
              {{ t('shell.generate.replaceQueue.title') }}
            </h2>
            <p class="text-sm leading-[21px] text-muted">{{ t('shell.generate.replaceQueue.message', count) }}</p>
          </div>
        </div>
        <div class="flex justify-end gap-2">
          <UButton data-test="confirm-cancel" color="neutral" variant="outline" size="lg" @click="emit('cancel')">
            {{ t('shell.generate.replaceQueue.cancel') }}
          </UButton>
          <UButton data-test="confirm-ok" color="neutral" size="lg" @click="emit('confirm')">
            {{ t('shell.generate.replaceQueue.confirm') }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>
