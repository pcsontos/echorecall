<script setup lang="ts">
// echorecall_new-design shell (#114). Puts `v2-theme` on <html> so the scoped
// tokens in v2-theme.css also reach teleported overlays; the class goes away with
// this layout, leaving old pages on their original look.
useHead({ htmlAttrs: { class: 'v2-theme' } })

// Settings is still the shared modal until /v2/settings exists (#117).
const { open: settingsOpen } = useSettingsModal()

// Interim fix while v2 pages live under /v2/* (remove at cutover): @nuxtjs/color-mode
// writes its cookie without a path, so on /v2/* it lands on path=/v2 next to the
// path=/ one, and its reader then sees two cookies, gives up and falls back to
// "system" on the next load. Keep a single cookie at path=/ instead.
const colorMode = useColorMode()
const COOKIE = 'nuxt-color-mode'
function dropV2Cookie() {
  document.cookie = `${COOKIE}=; path=/v2; max-age=0`
}
// On load only drop a stray /v2 cookie: the preference read on this load may be
// the "system" fallback, so writing it to path=/ could overwrite the real choice.
onMounted(dropV2Cookie)
watch(
  () => colorMode.preference,
  (preference) =>
    nextTick(() => {
      dropV2Cookie()
      document.cookie = `${COOKIE}=${preference}; path=/; max-age=31536000; samesite=lax`
    }),
  { flush: 'post' },
)
</script>

<template>
  <div data-test="v2-layout" class="flex h-screen overflow-hidden bg-muted">
    <AppSidebar />
    <main class="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <slot />
    </main>
    <SettingsModal v-model:open="settingsOpen" />
  </div>
</template>
