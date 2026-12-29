<script setup lang="ts">
// The app shell's sidebar (#114): the single navigation and Settings entry point.
// Generate, Library (#132) and Settings (#146), and the Gateway dot links to its
// Connection section. It collapses to icons only: always below `lg`, and by its own button
// in a wider window (pcsontos/issue-tracker#274).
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

// Kept in a cookie, not in localStorage, so that the server renders the chosen state.
const collapsed = useCookie<boolean>('sidebar-collapsed', {
  default: () => false,
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
  path: '/',
  refresh: true,
})
// Every page load starts the year again. Nuxt sends the cookie only after an assignment.
if (import.meta.server) {
  const saved = collapsed.value
  collapsed.value = saved
}
// The open look is CSS only, from `data-open` on the sidebar and the `lg` width: the server
// does not know the width of the window.
const OPEN_ONLY = 'hidden lg:group-data-open/sidebar:inline'
// Open, the texts are on the sidebar itself, so the tooltips that repeat them stay hidden.
const iconTooltip = computed(() => ({
  content: { side: 'right' as const },
  ui: { content: collapsed.value ? '' : 'lg:hidden' },
}))
const toggleLabel = computed(() => (collapsed.value ? t('shell.sidebar.expand') : t('shell.sidebar.collapse')))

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

const navTooltip = (item: (typeof nav.value)[number]) =>
  item.ariaLabel ?? (item.count == null ? item.label : `${item.label} · ${item.count}`)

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
    :data-open="!collapsed || undefined"
    class="group/sidebar flex h-screen w-16 shrink-0 flex-col justify-between border-r border-default bg-default px-3 py-5 lg:data-open:w-58 lg:data-open:px-4"
  >
    <div class="flex flex-col gap-6">
      <div
        class="flex items-center justify-center gap-2.5 lg:group-data-open/sidebar:justify-start lg:group-data-open/sidebar:px-2"
        data-test="wordmark"
      >
        <span class="grid size-7 shrink-0 place-items-center rounded-md bg-inverted text-inverted">
          <UIcon name="i-lucide-audio-waveform" class="size-4" />
        </span>
        <span class="text-[15px] font-semibold tracking-tight text-highlighted" :class="OPEN_ONLY">EchoRecall</span>
      </div>

      <nav :aria-label="t('shell.nav.label')" class="flex flex-col gap-0.5">
        <UTooltip v-for="item in nav" :key="item.key" v-bind="iconTooltip" :text="navTooltip(item)">
          <NuxtLink
            :to="item.to"
            :data-test="`nav-${item.key}`"
            :aria-label="item.ariaLabel ?? item.label"
            :aria-current="route.path === item.to ? 'page' : undefined"
            class="flex h-9 items-center justify-center gap-3 rounded-md px-2.5 text-sm text-muted transition-colors hover:bg-muted hover:text-highlighted aria-[current=page]:bg-muted aria-[current=page]:font-medium aria-[current=page]:text-highlighted"
          >
            <UIcon :name="item.icon" :class="['size-4 shrink-0', item.running && 'animate-spin']" />
            <span class="flex-1" :class="OPEN_ONLY">{{ item.label }}</span>
            <span
              v-if="item.count != null"
              :data-test="`nav-${item.key}-count`"
              class="font-mono text-xs text-muted tabular-nums"
              :class="OPEN_ONLY"
            >{{ item.count }}</span>
          </NuxtLink>
        </UTooltip>
      </nav>
    </div>

    <div class="flex flex-col gap-3">
      <div
        class="flex flex-col items-center gap-2 lg:group-data-open/sidebar:flex-row lg:group-data-open/sidebar:justify-between lg:group-data-open/sidebar:px-2"
      >
        <!-- Shown in the open sidebar too: the label there can be cut off. -->
        <UTooltip :content="{ side: 'right' }" :text="gatewayLabel">
          <!-- The padding makes the lone dot a target that can be hit. -->
          <NuxtLink
            to="/settings#connection"
            data-test="gateway-status"
            :data-state="gatewayState"
            :aria-label="gatewayLabel"
            class="flex min-w-0 items-center gap-2 rounded-md p-2 text-xs text-muted hover:text-highlighted lg:group-data-open/sidebar:p-0"
          >
            <!-- Native dot: UChip marks another element, there is none here. -->
            <span data-test="gateway-dot" class="size-2 shrink-0 rounded-full" :class="dotClass" />
            <span class="truncate" :class="OPEN_ONLY">{{ gatewayLabel }}</span>
          </NuxtLink>
        </UTooltip>
        <!-- An icon in both states, so its tooltip always shows. -->
        <UTooltip :content="{ side: 'right' }" :text="themeLabel">
          <UColorModeButton data-test="theme-toggle" size="sm" :aria-label="themeLabel" />
        </UTooltip>
      </div>
      <span
        v-if="version"
        data-test="app-version"
        class="px-2 font-mono text-xs text-muted tabular-nums"
        :class="OPEN_ONLY"
      >v{{ version }}</span>
      <UTooltip v-bind="iconTooltip" :text="toggleLabel">
        <UButton
          data-test="sidebar-toggle"
          color="neutral"
          variant="ghost"
          :icon="collapsed ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'"
          :aria-label="toggleLabel"
          :aria-expanded="!collapsed"
          class="hidden h-9 justify-center gap-3 px-2.5 font-normal text-muted hover:bg-muted hover:text-highlighted lg:flex lg:group-data-open/sidebar:justify-start"
          :ui="{ leadingIcon: 'size-4' }"
          @click="collapsed = !collapsed"
        >
          <span v-if="!collapsed">{{ t('shell.sidebar.collapseShort') }}</span>
        </UButton>
      </UTooltip>
    </div>
  </aside>
</template>
