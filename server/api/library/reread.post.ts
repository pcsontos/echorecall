import { rereadAtStartup, type RereadCounts } from '#core'
import { getAppConfigRepository, getLibraryService } from '../../utils/container'
import { respondError } from '../../utils/errors'

// Re-read the whole Library (pcsontos/issue-tracker#250). The app shell sends this once per
// full page load; the "Re-read tags at startup" setting is checked here, so the client needs
// no request of its own for it.
export default defineEventHandler(async (event) => {
  try {
    const counts: RereadCounts = await rereadAtStartup({ config: getAppConfigRepository() }, getLibraryService)
    // The run is silent in the app: this line is the only trace of a missing or unreadable file.
    if (counts.unreadable > 0) console.warn(`[startup re-read] ${counts.unreadable} file(s) could not be read`)
    return counts
  } catch (err) {
    return respondError(event, err)
  }
})
