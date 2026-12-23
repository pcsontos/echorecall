import type { RereadCounts } from '#core/client'

/**
 * The silent Re-read of the whole Library at a full page load (pcsontos/issue-tracker#250).
 * The app shell starts it; `changed` turns true when it ends with at least one Recording
 * changed, so an open Library knows to read its page again. Whether anything runs at all is
 * the server's to decide, from the switch in Settings. A failure is only logged.
 */
export function useStartupReread() {
  const changed = useState('startup-reread-changed', () => false)

  async function run() {
    changed.value = false
    try {
      const { updated } = await $fetch<RereadCounts>('/api/library/reread', { method: 'POST' })
      changed.value = updated > 0
    } catch (err) {
      console.error('[startup re-read] failed', err)
    }
  }

  return { changed: readonly(changed), run }
}
