/**
 * A Recording's length as `m:ss` (e.g. `0:42`, `1:01`); empty when unknown or zero.
 * Rounds the TOTAL seconds first, then splits: rounding the remainder independently
 * can roll the seconds to 60 (e.g. 59.6 → 0:60 instead of 1:00).
 */
export function formatDuration(seconds?: number): string {
  if (!seconds || seconds <= 0) return ''
  const total = Math.round(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}
