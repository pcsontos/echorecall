<script setup lang="ts">
// The app shell's sidebar (#114): the single navigation and Settings entry point.
// Generate, Library (#132) and Settings (#146), and the Gateway dot links to its
// Connection section. Below `lg` it collapses to icons only.
const { t } = useI18n()
const route = useRoute()
const version = useAppVersion()
const { state: gatewayState, reportAddress } = useGatewayStatus()

// Whether a Gateway address is set (#239), asked once per page load; Settings reports
// later saves and clears. A failed request leaves the dot as it was.
onMounted(async () => {
  try {
    const { baseUrl } = await $fetch<{ baseUrl?: string }>('/api/settings/openai-base-url')
    reportAddress(Boolean(baseUrl))
  } catch {
    // Unknown stays unknown: no ring on a guess.
  }
})

// Recording count for the Library item; a missing count is simply not shown.
const { data: libraryTotal } = await useLibraryTotal()

// A run seen from another page (#259); on Generate itself its dialog shows it.
const progress = useRunProgress()
const runCount = computed(() => progress.value.state === 'running' && route.path !== '/generate'
  ? `${progress.value.index + 1}/${progress.value.total}`
  : undefined)

const nav = computed(() => [
  {
    key: 'generate',
    to: '/generate',
    icon: runCount.value ? 'i-lucide-loader-circle' : 'i-lucide-audio-lines',
    label: t('common.tabs.generate'),
    running: Boolean(runCount.value),
    ariaLabel: runCount.value && t('shell.nav.generating', { progress: runCount.value }),
    count: runCount.value,
  },
  { key: 'library', to: '/library', icon: 'i-lucide-library', label: t('common.tabs.library'), count: libraryTotal.value },
  { key: 'settings', to: '/settings', icon: 'i-lucide-settings', label: t('shell.settings.title') },
])

const gatewayLabel = computed(() => t(`shell.gateway.${gatewayState.value}`))
const dotClass = computed(() => GATEWAY_DOT_CLASS[gatewayState.value])

// The theme toggle's own label follows the color mode as the server renders it (not
// known there), and hydration keeps that text: after a reload in dark mode it offered
// "switch to dark". Named here instead, from the mode once mounted.
const colorMode = useColorMode()
const mounted = ref(false)
onMounted(() => (mounted.value = true))
const themeLabel = computed(() =>
  mounted.value && colorMode.value === 'dark' ? t('shell.themeToggle.toLight') : t('shell.themeToggle.toDark'),
)
</script>

<template>
  <aside
    data-test="sidebar"
    class="flex h-screen w-16 shrink-0 flex-col justify-between border-r border-default bg-default px-2 py-5 lg:w-58 lg:px-4"
  >
    <div class="flex flex-col gap-6">
      <div class="flex items-center gap-2.5 px-2" data-test="wordmark">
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
          :data-test="`nav-${item.key}`"
          :aria-label="item.ariaLabel ?? item.label"
          :title="item.ariaLabel ?? item.label"
          :aria-current="route.path === item.to ? 'page' : undefined"
          class="flex h-9 items-center gap-3 rounded-md px-2.5 text-sm text-muted transition-colors hover:bg-muted hover:text-highlighted aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-highlighted"
        >
          <UIcon :name="item.icon" :class="['size-4 shrink-0', item.running && 'animate-spin']" />
          <span class="hidden flex-1 lg:inline">{{ item.label }}</span>
          <span
            v-if="item.count != null"
            :data-test="`nav-${item.key}-count`"
            class="hidden font-mono text-xs text-muted tabular-nums lg:inline"
          >{{ item.count }}</span>
        </NuxtLink>
      </nav>
    </div>

    <div class="flex flex-col gap-3 px-2">
      <div class="flex flex-col items-center gap-2 lg:flex-row lg:justify-between">
        <NuxtLink
          to="/settings#connection"
          data-test="gateway-status"
          :data-state="gatewayState"
          :aria-label="gatewayLabel"
          :title="gatewayLabel"
          class="flex min-w-0 items-center gap-2 rounded-md text-xs text-muted hover:text-highlighted"
        >
          <!-- Native dot: UChip marks another element, there is none here. -->
          <span data-test="gateway-dot" class="size-2 shrink-0 rounded-full" :class="dotClass" />
          <span class="hidden truncate lg:inline">{{ gatewayLabel }}</span>
        </NuxtLink>
        <UColorModeButton data-test="theme-toggle" size="sm" :aria-label="themeLabel" />
      </div>
      <span
        v-if="version"
        data-test="app-version"
        class="hidden font-mono text-xs text-muted tabular-nums lg:inline"
      >v{{ version }}</span>
    </div>
  </aside>
</template>
