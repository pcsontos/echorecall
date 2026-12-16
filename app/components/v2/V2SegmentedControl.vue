<script setup lang="ts">
// Segmented control of the redesign (#146, Paper "Segmented"): one choice out of a few,
// applied on click. A group of toggle buttons (aria-pressed) rather than UTabs, which
// would announce a tablist for what is a setting. Each option carries its own data-test.
export interface SegmentedOption {
  value: string
  label: string
  dataTest?: string
}

defineProps<{ options: SegmentedOption[]; label: string }>()
const model = defineModel<string>({ required: true })
</script>

<template>
  <div role="group" :aria-label="label" class="flex gap-0.5 rounded-[10px] bg-muted p-[3px]">
    <UButton
      v-for="opt in options"
      :key="opt.value"
      :data-test="opt.dataTest"
      :aria-pressed="model === opt.value"
      color="neutral"
      variant="ghost"
      class="h-8 rounded-[7px] px-3.5 text-[13px] leading-4 font-medium text-muted hover:bg-transparent hover:text-highlighted aria-pressed:bg-default aria-pressed:font-semibold aria-pressed:text-highlighted aria-pressed:shadow-xs"
      @click="model = opt.value"
    >
      {{ opt.label }}
    </UButton>
  </div>
</template>
