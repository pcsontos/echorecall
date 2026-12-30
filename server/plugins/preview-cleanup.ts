import { runPreviewCleanup } from '../utils/preview-cleanup'

const DAY_MS = 86_400_000

/**
 * The cleanup at server start and once a day (pcsontos/issue-tracker#277): Previews get too old without
 * anything happening. The size limit is applied along with it.
 */
export default defineNitroPlugin(() => {
  void runPreviewCleanup()
  setInterval(runPreviewCleanup, DAY_MS).unref()
})
