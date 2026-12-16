/**
 * State of the "Saved automatically" indicator on v2 Settings (#146), shared by every
 * section: Settings has no Save button, each change saves itself through `track`.
 *
 * - `idle`: nothing saved on this visit yet (the indicator still reads "Saved automatically")
 * - `saving`: at least one save is running
 * - `saved`: the last save succeeded
 * - `error`: the last save failed (until the next one succeeds)
 */
export type SettingsSaveState = 'idle' | 'saving' | 'saved' | 'error'

export function useSettingsSaveStatus() {
  const state = useState<SettingsSaveState>('v2-settings-save-state', () => 'idle')
  // Overlapping saves: stay on `saving` until the last one settles.
  const pending = useState<number>('v2-settings-save-pending', () => 0)

  /** Run one save and reflect it in the indicator. Rethrows, so the caller can react too. */
  async function track<T>(save: () => T | Promise<T>): Promise<T> {
    pending.value++
    state.value = 'saving'
    try {
      const result = await save()
      if (pending.value === 1) state.value = 'saved'
      return result
    } catch (err) {
      state.value = 'error'
      throw err
    } finally {
      pending.value--
    }
  }

  /**
   * Run one save that reports success as a boolean (as the settings composables do): a
   * `false` shows as an error on the indicator. Never throws; resolves to whether it worked.
   */
  function trackSave(save: () => Promise<boolean>): Promise<boolean> {
    return track(async () => {
      if (!(await save())) throw new Error('save failed')
      return true
    }).catch(() => false)
  }

  /** Start a visit fresh: an outcome from an earlier visit is not news any more. */
  function reset() {
    if (pending.value === 0) state.value = 'idle'
  }

  return { state: readonly(state), track, trackSave, reset }
}
