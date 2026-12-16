<script setup lang="ts">
// v2 app shell sidebar (#114): the single navigation and Settings entry point of
// the redesign. Library points at the v2 Library (#132), Settings at the v2 Settings
// page (#146), and the Gateway dot at its Connection section. Below `lg` it collapses
// to icons only.
const { t } = useI18n()
const route = useRoute()
const version = useAppVersion()
const { state: gatewayState } = useGatewayStatus()

// Recording count for the Library item; a missing count is simply not shown.
const { data: libraryTotal } = await useLibraryTotal()

const nav = computed(() => [
  { key: 'generate', to: '/v2/generate', icon: 'i-lucide-audio-lines', label: t('common.tabs.generate') },
  { key: 'library', to: '/v2/library', icon: 'i-lucide-library', label: t('common.tabs.library'), count: libraryTotal.value },
  { key: 'settings', to: '/v2/settings', icon: 'i-lucide-settings', label: t('shell.settings.title') },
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
      </nav>
    </div>

    <div class="flex flex-col gap-3 px-2">
      <div class="flex flex-col items-center gap-2 lg:flex-row lg:justify-between">
        <NuxtLink
          to="/v2/settings#connection"
          data-test="v2-gateway-status"
          :data-state="gatewayState"
          :aria-label="gatewayLabel"
          :title="gatewayLabel"
          class="flex min-w-0 items-center gap-2 rounded-md text-xs text-muted hover:text-highlighted"
        >
          <span class="size-2 shrink-0 rounded-full" :class="dotClass" />
          <span class="hidden truncate lg:inline">{{ gatewayLabel }}</span>
        </NuxtLink>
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
