import type { BulkCleanFilter } from '../shared/types'

/**
 * Whether a bulk-clean filter narrows anything (FR-037): a voice, or either date bound. An
 * empty filter would match the whole Library, so the service rejects it and the UI does not
 * offer to delete.
 */
export function hasBulkCleanFilter(filter: BulkCleanFilter): boolean {
  return !!(filter.voiceId || filter.from || filter.to)
}
