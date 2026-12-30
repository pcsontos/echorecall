<script setup lang="ts">
import type { SettingsSaveState } from '../composables/useSettingsSaveStatus'

// Settings as a full page (#117, at /settings since the cutover #152; #146 was the
// tracer bullet, Paper "Beállítások — Desktop"): header and section nav on the left
// with the "Saved automatically" indicator, the sections on the right: Connection
// (#147), Defaults (#148), Previews, Library and Appearance.
const { t } = useI18n()
const { state: saveState, reset: resetSaveState } = useSettingsSaveStatus()
resetSaveState()

const sections = computed(() => [
  { id: 'connection', label: t('shell.settings.connection.nav') },
  { id: 'defaults', label: t('shell.settings.defaults.nav') },
  { id: 'previews', label: t('shell.settings.previews.nav') },
  { id: 'library', label: t('shell.settings.library.nav') },
  { id: 'appearance', label: t('shell.settings.appearance.nav') },
])

// What the indicator shows per state; idle reads like saved (as in Paper).
const SAVE_DISPLAY: Record<SettingsSaveState, { label: string; icon: string; iconClass: string }> = {
  idle: { label: 'shell.settings.save.saved', icon: 'i-lucide-check', iconClass: 'text-success' },
  saved: { label: 'shell.settings.save.saved', icon: 'i-lucide-check', iconClass: 'text-success' },
  saving: { label: 'shell.settings.save.saving', icon: 'i-lucide-loader-circle', iconClass: 'animate-spin text-muted' },
  error: { label: 'shell.settings.save.error', icon: 'i-lucide-circle-alert', iconClass: 'text-error' },
}
const saveDisplay = computed(() => SAVE_DISPLAY[saveState.value])

// #242: a change in Connection changes which models the Defaults can offer.
const defaults = useTemplateRef<{ reloadModels: () => void }>('defaults')

// The address hash names the current section (#connection by default), so the sidebar
// Gateway dot can link straight to /settings#connection. The page scrolls inside the
// layout's <main>, which the router's own hash scrolling (window only) does not reach,
// so the section is brought into view here, on load and after each navigation to it.
const route = useRoute()
const router = useRouter()
const root = useTemplateRef<HTMLElement>('root')
const current = computed(() => {
  const id = route.hash.slice(1)
  return sections.value.some((s) => s.id === id) ? id : 'connection'
})
function scrollToHash() {
  if (route.hash) root.value?.querySelector(`#${current.value}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
onMounted(scrollToHash)
// After every navigation onto this page, also one to the address it already shows (the
// router reports it as a duplicate but still runs afterEach): the Gateway dot after
// scrolling away, or a second click on the current section, must scroll back.
const pagePath = route.path
onScopeDispose(router.afterEach((to) => {
  if (to.path === pagePath) void nextTick(scrollToHash)
}))
// Replace, not push: moving between sections is not a step worth a Back press.
function select(id: string) {
  void router.replace({ hash: `#${id}` })
}
</script>

<template>
  <div ref="root" data-test="settings" class="flex gap-14 px-10 pt-9 pb-12">
    <div class="flex w-45 shrink-0 flex-col gap-7">
      <header class="flex flex-col gap-1.5">
        <p data-test="settings-eyebrow" class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">
          {{ t('shell.settings.eyebrow') }}
        </p>
        <h1 class="text-[28px] leading-[34px] font-bold tracking-[-0.025em] text-highlighted">
          {{ t('shell.settings.title') }}
        </h1>
      </header>

      <nav :aria-label="t('shell.settings.navLabel')" class="flex flex-col gap-0.5 border-l border-default">
        <!-- Native in-page anchors rather than ULink/NuxtLink: a router link would push its
             own navigation and scroll the window, while these replace the hash and scroll
             the layout's <main> (see select / scrollToHash). The href keeps copy-link. -->
        <a
          v-for="section in sections"
          :key="section.id"
          :href="`#${section.id}`"
          :data-test="`settings-nav-${section.id}`"
          :aria-current="current === section.id ? 'location' : undefined"
          class="-ml-px border-l-2 border-transparent px-3.5 py-[7px] text-sm text-muted hover:text-highlighted aria-[current=location]:border-inverted aria-[current=location]:font-semibold aria-[current=location]:text-highlighted"
          @click.prevent="select(section.id)"
        >{{ section.label }}</a>
      </nav>

      <p
        data-test="settings-save-status"
        :data-state="saveState"
        role="status"
        class="flex items-center gap-2 text-[13px] leading-4 text-muted data-[state=error]:text-error"
      >
        <UIcon :name="saveDisplay.icon" class="size-3.5 shrink-0" :class="saveDisplay.iconClass" />
        {{ t(saveDisplay.label) }}
      </p>
    </div>

    <div class="flex max-w-180 min-w-0 flex-1 flex-col gap-10 pt-[62px]">
      <SettingsSection
        id="connection"
        :title="t('shell.settings.connection.title')"
        :description="t('shell.settings.connection.description')"
      >
        <SettingsConnection @changed="defaults?.reloadModels()" />
      </SettingsSection>
      <SettingsSection
        id="defaults"
        :title="t('shell.settings.defaults.title')"
        :description="t('shell.settings.defaults.description')"
      >
        <SettingsDefaults ref="defaults" />
      </SettingsSection>
      <SettingsSection
        id="previews"
        :title="t('shell.settings.previews.title')"
        :description="t('shell.settings.previews.description')"
      >
        <SettingsPreviews />
      </SettingsSection>
      <SettingsSection id="library" :title="t('shell.settings.library.title')">
        <SettingsLibrary />
      </SettingsSection>
      <SettingsSection id="appearance" :title="t('shell.settings.appearance.title')">
        <SettingsAppearance />
      </SettingsSection>
    </div>
  </div>
</template>
