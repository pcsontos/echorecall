import { getPreviewStore } from '../utils/container'
import { respondError } from '../utils/errors'

const PAGE_SIZE = 50

/**
 * GET /api/previews: the earlier Previews, the newest first (pcsontos/issue-tracker#280), and the
 * `total` number there is. With an `itemId`, all of that Queue item's own ones and those it has
 * carried (`carriedId`, one or more); without, a page of all, which goes on after the Preview named by `beforeId` and `beforeTime`.
 */
export default defineEventHandler((event) => {
  try {
    const { itemId, carriedId, beforeId: id, beforeTime: createdAt } = getQuery(event)
    const store = getPreviewStore()
    const after = typeof id === 'string' && typeof createdAt === 'string' ? { id, createdAt } : undefined
    const list = itemId === undefined ? store.page(PAGE_SIZE, after) : { previews: store.ofItem(itemId, [carriedId].flat()), more: false }
    return { ...list, total: store.usage().count }
  } catch (err) {
    return respondError(event, err)
  }
})
