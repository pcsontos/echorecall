<script setup lang="ts">
import type { ComputedRef } from 'vue'

// Appearance section of v2 Settings (#146, Paper "Section — Megjelenés"): theme and
// language as segmented controls. Both apply at once and are stored as the old modal
// stores them: the color-mode preference (its cookie is kept at path=/ by the v2
// layout) and the `locale` cookie, read back on load by the i18n-locale plugin.
const i18n = useI18n()
const { t, locale } = i18n
// setLocale/locales are untyped in this project's view of @nuxtjs/i18n (see LanguageSettings).
const { setLocale, locales } = i18n as unknown as {
  setLocale: (code: string) => Promise<void>
  locales: ComputedRef<{ code: string; name?: string }[]>
}
const colorMode = useColorMode()
const { track } = useSettingsSaveStatus()
// A failed save is already shown on the indicator; this section has nothing else to undo.
const ignoreFailure = () => {}
const localeCookie = useCookie<string>('locale', { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', path: '/' })

const themeOptions = computed(() =>
  (['light', 'dark', 'system'] as const).map((value) => ({
    value,
    label: t(`settings.appearance.${value}`),
    dataTest: `theme-${value}`,
  })),
)
// Each language in its own name, never translated.
const languageOptions = computed(() =>
  locales.value.map((l) => ({ value: l.code, label: l.name ?? l.code, dataTest: `lang-${l.code}` })),
)

const theme = computed({
  get: () => colorMode.preference,
  set: (value: string) => {
    track(() => {
      colorMode.preference = value
    }).catch(ignoreFailure)
  },
})
const language = computed({
  get: () => locale.value,
  set: (code: string) => {
    if (code === locale.value) return
    // The cookie is only written once the switch succeeded.
    track(async () => {
      await setLocale(code)
      localeCookie.value = code
    }).catch(ignoreFailure)
  },
})
</script>

<template>
  <div class="flex flex-col rounded-2xl border border-default bg-default">
    <div class="flex items-center justify-between gap-4 border-b border-default px-6 py-[18px]">
      <span class="text-sm font-semibold text-highlighted">{{ t('shell.settings.appearance.theme') }}</span>
      <V2SegmentedControl v-model="theme" :options="themeOptions" :label="t('shell.settings.appearance.theme')" />
    </div>
    <div class="flex items-center justify-between gap-4 px-6 py-[18px]">
      <span class="text-sm font-semibold text-highlighted">{{ t('shell.settings.appearance.language') }}</span>
      <V2SegmentedControl v-model="language" :options="languageOptions" :label="t('shell.settings.appearance.language')" />
    </div>
  </div>
</template>
