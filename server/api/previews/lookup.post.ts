import { getPreviewStore } from '../../utils/container'
import { respondError } from '../../utils/errors'

/** Which of these Previews are stored, and what they were made from; no audio (pcsontos/issue-tracker#276). */
export default defineEventHandler(async (event) => {
  try {
    const body = await readBody<{ ids?: unknown } | undefined>(event)
    return { previews: Array.isArray(body?.ids) ? getPreviewStore().find(body.ids) : [] }
  } catch (err) {
    return respondError(event, err)
  }
})
