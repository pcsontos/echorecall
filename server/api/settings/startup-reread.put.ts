import { setStartupReread } from '#core'
import { getAppConfigRepository } from '../../utils/container'
import { respondError } from '../../utils/errors'

// PUT /api/settings/startup-reread: turn the "Re-read tags at startup" switch on or off.
export default defineEventHandler(async (event) => {
  try {
    return setStartupReread({ config: getAppConfigRepository() }, await readBody(event))
  } catch (err) {
    return respondError(event, err)
  }
})
