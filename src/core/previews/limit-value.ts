/** Whether a value can be a limit of the stored Previews: a whole number, 0 (no limit) or larger. */
export function isPreviewLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}
