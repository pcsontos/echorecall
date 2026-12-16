<script setup lang="ts">
// v2 Settings as a full page (#117; this is the #146 tracer bullet, Paper "Beállítások —
// Desktop"): header and section nav on the left with the "Saved automatically" indicator,
// the sections on the right. Appearance works here; Connection and Defaults are only
// their heading and description until their own tickets fill them in.
definePageMeta({ layout: 'v2' })
const { t } = useI18n()
const { state: saveState, reset: resetSaveState } = useSettingsSaveStatus()
resetSaveState()

const sections = computed(() => [
  { id: 'connection', label: t('shell.settings.connection.nav') },
  { id: 'defaults', label: t('shell.settings.defaults.nav') },
  { id: 'appearance', label: t('shell.settings.appearance.nav') },
])

const saveLabel = computed(() => {
  if (saveState.value === 'saving') return t('shell.settings.save.saving')
  if (saveState.value === 'error') return t('shell.settings.save.error')
  return t('shell.settings.save.saved')
})
const saveIcon = computed(() => {
  if (saveState.value === 'saving') return { name: 'i-lucide-loader-circle', class: 'animate-spin text-muted' }
  if (saveState.value === 'error') return { name: 'i-lucide-circle-alert', class: 'text-error' }
  return { name: 'i-lucide-check', class: 'text-success' }
})

// The address hash names the current section (#connection by default), so the sidebar
// Gateway dot can link straight to /v2/settings#connection. The page scrolls inside the
// layout's <main>, which the router's own hash scrolling (window only) does not reach,
// so the section is brought into view here, on load and on every hash change.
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
watch(() => route.hash, () => nextTick(scrollToHash))
// Replace, not push: moving between sections is not a step worth a Back press.
// Clicking the section already in the address changes no hash, so scroll directly.
function select(id: string) {
  if (route.hash === `#${id}`) scrollToHash()
  else void router.replace({ hash: `#${id}` })
}
</script>

<template>
  <div ref="root" data-test="v2-settings" class="flex gap-14 px-10 pt-9 pb-12">
    <div class="flex w-45 shrink-0 flex-col gap-7">
      <header class="flex flex-col gap-1.5">
        <p data-test="v2-settings-eyebrow" class="text-xs font-semibold tracking-[0.08em] text-muted uppercase">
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
          :data-test="`v2-settings-nav-${section.id}`"
          :aria-current="current === section.id ? 'location' : undefined"
          class="-ml-px border-l-2 border-transparent px-3.5 py-[7px] text-sm text-muted hover:text-highlighted aria-[current=location]:border-inverted aria-[current=location]:font-semibold aria-[current=location]:text-highlighted"
          @click.prevent="select(section.id)"
        >{{ section.label }}</a>
      </nav>

      <p
        data-test="v2-settings-save-status"
        :data-state="saveState"
        role="status"
        class="flex items-center gap-2 text-[13px] leading-4 text-muted data-[state=error]:text-error"
      >
        <UIcon :name="saveIcon.name" class="size-3.5 shrink-0" :class="saveIcon.class" />
        {{ saveLabel }}
      </p>
    </div>

    <div class="flex max-w-180 min-w-0 flex-1 flex-col gap-10 pt-[62px] [&>section]:scroll-mt-9">
      <section id="connection" aria-labelledby="v2-settings-connection" class="flex flex-col gap-1">
        <h2 id="v2-settings-connection" class="text-xl leading-6 font-bold tracking-[-0.02em] text-highlighted">
          {{ t('shell.settings.connection.title') }}
        </h2>
        <p class="text-sm leading-[21px] text-muted">{{ t('shell.settings.connection.description') }}</p>
      </section>

      <section id="defaults" aria-labelledby="v2-settings-defaults" class="flex flex-col gap-1">
        <h2 id="v2-settings-defaults" class="text-xl leading-6 font-bold tracking-[-0.02em] text-highlighted">
          {{ t('shell.settings.defaults.title') }}
        </h2>
        <p class="text-sm leading-[21px] text-muted">{{ t('shell.settings.defaults.description') }}</p>
      </section>

      <section id="appearance" aria-labelledby="v2-settings-appearance" class="flex flex-col gap-4">
        <h2 id="v2-settings-appearance" class="text-xl leading-6 font-bold tracking-[-0.02em] text-highlighted">
          {{ t('shell.settings.appearance.title') }}
        </h2>
        <V2SettingsAppearance />
      </section>
    </div>
  </div>
</template>
