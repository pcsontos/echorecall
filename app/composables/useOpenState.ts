/**
 * The open state of a menu, dialog or tooltip on a kept-alive page
 * (pcsontos/issue-tracker#259). Its content teleports to <body>, so it is not put away with
 * the page: left open, it would stay over the next one.
 */
export function useOpenState() {
  const open = ref(false)
  onDeactivated(() => { open.value = false })
  return open
}
