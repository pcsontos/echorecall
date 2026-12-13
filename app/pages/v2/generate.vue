<script setup lang="ts">
// Placeholder for the redesigned Generate screen (#115). It exists so the v2 shell
// (#114) can be opened and tested; the real screen replaces this body.
definePageMeta({ layout: 'v2' })
const { t } = useI18n()
</script>

<template>
  <div data-test="v2-generate" class="flex flex-col gap-1 px-10 py-8">
    <p class="font-mono text-xs tracking-widest text-muted uppercase">{{ t('common.tabs.generate') }}</p>
    <h1 class="text-[28px] font-semibold tracking-tight text-highlighted">{{ t('shell.generate.title') }}</h1>
  </div>
</template>
