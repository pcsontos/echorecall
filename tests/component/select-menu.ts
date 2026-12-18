import { flushPromises, type VueWrapper } from '@vue/test-utils'

/** The USelectMenu holding `dataTest`, found through the wrapper's own component tree. */
export function selectMenu(w: VueWrapper, dataTest: string) {
  return w.findAllComponents({ name: 'USelectMenu' })
    .find((c) => c.attributes('data-test') === dataTest || c.find(`[data-test="${dataTest}"]`).exists())!
}

/** Pick a value in a USelectMenu, as its menu would. */
export async function pickOption(w: VueWrapper, dataTest: string, value: string) {
  selectMenu(w, dataTest).vm.$emit('update:modelValue', value)
  await flushPromises()
}
