import { changePreviewLimits } from '#core'
import { getAppConfigRepository, getPreviewStore } from '../../utils/container'
import { respondError } from '../../utils/errors'

// PUT /api/settings/previews: change the limits or the switch. A `toDelete` in the answer means that no
// limit has changed yet: send it again with `confirmed` once the user agrees to delete that many Previews.
export default defineEventHandler(async (event) => {
  try {
    return await changePreviewLimits(
      { config: getAppConfigRepository(), previews: getPreviewStore() },
      await readBody(event),
    )
  } catch (err) {
    return respondError(event, err)
  }
})
