import type { AppConfigRepository } from '../settings/app-config-repository'
import { InvalidPreviewLimitError } from '../shared/errors'
import type { PreviewLimits, PreviewLimitsChange, PreviewStorage } from '../shared/types'
import { isPreviewLimit } from './limit-value'
import type { PreviewStore } from './preview-store'

/** The app_config row of the limits of the stored Previews; without one there is no limit. */
const PREVIEW_LIMITS_CONFIG_KEY = 'preview_limits'
/** The app_config row of the switch "delete after generating"; off unless it says so. */
const DELETE_GENERATED_CONFIG_KEY = 'preview_delete_generated'

export interface PreviewLimitsDeps {
  config: AppConfigRepository
  previews: PreviewStore
}

function readLimits({ config }: PreviewLimitsDeps): PreviewLimits {
  let stored: Partial<PreviewLimits> | null = null
  try {
    stored = JSON.parse(config.get(PREVIEW_LIMITS_CONFIG_KEY) ?? 'null')
  } catch {
    // An unreadable row must not delete anything: no limit.
  }
  const limit = (value: unknown) => (isPreviewLimit(value) ? value : 0)
  return { maxDays: limit(stored?.maxDays), maxMb: limit(stored?.maxMb) }
}

const deletesGenerated = ({ config }: PreviewLimitsDeps) => config.get(DELETE_GENERATED_CONFIG_KEY) === 'true'

export function getPreviewStorage(deps: PreviewLimitsDeps): PreviewStorage {
  return { ...readLimits(deps), deleteGenerated: deletesGenerated(deps), ...deps.previews.usage() }
}

/**
 * Change the limits given and delete the Previews over them. When there are such Previews and
 * `confirmed` is not set, no limit changes, and `toDelete` says how many there are. Those already over
 * the saved limits are not among them: their silent cleanup is only brought forward. The switch
 * `deleteGenerated` is saved without any of this: it deletes nothing now.
 */
export async function changePreviewLimits(deps: PreviewLimitsDeps, input: unknown): Promise<PreviewLimitsChange> {
  const given = (input ?? {}) as Partial<Record<keyof PreviewLimits | 'confirmed' | 'deleteGenerated', unknown>>
  const saved = readLimits(deps)
  const { maxDays = saved.maxDays, maxMb = saved.maxMb } = given
  if (!isPreviewLimit(maxDays) || !isPreviewLimit(maxMb)) throw new InvalidPreviewLimitError()
  if (typeof given.deleteGenerated === 'boolean') deps.config.set(DELETE_GENERATED_CONFIG_KEY, String(given.deleteGenerated))
  if (given.maxDays === undefined && given.maxMb === undefined) return { ...getPreviewStorage(deps), toDelete: 0 }
  const limits = { maxDays, maxMb }
  await deps.previews.cleanUp(saved)
  const toDelete = given.confirmed === true ? 0 : deps.previews.countOver(limits)
  if (!toDelete) {
    // Deleted first: a limit that could not be applied is not saved either.
    await deps.previews.cleanUp(limits)
    // Read again: the other limit may have been changed during the cleanup.
    const current = readLimits(deps)
    if (given.maxDays !== undefined) current.maxDays = maxDays
    if (given.maxMb !== undefined) current.maxMb = maxMb
    deps.config.set(PREVIEW_LIMITS_CONFIG_KEY, JSON.stringify(current))
  }
  return { ...getPreviewStorage(deps), toDelete }
}

/** Delete the Previews over the saved limits. */
export async function cleanUpPreviews(deps: PreviewLimitsDeps): Promise<void> {
  await deps.previews.cleanUp(readLimits(deps))
}

/** Delete the Previews that Recordings were made of, if the switch is on; `deleted` says whether it was. */
export async function deleteGeneratedPreviews(deps: PreviewLimitsDeps, ids: unknown): Promise<{ deleted: boolean }> {
  const deleted = deletesGenerated(deps) && Array.isArray(ids)
  if (deleted) await deps.previews.delete(ids)
  return { deleted }
}
