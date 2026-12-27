<script setup lang="ts">
import { MAX_SPEED, MIN_SPEED, effectiveSpeed, takesTempo, type Model } from '#core/client'
import { formatTempo } from '../../utils/formatTempo'

// The voice bar's Tempo (Paper "Generálás — Tempó (#200)"): a pill, highlighted unless 1×,
// that opens a slider, presets and a reset. gpt-4o-mini-tts ignores the Tempo, so the pill is
// then disabled and says why; the chosen Tempo comes back with the next model.
const props = defineProps<{ speed: number; model: Model; editing?: boolean }>()
const emit = defineEmits<{ 'update:speed': [value: number] }>()
const { t } = useI18n()

const open = useOpenState()
const PRESETS = [0.75, 1, 1.25, 1.5]

const disabled = computed(() => !takesTempo(props.model))
const shown = computed(() => effectiveSpeed(props.model, props.speed))
const changed = computed(() => shown.value !== 1)
const label = computed(() => formatTempo(shown.value))

// The slider moves on a log2 scale (−2…2), which puts 1× in the middle.
const sliderValue = computed(() => Math.log2(props.speed))
function onSlide(value: number) {
  emit('update:speed', Number((2 ** value).toFixed(2)))
}

/** USlider has no prop for its thumb's name, and would announce the log2 position as the value. */
const vThumbLabel = (el: HTMLElement) => {
  const thumb = el.querySelector('[role="slider"]')
  thumb?.setAttribute('aria-label', t('shell.generate.composer.tempo.label'))
  thumb?.setAttribute('aria-valuetext', label.value)
}

const pill = computed(() => [
  'h-9 gap-1.5 rounded-full px-3 font-mono text-xs font-semibold text-highlighted',
  changed.value
    ? 'bg-(--er-accent-soft) ring ring-inset ring-primary hover:bg-(--er-accent-soft)'
    : 'bg-muted hover:bg-accented/60',
])
const pillProps = computed(() => ({
  'data-test': 'tempo',
  'data-changed': String(changed.value),
  'color': 'neutral' as const,
  'variant': 'ghost' as const,
  'icon': 'i-lucide-gauge',
  'aria-label': `${t('shell.generate.composer.tempo.label')}: ${label.value}`,
  'ui': { leadingIcon: `size-3.5 ${changed.value ? 'text-primary' : 'text-muted'}` },
}))
</script>

<template>
  <!-- aria-disabled, not disabled: the pill must take hover and focus to show the reason. -->
  <UTooltip
    v-if="disabled"
    :text="t('shell.generate.composer.tempo.disabled')"
    :ui="{ content: 'h-auto max-w-70 py-2', text: 'whitespace-normal' }"
  >
    <UButton v-bind="pillProps" aria-disabled="true" :class="[pill, 'cursor-not-allowed opacity-50 hover:bg-muted']">
      {{ label }}
    </UButton>
  </UTooltip>
  <UPopover v-else v-model:open="open" :content="{ side: 'top', align: 'start', alignOffset: -16, sideOffset: 10 }">
    <UButton v-bind="pillProps" :class="pill">{{ label }}</UButton>
    <template #content>
      <div data-test="tempo-popover" class="flex w-75 flex-col gap-4 p-4">
        <div class="flex items-baseline justify-between">
          <span class="text-sm font-semibold text-highlighted">{{ t('shell.generate.composer.tempo.label') }}</span>
          <span class="font-mono text-lg leading-6 font-semibold tracking-[-0.02em] text-highlighted">{{ label }}</span>
        </div>
        <div class="flex flex-col gap-2">
          <div class="relative">
            <!-- The 1× mark, under the thumb. -->
            <span aria-hidden="true" class="absolute top-1 left-1/2 h-3 w-0.5 -translate-x-1/2 rounded-full bg-(--ui-text-muted)" />
            <USlider
              v-thumb-label
              data-test="tempo-slider"
              size="xl"
              :min="Math.log2(MIN_SPEED)"
              :max="Math.log2(MAX_SPEED)"
              :step="0.05"
              :model-value="sliderValue"
              :ui="{ root: 'h-5', track: 'h-1' }"
              @update:model-value="(v) => onSlide(v as number)"
            />
          </div>
          <div aria-hidden="true" class="flex justify-between font-mono text-xs text-muted">
            <span class="w-12">{{ formatTempo(MIN_SPEED) }}</span>
            <span>{{ formatTempo(1) }}</span>
            <span class="w-12 text-right">{{ formatTempo(MAX_SPEED) }}</span>
          </div>
        </div>
        <div class="flex gap-1.5">
          <UButton
            v-for="preset in PRESETS"
            :key="preset"
            :data-test="`tempo-preset-${preset}`"
            color="neutral"
            :variant="speed === preset ? 'solid' : 'soft'"
            :aria-pressed="speed === preset"
            class="h-7.5 flex-1 justify-center px-0 font-mono text-xs"
            @click="emit('update:speed', preset)"
          >
            {{ formatTempo(preset) }}
          </UButton>
        </div>
        <div class="flex items-center justify-between gap-3 border-t border-default pt-3 text-xs">
          <span class="text-muted">{{ t(`shell.generate.composer.tempo.${editing ? 'hintEditing' : 'hint'}`) }}</span>
          <UButton
            data-test="tempo-reset"
            variant="link"
            class="p-0 text-xs font-semibold whitespace-nowrap"
            @click="emit('update:speed', 1)"
          >
            {{ t('shell.generate.composer.tempo.reset') }}
          </UButton>
        </div>
      </div>
    </template>
  </UPopover>
</template>
