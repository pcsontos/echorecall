import type { RereadCounts } from '../shared/types'
import type { AppConfigRepository } from './app-config-repository'

/** The app_config row of the "Re-read tags at startup" switch; without one the switch is on. */
const STARTUP_REREAD_CONFIG_KEY = 'startup_reread'

export interface StartupRereadDeps {
  config: AppConfigRepository
}

export interface StartupReread {
  enabled: boolean
}

export function getStartupReread({ config }: StartupRereadDeps): StartupReread {
  return { enabled: config.get(STARTUP_REREAD_CONFIG_KEY) !== 'false' }
}

/** Store the switch and return what is stored; input without a boolean `enabled` changes nothing. */
export function setStartupReread(deps: StartupRereadDeps, input: unknown): StartupReread {
  const enabled = (input as Partial<StartupReread> | null | undefined)?.enabled
  if (typeof enabled === 'boolean') deps.config.set(STARTUP_REREAD_CONFIG_KEY, String(enabled))
  return getStartupReread(deps)
}

/** The Re-read of the whole Library at a page load; with the switch off no file is checked. */
export async function rereadAtStartup(
  deps: StartupRereadDeps,
  library: () => Promise<{ rereadAll(): Promise<RereadCounts> }>,
): Promise<RereadCounts> {
  if (!getStartupReread(deps).enabled) return { updated: 0, unchanged: 0, unreadable: 0 }
  return (await library()).rereadAll()
}
