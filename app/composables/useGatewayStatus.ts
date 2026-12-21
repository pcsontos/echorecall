import { computed, readonly, ref } from 'vue'
import type { ConnectionTestCode } from '#core/client'

/**
 * Last known state of the speech **Gateway** (#114), shown as the sidebar dot and on the
 * Settings status line (#147): the state, when it was learned and, after a failure, why.
 *
 * There is deliberately no polling: the state only moves when something the user
 * already did tells us about the Gateway — a connection test in Settings, or a
 * generation request. `unknown` (never checked) until then; memory only, so a reload
 * starts over.
 *
 * `missing` (#239) overrides the checked state while no Gateway address is set: the
 * sidebar asks the server once on load, and Settings reports each save or clear.
 *
 * A module-level ref rather than `useState`: reports only happen in the browser
 * (user actions), so the server copy never leaves `unknown`, and the plain-Node
 * composable tests can use it without a Nuxt runtime.
 */
export type GatewayState = 'missing' | 'unknown' | 'ok' | 'error'

/**
 * Generation error codes that mean the Gateway itself is unusable (not the input),
 * each with the connection-test reason that says the same thing.
 */
const GATEWAY_ERROR_REASONS: Record<string, ConnectionTestCode> = {
  NO_API_KEY: 'NO_KEY',
  PROVIDER_UNAVAILABLE: 'UNREACHABLE',
}

const checked = ref<Exclude<GatewayState, 'missing'>>('unknown')
/** Whether a Gateway address is set; null until the server has said. */
const addressSet = ref<boolean | null>(null)
const state = computed<GatewayState>(() => (addressSet.value === false ? 'missing' : checked.value))
/** Epoch ms of the last test or generation that told us the state; null before any. */
const checkedAt = ref<number | null>(null)
/** Why the last check failed, as a connection-test code; null unless state is `error`. */
const reason = ref<ConnectionTestCode | null>(null)

function record(ok: boolean, failure: ConnectionTestCode | null) {
  checked.value = ok ? 'ok' : 'error'
  reason.value = ok ? null : failure
  checkedAt.value = Date.now()
}

export function useGatewayStatus() {
  /** Record the outcome of a connection test (its failure code, if it failed). */
  function reportTest(ok: boolean, code?: ConnectionTestCode) {
    record(ok, code ?? 'UNKNOWN')
  }

  /**
   * Record the outcome of a generation request. A failure only turns the dot red
   * when its error code blames the Gateway; validation errors leave it unchanged.
   */
  function reportGeneration(result: { ok: true } | { ok: false; code?: string }) {
    if (result.ok) record(true, null)
    else if (result.code && Object.hasOwn(GATEWAY_ERROR_REASONS, result.code)) {
      record(false, GATEWAY_ERROR_REASONS[result.code]!)
    }
  }

  /**
   * Record whether a Gateway address is set (Settings, or the sidebar's load). A changed
   * address (saved or cleared in Settings) forgets the last check: it was of the old one.
   */
  function reportAddress(set: boolean, { changed = false } = {}) {
    addressSet.value = set
    if (changed) {
      checked.value = 'unknown'
      reason.value = null
      checkedAt.value = null
    }
  }

  return {
    state,
    checkedAt: readonly(checkedAt),
    reason: readonly(reason),
    reportTest,
    reportGeneration,
    reportAddress,
  }
}
