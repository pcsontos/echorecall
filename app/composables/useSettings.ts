import { parseBaseUrl, type ConnectionTestResult } from '#core/client'
import { useGatewayStatus } from './useGatewayStatus'

/**
 * Masked status of the in-app OpenAI key, as served by the Settings API. The
 * plaintext key is never returned (FR-041); the UI only ever sees this shape.
 */
export interface OpenAiKeyStatus {
  configured: boolean
  masked?: string
  source: 'ui' | 'env' | 'none'
  secretConfigured: boolean
}

/** Speech Gateway Base URL status, required since #238 (configuration, not a secret). */
export interface OpenAiBaseUrlStatus {
  baseUrl?: string
  source: 'ui' | 'env' | 'none'
}

/** Pull the stable domain error code out of an `$fetch` failure, if any. */
function errorCode(err: unknown): string | undefined {
  const data = (err as { data?: { error?: { code?: string }; data?: { error?: { code?: string } } } })
    ?.data
  return data?.error?.code ?? data?.data?.error?.code
}

/**
 * Manage the in-app OpenAI key and the required Base URL from Settings (US8 /
 * 009 · US1): load masked key status + URL, set/clear each independently,
 * and Test Connection against the values currently shown. Saving a URL does
 * not require NUXT_APP_SECRET and does not require a prior test.
 */
export function useSettings() {
  const { t } = useI18n()
  const status = ref<OpenAiKeyStatus | null>(null)
  const baseUrlStatus = ref<OpenAiBaseUrlStatus | null>(null)
  const baseUrlDraft = ref('')
  const testing = ref(false)
  const error = ref<string | null>(null)
  const baseUrlError = ref<string | null>(null)
  const gateway = useGatewayStatus()

  async function load() {
    error.value = null
    baseUrlError.value = null
    try {
      status.value = await $fetch<OpenAiKeyStatus>('/api/settings/openai-key')
    } catch {
      error.value = t('settings.openaiKey.errors.load')
    }
    try {
      const loaded = await $fetch<OpenAiBaseUrlStatus>('/api/settings/openai-base-url')
      baseUrlStatus.value = loaded
      gateway.reportAddress(Boolean(loaded.baseUrl))
      // Don't clobber a URL the user already typed while this GET was in flight.
      if (!baseUrlDraft.value) baseUrlDraft.value = loaded.baseUrl ?? ''
    } catch {
      baseUrlError.value = t('settings.openaiKey.errors.baseUrlLoad')
    }
  }

  /** Store (encrypted) a new key; returns true on success so the caller can clear its input. */
  async function setKey(key: string): Promise<boolean> {
    error.value = null
    try {
      status.value = await $fetch<OpenAiKeyStatus>('/api/settings/openai-key', {
        method: 'PUT',
        body: { key },
      })
      return true
    } catch (err) {
      error.value =
        errorCode(err) === 'KEY_STORAGE_DISABLED'
          ? t('settings.openaiKey.errors.disabled')
          : t('settings.openaiKey.errors.save')
      return false
    }
  }

  /** Clear the in-app key, reverting to the env key. */
  async function clearKey(): Promise<void> {
    error.value = null
    try {
      status.value = await $fetch<OpenAiKeyStatus>('/api/settings/openai-key', { method: 'DELETE' })
    } catch {
      error.value = t('settings.openaiKey.errors.clear')
    }
  }

  /** Persist a Base URL (or reject invalid format). Does not call Test Connection. */
  async function setBaseUrl(baseUrl: string): Promise<boolean> {
    baseUrlError.value = null
    try {
      parseBaseUrl(baseUrl)
    } catch {
      baseUrlError.value = t('settings.openaiKey.errors.invalidBaseUrl')
      return false
    }
    try {
      baseUrlStatus.value = await $fetch<OpenAiBaseUrlStatus>('/api/settings/openai-base-url', {
        method: 'PUT',
        body: { baseUrl },
      })
      baseUrlDraft.value = baseUrlStatus.value.baseUrl ?? baseUrlDraft.value
      gateway.reportAddress(Boolean(baseUrlStatus.value.baseUrl), { changed: true })
      return true
    } catch (err) {
      baseUrlError.value =
        errorCode(err) === 'INVALID_BASE_URL'
          ? t('settings.openaiKey.errors.invalidBaseUrl')
          : t('settings.openaiKey.errors.baseUrlSave')
      return false
    }
  }

  /** Clear the in-app Base URL, reverting to env, or to none (then nothing is sent, #238). */
  async function clearBaseUrl(): Promise<void> {
    baseUrlError.value = null
    try {
      baseUrlStatus.value = await $fetch<OpenAiBaseUrlStatus>('/api/settings/openai-base-url', {
        method: 'DELETE',
      })
      baseUrlDraft.value = baseUrlStatus.value.baseUrl ?? ''
      gateway.reportAddress(Boolean(baseUrlStatus.value.baseUrl), { changed: true })
    } catch {
      baseUrlError.value = t('settings.openaiKey.errors.baseUrlClear')
    }
  }

  /**
   * Test the currently shown URL + key (drafts when provided). Never writes
   * config or audio. Typed `{ ok }` / `{ ok: false, code }` — never the key.
   */
  async function testKey(drafts?: { baseUrl?: string; key?: string }): Promise<void> {
    testing.value = true
    error.value = null
    let result: ConnectionTestResult
    try {
      result = await $fetch<ConnectionTestResult>('/api/settings/openai-key/test', {
        method: 'POST',
        body: drafts ?? {},
      })
    } catch {
      result = { ok: false, code: 'UNKNOWN' }
    }
    gateway.reportTest(result.ok, result.ok ? undefined : result.code)
    testing.value = false
  }

  return {
    status,
    baseUrlStatus,
    baseUrlDraft,
    testing,
    error,
    baseUrlError,
    load,
    setKey,
    clearKey,
    setBaseUrl,
    clearBaseUrl,
    testKey,
  }
}
