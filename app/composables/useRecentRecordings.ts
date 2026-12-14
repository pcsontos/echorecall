import type { LibraryItem } from './useLibrary'

/** How many Recordings "Recently generated" shows (Paper draws a short list). */
export const RECENT_LIMIT = 5

/**
 * The last few **Recordings** of the **Library**, newest first, for the v2 Generate
 * screen's "Recently generated" section (#124). Reads the existing generations API with a
 * short, newest-first page; `load` is called on mount and again after a Generate run, so
 * new Recordings show up without a page reload. A failed read keeps the previous list.
 */
export function useRecentRecordings(limit = RECENT_LIMIT) {
  const recordings = ref<LibraryItem[]>([])
  const loaded = ref(false)

  async function load() {
    try {
      const res = await $fetch<{ generations: LibraryItem[] }>('/api/generations', {
        query: { sort: 'createdAt', order: 'desc', page: 1, pageSize: limit },
      })
      recordings.value = res.generations
    } catch {
      // Recently generated is a convenience: keep whatever was shown before.
    } finally {
      loaded.value = true
    }
  }

  return { recordings, loaded, load }
}
