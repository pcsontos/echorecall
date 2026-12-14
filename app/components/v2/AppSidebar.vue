<script setup lang="ts">
// v2 app shell sidebar (#114): the single navigation and Settings entry point of
// the redesign. Library points at the v2 Library (#132); Settings opens the current
// modal until /v2/settings exists (#117). Below `lg` it collapses to icons only.
const { t } = useI18n()
const route = useRoute()
const version = useAppVersion()
const { open: settingsOpen } = useSettingsModal()
const { state: gatewayState } = useGatewayStatus()

// Recording count for the Library item; a missing count is simply not shown.
const { data: libraryTotal } = await useFetch('/api/generations', {
  query: { pageSize: 1 },
  transform: (res: { total?: number }) => (typeof res?.total === 'number' ? res.total : null),
  server: false,
  default: () => null,
})

const nav = computed(() => [
  { key: 'generate', to: '/v2/generate', icon: 'i-lucide-audio-lines', label: t('common.tabs.generate') },
  { key: 'library', to: '/v2/library', icon: 'i-lucide-library', label: t('common.tabs.library'), count: libraryTotal.value },
])

const gatewayLabel = computed(() => t(`shell.gateway.${gatewayState.value}`))
const dotClass = computed(() => ({
  ok: 'bg-success',
  error: 'bg-error',
  unknown: 'bg-(--ui-color-neutral-400)',
}[gatewayState.value]))
</script>

<template>
  <aside
    data-test="v2-sidebar"
    class="flex h-screen w-16 shrink-0 flex-col justify-between border-r border-default bg-default px-2 py-5 lg:w-58 lg:px-4"
  >
    <div class="flex flex-col gap-6">
      <div class="flex items-center gap-2.5 px-2" data-test="v2-wordmark">
        <span class="grid size-7 shrink-0 place-items-center rounded-md bg-inverted text-inverted">
          <UIcon name="i-lucide-audio-waveform" class="size-4" />
        </span>
        <span class="hidden text-[15px] font-semibold tracking-tight text-highlighted lg:inline">EchoRecall</span>
      </div>

      <nav :aria-label="t('shell.nav.label')" class="flex flex-col gap-0.5">
        <NuxtLink
          v-for="item in nav"
          :key="item.key"
          :to="item.to"
          :data-test="`v2-nav-${item.key}`"
          :aria-label="item.label"
          :title="item.label"
          :aria-current="route.path === item.to ? 'page' : undefined"
          class="flex h-9 items-center gap-3 rounded-md px-2.5 text-sm text-muted transition-colors hover:bg-muted hover:text-highlighted aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-highlighted"
        >
          <UIcon :name="item.icon" class="size-4 shrink-0" />
          <span class="hidden flex-1 lg:inline">{{ item.label }}</span>
          <span
            v-if="item.count != null"
            data-test="v2-nav-library-count"
            class="hidden font-mono text-xs text-muted tabular-nums lg:inline"
          >{{ item.count }}</span>
        </NuxtLink>
        <button
          type="button"
          data-test="v2-nav-settings"
          :aria-label="t('settings.modal.open')"
          :title="t('settings.modal.open')"
          class="flex h-9 items-center gap-3 rounded-md px-2.5 text-left text-sm text-muted transition-colors hover:bg-muted hover:text-highlighted"
          @click="settingsOpen = true"
        >
          <UIcon name="i-lucide-settings" class="size-4 shrink-0" />
          <span class="hidden flex-1 lg:inline">{{ t('settings.modal.open') }}</span>
        </button>
      </nav>
    </div>

    <div class="flex flex-col gap-3 px-2">
      <div class="flex flex-col items-center gap-2 lg:flex-row lg:justify-between">
        <button
          type="button"
          data-test="v2-gateway-status"
          :data-state="gatewayState"
          :aria-label="gatewayLabel"
          :title="gatewayLabel"
          class="flex min-w-0 items-center gap-2 rounded-md text-xs text-muted hover:text-highlighted"
          @click="settingsOpen = true"
        >
          <span class="size-2 shrink-0 rounded-full" :class="dotClass" />
          <span class="hidden truncate lg:inline">{{ gatewayLabel }}</span>
        </button>
        <UColorModeButton data-test="v2-theme-toggle" size="sm" />
      </div>
      <span
        v-if="version"
        data-test="app-version"
        class="hidden font-mono text-xs text-muted tabular-nums lg:inline"
      >v{{ version }}</span>
    </div>
  </aside>
</template>
