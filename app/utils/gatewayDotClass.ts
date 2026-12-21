import type { GatewayState } from '../composables/useGatewayStatus'

/**
 * Colour of the Gateway status dot per state, shared by the sidebar (#114) and the
 * Connection status line of Settings (#147) so the two dots always agree.
 * `unknown` is a mid grey: `bg-muted` is too faint to see on the card. `missing` (#239,
 * no Gateway address) is a hollow ring in the muted text colour.
 */
export const GATEWAY_DOT_CLASS: Record<GatewayState, string> = {
  ok: 'bg-success',
  error: 'bg-error',
  unknown: 'bg-(--ui-color-neutral-400)',
  missing: 'border-[1.5px] border-(--ui-text-muted)',
}
