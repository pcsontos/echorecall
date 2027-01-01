import { getPreviewStore } from '../../utils/container'
import { respondError } from '../../utils/errors'

/**
 * Which of these Previews are stored, and what they were made from; no audio (pcsontos/issue-tracker#276).
 * With a `request`, also whether there is one made from that (pcsontos/issue-tracker#281).
 */
export default defineEventHandler(async (event) => {
  try {
    const body = await readBody<{ ids?: unknown; request?: unknown } | undefined>(event)
    const store = getPreviewStore()
    return {
      previews: Array.isArray(body?.ids) ? store.find(body.ids) : [],
      ...(body?.request !== undefined && { requestStored: store.hasFor(body.request) }),
    }
  } catch (err) {
    return respondError(event, err)
  }
})
