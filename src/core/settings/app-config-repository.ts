/**
 * Server-side key/value configuration store (US8). Currently holds only the
 * encrypted in-app OpenAI key. Kept as a narrow port so the key-resolution rules
 * in {@link ./api-key} stay framework-agnostic and unit-testable with a fake.
 */
export interface AppConfigRepository {
  get(key: string): string | undefined
  set(key: string, value: string): void
  /** @returns true if a row was removed. */
  delete(key: string): boolean
}
