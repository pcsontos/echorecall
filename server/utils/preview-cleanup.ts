import { cleanUpPreviews } from '#core'
import { getAppConfigRepository, getPreviewStore } from './container'

/** The silent cleanup of the stored Previews. A failure is only logged; the next one tries again. */
export async function runPreviewCleanup(): Promise<void> {
  try {
    await cleanUpPreviews({ config: getAppConfigRepository(), previews: getPreviewStore() })
  } catch (err) {
    console.error('[previews] The cleanup failed:', err)
  }
}
