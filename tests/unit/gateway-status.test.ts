import { beforeEach, describe, expect, it } from 'vitest'
import { useGatewayStatus } from '../../app/composables/useGatewayStatus'

// #114: the sidebar Gateway dot shows the last known state — no polling. Only a
// connection test or a generation request moves it, and a failed generation only
// counts against the Gateway when its error code blames the Gateway.

describe('useGatewayStatus', () => {
  beforeEach(() => {
    // Shared module state: reset through the public API to a known baseline.
    useGatewayStatus().reportTest(true)
  })

  it('starts from a reported state and follows connection tests', () => {
    const { state, reportTest } = useGatewayStatus()
    expect(state.value).toBe('ok')
    reportTest(false)
    expect(state.value).toBe('error')
    reportTest(true)
    expect(state.value).toBe('ok')
  })

  it('turns red when a generation fails because of the Gateway', () => {
    const { state, reportGeneration } = useGatewayStatus()
    reportGeneration({ ok: false, code: 'PROVIDER_UNAVAILABLE' })
    expect(state.value).toBe('error')
    reportGeneration({ ok: true })
    expect(state.value).toBe('ok')
    reportGeneration({ ok: false, code: 'NO_API_KEY' })
    expect(state.value).toBe('error')
  })

  it('ignores generation failures caused by the input', () => {
    const { state, reportGeneration } = useGatewayStatus()
    reportGeneration({ ok: false, code: 'INPUT_TOO_LONG' })
    expect(state.value).toBe('ok')
    reportGeneration({ ok: false })
    expect(state.value).toBe('ok')
  })
})
