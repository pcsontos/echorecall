const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/** Whether a value from outside has the form of the ids made here, for Previews and Queue items. */
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)
