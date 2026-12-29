<script setup lang="ts">
// The text of one Queue item (pcsontos/issue-tracker#270, Paper "Queue item — hosszú szöveg
// állapotai"). Over 6 displayed lines it goes into a box of limited height, which scrolls and can be
// resized by its corner, so that a long item never fills the Queue panel: with no neighbour in view
// it could not be dragged past one.
defineProps<{ text: string; label: string }>()
const emit = defineEmits<{ edit: [] }>()

const MAX_HEIGHT_WITHOUT_BOX = 6 * 20 // 6 lines of `text-sm`

const box = ref<HTMLElement>()
const long = ref(false)
// The height of the text inside the box, the largest the box can be resized to.
const textHeight = ref(0)

let button: HTMLElement | null = null
function measure() {
  // Off the page, which stays alive behind another one, there is no layout to measure; taking the
  // text for short would lose the chosen height.
  if (!box.value?.offsetWidth || !button) return
  // The text is narrower inside the box. Count its lines at the full width in both states, or a
  // text just at the limit would stay in the box it was put in.
  const { scrollTop } = box.value
  button.style.width = `${box.value.offsetWidth}px`
  long.value = button.offsetHeight > MAX_HEIGHT_WITHOUT_BOX
  button.style.width = ''
  textHeight.value = button.offsetHeight
  box.value.scrollTop = scrollTop
}

// The box changes with the width of the panel, the button with the text too.
let observer: ResizeObserver | undefined
onMounted(() => {
  button = box.value!.querySelector('button')
  observer = new ResizeObserver(measure)
  observer.observe(box.value!)
  observer.observe(button!)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <!-- The browser writes the chosen height into `style`. Without the box Vue removes the whole
       attribute, and the height with it. 16px: the padding and border of the box. The focus ring is on the
       box, since one around the whole text would not be seen. -->
  <div
    ref="box"
    :data-test="long ? 'queue-row-text-box' : undefined"
    :class="long && 'text-box h-35 min-h-19 resize-y overflow-x-hidden overflow-y-scroll rounded-md border border-default bg-default py-[7px] ps-2.5 pe-1 active:border-inverted has-focus-visible:border-inverted has-focus-visible:ring has-focus-visible:ring-inverted'"
    :style="long ? { maxHeight: `min(${textHeight + 16}px, 60cqh)` } : undefined"
  >
    <UButton
      data-test="queue-row-text"
      color="neutral"
      variant="link"
      :aria-label="label"
      :class="['block w-full p-0 text-start text-sm font-normal break-words text-highlighted', long && 'focus-visible:ring-0']"
      @click="emit('edit')"
    >
      {{ text }}
    </UButton>
  </div>
</template>

<style scoped>
/* Always visible, unlike the overlay scrollbar of macOS: it shows that the text goes on. Firefox
   ignores these rules and draws its own scrollbar and handle. */
.text-box::-webkit-scrollbar {
  width: 12px;
}
.text-box::-webkit-scrollbar-thumb {
  border: 4px solid transparent;
  border-radius: 6px;
  background: var(--ui-color-neutral-400) padding-box;
}
.text-box::-webkit-scrollbar-thumb:hover {
  background-color: var(--ui-text-muted);
}
/* The browser's own handle is a white square in the dark theme. */
.text-box::-webkit-resizer {
  background: var(--ui-bg) linear-gradient(135deg, transparent 50%, var(--ui-color-neutral-400) 50% 58%, transparent 58% 72%, var(--ui-color-neutral-400) 72% 80%, transparent 80%);
}
</style>
