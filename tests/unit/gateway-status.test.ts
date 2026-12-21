import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGatewayStatus } from '../../app/composables/useGatewayStatus'

// #114: the sidebar Gateway dot shows the last known state — no polling. Only a
// connection test or a generation request moves it, and a failed generation only
// counts against the Gateway when its error code blames the Gateway.

describe('useGatewayStatus', () => {
  beforeEach(() => {
    // Shared module state: reset through the public API to a known baseline.
    useGatewayStatus().reportTest(true)
    useGatewayStatus().reportAddress(true)
  })
  afterEach(() => {
    vi.useRealTimers()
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
    // A code that only matches an inherited Object key is not a Gateway failure either.
    reportGeneration({ ok: false, code: 'toString' })
    expect(state.value).toBe('ok')
  })

  // #147: the Settings status line shows when the state was last learned, and why it failed.
  it('records when each check happened and the reason of a failed test', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { checkedAt, reason, reportTest } = useGatewayStatus()
    vi.setSystemTime(new Date('2026-12-16T10:00:00Z'))
    reportTest(false, 'TIMEOUT')
    expect(checkedAt.value).toBe(Date.parse('2026-12-16T10:00:00Z'))
    expect(reason.value).toBe('TIMEOUT')
    vi.setSystemTime(new Date('2026-12-16T10:05:00Z'))
    reportTest(true)
    expect(checkedAt.value).toBe(Date.parse('2026-12-16T10:05:00Z'))
    expect(reason.value).toBeNull()
  })

  it('maps a Gateway generation failure to the matching test reason; an input failure checks nothing', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { checkedAt, reason, reportGeneration } = useGatewayStatus()
    vi.setSystemTime(new Date('2026-12-16T11:00:00Z'))
    reportGeneration({ ok: false, code: 'NO_API_KEY' })
    expect(reason.value).toBe('NO_KEY')
    reportGeneration({ ok: false, code: 'PROVIDER_UNAVAILABLE' })
    expect(reason.value).toBe('UNREACHABLE')
    vi.setSystemTime(new Date('2026-12-16T11:09:00Z'))
    reportGeneration({ ok: false, code: 'INPUT_TOO_LONG' })
    expect(checkedAt.value).toBe(Date.parse('2026-12-16T11:00:00Z'))
    expect(reason.value).toBe('UNREACHABLE')
  })

  // #239: with no Gateway address the state is `missing`, whatever was checked before.
  it('is missing while no address is set, and back to the last check once one is', () => {
    const { state, reportAddress, reportTest } = useGatewayStatus()
    reportTest(false)
    reportAddress(false)
    expect(state.value).toBe('missing')
    reportTest(true)
    expect(state.value).toBe('missing')
    reportAddress(true)
    expect(state.value).toBe('ok')
  })

  // A check of the old address says nothing about a new one: a changed address is unchecked.
  it('forgets the last check when the address changes', () => {
    const { state, checkedAt, reason, reportAddress, reportTest } = useGatewayStatus()
    reportTest(false, 'TIMEOUT')
    reportAddress(false, { changed: true })
    reportAddress(true, { changed: true })
    expect(state.value).toBe('unknown')
    expect(checkedAt.value).toBeNull()
    expect(reason.value).toBeNull()
  })
})
