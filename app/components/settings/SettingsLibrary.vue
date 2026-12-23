<script setup lang="ts">
// Library section of Settings (pcsontos/issue-tracker#250, Paper "Section — Könyvtár"): the
// "Re-read tags at startup" switch. It saves at once and is stored on the server, which
// checks it at every full page load.
const { t } = useI18n()
const { track } = useSettingsSaveStatus()

const enabled = ref(true)
let saved = true
// The switch is usable once its saved state is known.
const ready = ref(false)
const loadFailed = ref(false)
onMounted(async () => {
  try {
    saved = (await $fetch<{ enabled: boolean }>('/api/settings/startup-reread')).enabled
    enabled.value = saved
    ready.value = true
  } catch {
    loadFailed.value = true
  }
})

// One save at a time, in the order of the changes. A change that fails to save is put back,
// unless a newer one is waiting; the indicator shows the failure.
let last = Promise.resolve()
function save(next: boolean) {
  enabled.value = next
  last = last.then(async () => {
    try {
      await track(() => $fetch('/api/settings/startup-reread', { method: 'PUT', body: { enabled: next } }))
      saved = next
    } catch {
      if (enabled.value === next) enabled.value = saved
    }
  })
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
