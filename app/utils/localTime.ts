const pad = (n: number) => String(n).padStart(2, '0')
const dateOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`

/** A moment as the lists show it, in local time; `day` names a recent one. Empty for an invalid value. */
export function localTime(iso: string): { date: string; time: string; day?: 'today' | 'yesterday' } {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return { date: '', time: '' }
  const date = dateOf(at)
  const now = new Date()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  const day = date === dateOf(now) ? 'today' : date === dateOf(yesterday) ? 'yesterday' : undefined
  return { date, time: `${pad(at.getHours())}:${pad(at.getMinutes())}`, day }
}
