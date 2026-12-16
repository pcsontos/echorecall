<script setup lang="ts">
// One section of v2 Settings (#146, Paper "Section — …"): the heading the section nav
// scrolls to, an optional description, then the section's content (usually a card).
const props = defineProps<{ id: string; title: string; description?: string }>()
const headingId = computed(() => `v2-settings-${props.id}`)
</script>

<template>
  <section :id="id" :aria-labelledby="headingId" class="flex scroll-mt-9 flex-col gap-4">
    <div class="flex flex-col gap-1">
      <h2 :id="headingId" class="text-xl leading-6 font-bold tracking-[-0.02em] text-highlighted">{{ title }}</h2>
      <p v-if="description" class="text-sm leading-[21px] text-muted">{{ description }}</p>
    </div>
    <slot />
  </section>
</template>
