<script setup lang="ts">
import { en, hu } from '@nuxt/ui/locale'

// Nuxt UI's own strings (the theme toggle's label, the calendar, …) follow the interface
// language; @nuxt/ui 4.8 does not pick up @nuxtjs/i18n by itself (that came in 4.12).
const UI_LOCALES = { en, hu }
const { locale } = useI18n()
const uiLocale = computed(() => UI_LOCALES[locale.value as keyof typeof UI_LOCALES] ?? hu)

// Mounted once per full page load, and never by moving between pages.
const { run: rereadLibrary } = useStartupReread()
onMounted(rereadLibrary)
</script>

<template>
  <UApp :locale="uiLocale">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
