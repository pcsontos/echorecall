import { getStartupReread } from '#core'
import { getAppConfigRepository } from '../../utils/container'
import { respondError } from '../../utils/errors'

// GET /api/settings/startup-reread: the "Re-read tags at startup" switch.
export default defineEventHandler((event) => {
  try {
    return getStartupReread({ config: getAppConfigRepository() })
  } catch (err) {
    return respondError(event, err)
  }
})
