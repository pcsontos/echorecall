<script setup lang="ts">
// The app shell (#114; the default layout since the cutover, #152): the sidebar and the
// scrolling page area. The Paper theme is global (assets/css/theme.css).
</script>

<template>
  <div data-test="v2-layout" class="flex h-screen overflow-hidden bg-muted">
    <AppSidebar />
    <main class="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <slot />
    </main>
  </div>
</template>
