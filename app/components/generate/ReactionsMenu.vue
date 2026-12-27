<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { REACTIONS, takesReactions, type Model } from '#core/client'

// The toolbar's Reactions menu (Paper "Generálás — Jelölő eszköztár"): emits the chosen Reaction.
// Only OmniVoice performs Reactions, so for any other model the button is disabled and says why.
const props = defineProps<{ model: Model }>()
const emit = defineEmits<{ insert: [reaction: string] }>()
const { t } = useI18n()

const open = useOpenState()
const enabled = computed(() => takesReactions(props.model))
const count = Object.values(REACTIONS).flat().length

let chosen: string | undefined
const items = computed<DropdownMenuItem[][]>(() =>
  Object.entries(REACTIONS).map(([group, names]) => [
    { type: 'label', label: t(`shell.generate.composer.reactions.groups.${group}`) },
    ...names.map((name) => {
      const reaction = `[${name}]`
      return {
        label: t(`shell.generate.composer.reactions.names.${name}`),
        reaction,
        onSelect: () => { chosen = reaction },
      }
    }),
  ]),
)

/** Emit once the menu has let go of the focus, so the parent can move it to the text. */
function onCloseAutoFocus(event: Event) {
  if (!chosen) return // closed without a choice: the focus goes back to the button
  event.preventDefault()
  emit('insert', chosen)
  chosen = undefined
}

const buttonProps = computed(() => ({
  'data-test': 'reactions',
  'color': 'neutral' as const,
  'variant': 'ghost' as const,
  'icon': 'i-lucide-smile',
  'trailingIcon': 'i-lucide-chevron-down',
  'label': t('shell.generate.composer.reactions.label'),
  'ui': { leadingIcon: 'size-3.5', trailingIcon: 'size-3 text-muted' },
}))
const button = 'h-8 gap-1.5 px-2.5 text-sm font-medium text-highlighted'
</script>

<template>
  <UDropdownMenu
    v-if="enabled"
    v-model:open="open"
    :items="items"
    :content="{ align: 'start', onCloseAutoFocus }"
    :ui="{
      content: 'w-75',
      group: 'p-1.5',
      label: 'px-2 py-1.5 text-[11px] leading-3.5 tracking-[0.06em] text-muted uppercase',
      item: 'h-8 items-center px-2',
      itemTrailing: 'font-mono text-xs text-muted',
    }"
  >
    <UButton v-bind="buttonProps" :class="[button, 'data-[state=open]:bg-muted']" />
    <template #content-top>
      <div aria-hidden="true" class="flex items-baseline justify-between px-3.5 pt-3 pb-1">
        <span class="text-sm font-semibold text-highlighted">{{ t('shell.generate.composer.reactions.label') }}</span>
        <span class="font-mono text-xs text-muted">{{ t('shell.generate.composer.reactions.count', { count }) }}</span>
      </div>
    </template>
    <template #item-trailing="{ item }">{{ item.reaction }}</template>
  </UDropdownMenu>
  <!-- aria-disabled, not disabled: the button must take hover and focus to show the reason. -->
  <UTooltip
    v-else
    :text="t('shell.generate.composer.reactions.disabled')"
    :ui="{ content: 'h-auto max-w-70 py-2', text: 'whitespace-normal' }"
  >
    <UButton v-bind="buttonProps" aria-disabled="true" :class="[button, 'cursor-not-allowed opacity-50 hover:bg-transparent']" />
  </UTooltip>
</template>
