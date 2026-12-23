import type { RereadOutcome } from '#core'
import { getLibraryService } from '../../../utils/container'
import { respondError } from '../../../utils/errors'

// Re-read one Recording's Tags from its file (pcsontos/issue-tracker#245). The client sends
// one request per selected Recording. A missing or unreadable file is an outcome, not an
// error; only an unknown id is one (404).
export default defineEventHandler(async (event) => {
  try {
    const service = await getLibraryService()
    const outcome: RereadOutcome = await service.reread(getRouterParam(event, 'id') ?? '')
    return { outcome }
  } catch (err) {
    return respondError(event, err)
  }
})
