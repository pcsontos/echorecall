import { runPreviewCleanup } from '../utils/preview-cleanup'

const DAY_MS = 86_400_000

/** Previews over the age limit go at server start and once a day (pcsontos/issue-tracker#277). */
export default defineNitroPlugin(() => {
  void runPreviewCleanup()
  setInterval(runPreviewCleanup, DAY_MS).unref()
})
