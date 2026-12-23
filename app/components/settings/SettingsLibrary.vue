<script setup lang="ts">
// Library section of Settings (pcsontos/issue-tracker#250, Paper "Section — Könyvtár"): the
// "Re-read tags at startup" switch. It saves at once and is stored on the server, which
// checks it at every full page load.
const { t } = useI18n()
const { trackSave } = useSettingsSaveStatus()

const enabled = ref(true)
// The switch is usable once its saved state is known.
const ready = ref(false)
const loadFailed = ref(false)
onMounted(async () => {
  try {
    enabled.value = (await $fetch<{ enabled: boolean }>('/api/settings/startup-reread')).enabled
    ready.value = true
  } catch {
    loadFailed.value = true
  }
})

let saving = false
async function save(next: boolean) {
  if (saving) return
  saving = true
  enabled.value = next
  const ok = await trackSave(async () => {
    await $fetch('/api/settings/startup-reread', { method: 'PUT', body: { enabled: next } })
    return true
  })
  if (!ok) enabled.value = !next
  saving = false
}
</script>

<template>
  <div class="flex items-center justify-between gap-6 rounded-2xl border border-default bg-default px-6 py-[18px]">
    <div class="flex flex-col gap-1">
      <span id="startup-reread-label" class="text-sm leading-[18px] font-semibold text-highlighted">
        {{ t('shell.settings.library.startupReread') }}
      </span>
      <span id="startup-reread-hint" class="text-[13px] leading-[18px] text-muted">
        {{ t('shell.settings.library.startupRereadHint') }}
      </span>
      <p v-if="loadFailed" role="alert" class="text-xs leading-4 text-error">{{ t('shell.settings.library.loadError') }}</p>
    </div>
    <USwitch
      :model-value="enabled"
      :disabled="!ready"
      aria-labelledby="startup-reread-label"
      aria-describedby="startup-reread-hint"
      @update:model-value="save"
    />
  </div>
</template>
