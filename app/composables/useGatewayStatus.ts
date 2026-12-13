import { readonly, ref } from 'vue'

/**
 * Last known state of the speech **Gateway** (#114), shown as the sidebar dot.
 *
 * There is deliberately no polling: the state only moves when something the user
 * already did tells us about the Gateway — a connection test in Settings, or a
 * generation request. `unknown` until then.
 *
 * A module-level ref rather than `useState`: reports only happen in the browser
 * (user actions), so the server copy never leaves `unknown`, and the plain-Node
 * composable tests can use it without a Nuxt runtime.
 */
export type GatewayState = 'unknown' | 'ok' | 'error'

/** Generation error codes that mean the Gateway itself is unusable (not the input). */
const GATEWAY_ERROR_CODES = new Set(['NO_API_KEY', 'PROVIDER_UNAVAILABLE'])

const state = ref<GatewayState>('unknown')

export function useGatewayStatus() {
  /** Record the outcome of a connection test. */
  function reportTest(ok: boolean) {
    state.value = ok ? 'ok' : 'error'
  }

  /**
   * Record the outcome of a generation request. A failure only turns the dot red
   * when its error code blames the Gateway; validation errors leave it unchanged.
   */
  function reportGeneration(result: { ok: true } | { ok: false; code?: string }) {
    if (result.ok) state.value = 'ok'
    else if (result.code && GATEWAY_ERROR_CODES.has(result.code)) state.value = 'error'
  }

  return { state: readonly(state), reportTest, reportGeneration }
}
