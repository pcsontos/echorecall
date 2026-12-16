import { beforeEach, describe, expect, it } from 'vitest'
import { useSettingsSaveStatus } from '../../app/composables/useSettingsSaveStatus'

// #146: the "Saved automatically" indicator's state, shared by every v2 Settings section.
// A failing save cannot be caused from the Appearance section, so the states are tested
// here, at the composable (a Nuxt test because it lives in useState).

function deferred() {
  let resolve!: () => void
  let reject!: (err: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => useSettingsSaveStatus().reset())

describe('useSettingsSaveStatus (#146)', () => {
  it('starts idle, shows saving while a save runs and saved once it succeeds', async () => {
    const { state, track } = useSettingsSaveStatus()
    expect(state.value).toBe('idle')

    const save = deferred()
    const done = track(() => save.promise)
    expect(state.value).toBe('saving')

    save.resolve()
    await done
    expect(state.value).toBe('saved')
  })

  it('shows an error when a save fails, and lets the caller see the failure too', async () => {
    const { state, track } = useSettingsSaveStatus()

    await expect(track(() => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full')
    expect(state.value).toBe('error')

    await track(() => undefined)
    expect(state.value).toBe('saved')
  })

  it('stays on saving until the last of overlapping saves settles', async () => {
    const { state, track } = useSettingsSaveStatus()
    const first = deferred()
    const second = deferred()
    const a = track(() => first.promise)
    const b = track(() => second.promise)

    first.resolve()
    await a
    expect(state.value).toBe('saving')

    second.resolve()
    await b
    expect(state.value).toBe('saved')
  })

  it('starts the next visit idle again, unless a save is still running', async () => {
    const { state, track, reset } = useSettingsSaveStatus()
    await track(() => Promise.reject(new Error('x'))).catch(() => {})
    reset()
    expect(state.value).toBe('idle')

    const save = deferred()
    const done = track(() => save.promise)
    reset()
    expect(state.value).toBe('saving')
    save.resolve()
    await done
  })
})
