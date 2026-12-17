// The Library's Recording count as the sidebar shows it (#114). Read once by the
// sidebar; a screen that adds or deletes Recordings calls `refreshLibraryTotal` so the
// count follows (#135: deleting on the Library).
const LIBRARY_TOTAL_KEY = 'library-total'

export function useLibraryTotal() {
  return useFetch('/api/generations', {
    key: LIBRARY_TOTAL_KEY,
    query: { pageSize: 1 },
    transform: (res: { total?: number }) => (typeof res?.total === 'number' ? res.total : null),
    server: false,
    default: () => null,
  })
}

export function refreshLibraryTotal(): Promise<void> {
  return refreshNuxtData(LIBRARY_TOTAL_KEY)
}
