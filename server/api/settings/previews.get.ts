import { getPreviewStorage } from '#core'
import { getAppConfigRepository, getPreviewStore } from '../../utils/container'
import { respondError } from '../../utils/errors'

// GET /api/settings/previews: the limits of the stored Previews, and what is stored now.
export default defineEventHandler((event) => {
  try {
    return getPreviewStorage({ config: getAppConfigRepository(), previews: getPreviewStore() })
  } catch (err) {
    return respondError(event, err)
  }
})
