import { deleteGeneratedPreviews } from '#core'
import { getAppConfigRepository, getPreviewStore } from '../../utils/container'
import { respondError } from '../../utils/errors'

/**
 * POST /api/previews/generated: a run has made Recordings of these Previews, and no Queue item needs
 * them any more. They are deleted if the switch in Settings is on (pcsontos/issue-tracker#278).
 */
export default defineEventHandler(async (event) => {
  try {
    const body = await readBody<{ ids?: unknown } | undefined>(event)
    return await deleteGeneratedPreviews({ config: getAppConfigRepository(), previews: getPreviewStore() }, body?.ids)
  } catch (err) {
    return respondError(event, err)
  }
})
