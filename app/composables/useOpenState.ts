/**
 * The open state of a menu or dialog on a kept-alive page (#259). Its content teleports to
 * <body>, so it is not put away with the page: left open, it would stay over the next one.
 */
export function useOpenState() {
  const open = ref(false)
  onDeactivated(() => { open.value = false })
  return open
}
