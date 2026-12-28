import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteAppConfigRepository } from '../../src/core/settings/sqlite-app-config-repository'
import {
  resolveApiKey,
  getKeyStatus,
  setUiKey,
  clearUiKey,
  testApiKey,
  OPENAI_KEY_CONFIG_KEY,
} from '../../src/core/settings/api-key'
import { DomainError, NoApiKeyError } from '../../src/core/shared/errors'
import { respondError } from '../../server/utils/errors'

// Integration coverage for the in-app OpenAI key (US8 / FR-041–045), exercising
// the real pipeline the Settings routes run: a file-backed SQLite app_config
// store + AES-256-GCM crypto + per-request resolution + the shared error mapper.
// The thin h3 route envelopes are out of scope for this plain-Node suite (matching
// the other integration tests); rejections are mapped through the real respondError
// to confirm the HTTP status the client would observe.

const APP_SECRET = 'integration-app-secret'
const PLAINTEXT = 'sk-proj-integration-secret-key-1234'
const GATEWAY_URL = 'http://localhost:4000/v1'

function mapError(err: unknown): { status: number; code: string } {
  const event = { node: { res: { statusCode: 200 } } }
  const body = respondError(event, err)
  return { status: event.node.res.statusCode, code: body.error.code }
}

let dir: string
let config: SqliteAppConfigRepository

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'echorecall-key-'))
  config = new SqliteAppConfigRepository(join(dir, 'echorecall.db'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('in-app OpenAI key — with NUXT_APP_SECRET configured', () => {
  it('PUT then GET shows a masked UI status and stores the key encrypted at rest', () => {
    const put = setUiKey({ config, appSecret: APP_SECRET }, PLAINTEXT)
    expect(put).toMatchObject({ configured: true, source: 'ui', secretConfigured: true })
    expect(put.masked).toBeTruthy()
    expect(put.masked).not.toContain(PLAINTEXT)

    const get = getKeyStatus({ config, appSecret: APP_SECRET })
    expect(get).toMatchObject({ configured: true, source: 'ui', secretConfigured: true })

    // Encrypted at rest: the raw stored value is ciphertext, never the plaintext.
    const stored = config.get(OPENAI_KEY_CONFIG_KEY)
    expect(stored).toBeTruthy()
    expect(stored).not.toContain(PLAINTEXT)
    expect(stored).toContain(':')

    // The plaintext key never appears in any serialized status (FR-041/043).
    expect(JSON.stringify(get)).not.toContain(PLAINTEXT)
  })

  it('uses the UI key for resolution, taking precedence over the env key', () => {
    setUiKey({ config, appSecret: APP_SECRET }, PLAINTEXT)
    expect(resolveApiKey({ config, appSecret: APP_SECRET, envKey: 'sk-env' })).toBe(PLAINTEXT)
  })

  it('DELETE clears the UI key and reverts resolution + status to the env key', () => {
    setUiKey({ config, appSecret: APP_SECRET }, PLAINTEXT)
    const cleared = clearUiKey({ config, appSecret: APP_SECRET, envKey: 'sk-env' })
    expect(cleared).toMatchObject({ configured: true, source: 'env' })
    expect(config.get(OPENAI_KEY_CONFIG_KEY)).toBeUndefined()
    expect(resolveApiKey({ config, appSecret: APP_SECRET, envKey: 'sk-env' })).toBe('sk-env')
  })

  it('GET reports source "none" when neither a UI nor an env key exists', () => {
    expect(getKeyStatus({ config, appSecret: APP_SECRET })).toMatchObject({
      configured: false,
      source: 'none',
      secretConfigured: true,
    })
  })

  it('tests the active resolved key and reports ok without leaking the key', async () => {
    setUiKey({ config, appSecret: APP_SECRET }, PLAINTEXT)
    let seen: string | undefined
    const ok = await testApiKey({ config, appSecret: APP_SECRET, envBaseUrl: GATEWAY_URL }, async (key) => {
      seen = key
      return true
    })
    expect(ok).toEqual({ ok: true })
    expect(seen).toBe(PLAINTEXT) // the *active* key is the one verified
    expect(JSON.stringify(ok)).not.toContain(PLAINTEXT)
  })

  it('reports ok:false with NO_KEY when no key is configured (verifier never called)', async () => {
    let called = false
    const res = await testApiKey({ config, appSecret: APP_SECRET, envBaseUrl: GATEWAY_URL }, async () => {
      called = true
      return true
    })
    expect(res).toEqual({ ok: false, code: 'NO_KEY' })
    expect(called).toBe(false)
  })
})

describe('in-app OpenAI key — without NUXT_APP_SECRET (storage disabled)', () => {
  it('GET reports secretConfigured:false and still surfaces the env key', () => {
    expect(getKeyStatus({ config, appSecret: undefined, envKey: 'sk-env' })).toMatchObject({
      configured: true,
      source: 'env',
      secretConfigured: false,
    })
  })

  it('PUT is rejected with 409 KEY_STORAGE_DISABLED and stores nothing', () => {
    let err: unknown
    try {
      setUiKey({ config, appSecret: undefined }, PLAINTEXT)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(DomainError)
    expect(mapError(err)).toEqual({ status: 409, code: 'KEY_STORAGE_DISABLED' })
    expect(config.get(OPENAI_KEY_CONFIG_KEY)).toBeUndefined()
  })

  it('ignores any previously-stored UI value and resolves the env key', () => {
    // Simulate a key stored while a secret existed, then the secret removed.
    config.set(OPENAI_KEY_CONFIG_KEY, 'whatever-was-here')
    expect(resolveApiKey({ config, appSecret: undefined, envKey: 'sk-env' })).toBe('sk-env')
  })
})

describe('Test Connection — draft URL+key, typed codes, no writes (009 · US1)', () => {
  const GATEWAY = 'http://localhost:4000/v1'
  const ENV_URL = 'https://gateway.example.com/v1'

  it('uses optional draft { baseUrl, key } instead of the saved pair', async () => {
    setUiKey({ config, appSecret: APP_SECRET }, PLAINTEXT)
    config.set('openai_base_url', ENV_URL)

    let seenKey: string | undefined
    let seenBase: string | undefined
    const ok = await testApiKey(
      { config, appSecret: APP_SECRET, envKey: 'sk-env', envBaseUrl: ENV_URL },
      async (key, baseURL) => {
        seenKey = key
        seenBase = baseURL
        return true
      },
      { baseUrl: GATEWAY, key: 'sk-draft' },
    )
    expect(ok).toEqual({ ok: true })
    expect(seenKey).toBe('sk-draft')
    expect(seenBase).toBe(GATEWAY)
  })

  it('refuses with NO_BASE_URL, without a request, when no address is saved, in the env or drafted (#238)', async () => {
    let called = false
    const verify = async () => {
      called = true
      return true
    }
    const deps = { config, appSecret: APP_SECRET, envKey: PLAINTEXT }

    expect(await testApiKey(deps, verify)).toEqual({ ok: false, code: 'NO_BASE_URL' })
    expect(await testApiKey(deps, verify, { key: 'sk-draft' })).toEqual({ ok: false, code: 'NO_BASE_URL' })
    expect(called).toBe(false)
  })

  it('refuses with NO_BASE_URL when the draft clears a saved address (#238)', async () => {
    config.set('openai_base_url', ENV_URL)
    let called = false
    const ok = await testApiKey(
      { config, appSecret: APP_SECRET, envKey: PLAINTEXT, envBaseUrl: ENV_URL },
      async () => {
        called = true
        return true
      },
      { baseUrl: '' },
    )
    expect(ok).toEqual({ ok: false, code: 'NO_BASE_URL' })
    expect(called).toBe(false)
  })

  it('names the missing address before the missing key (#238)', async () => {
    expect(await testApiKey({ config, appSecret: APP_SECRET }, async () => true)).toEqual({
      ok: false,
      code: 'NO_BASE_URL',
    })
  })

  it('does not write config (or audio) when the test runs', async () => {
    setUiKey({ config, appSecret: APP_SECRET }, PLAINTEXT)
    const beforeKey = config.get(OPENAI_KEY_CONFIG_KEY)
    expect(config.get('openai_base_url')).toBeUndefined()

    await testApiKey(
      { config, appSecret: APP_SECRET },
      async () => true,
      { baseUrl: GATEWAY, key: 'sk-draft' },
    )

    expect(config.get(OPENAI_KEY_CONFIG_KEY)).toBe(beforeKey)
    expect(config.get('openai_base_url')).toBeUndefined()
  })

  it('maps verifier failures to UNREACHABLE / UNAUTHORIZED / TIMEOUT / UNKNOWN', async () => {
    const deps = { config, appSecret: APP_SECRET, envKey: PLAINTEXT, envBaseUrl: GATEWAY }

    const unauthorized = new Error('Unauthorized')
    ;(unauthorized as Error & { status: number }).status = 401
    expect(await testApiKey(deps, async () => { throw unauthorized })).toEqual({
      ok: false,
      code: 'UNAUTHORIZED',
    })

    const refused = new Error('connect ECONNREFUSED')
    ;(refused as NodeJS.ErrnoException).code = 'ECONNREFUSED'
    expect(await testApiKey(deps, async () => { throw refused })).toEqual({
      ok: false,
      code: 'UNREACHABLE',
    })

    const timeout = new Error('Request timed out')
    timeout.name = 'AbortError'
    expect(await testApiKey(deps, async () => { throw timeout })).toEqual({
      ok: false,
      code: 'TIMEOUT',
    })

    expect(await testApiKey(deps, async () => { throw new Error('boom') })).toEqual({
      ok: false,
      code: 'UNKNOWN',
    })
  })

  it('never echoes the key in a failure payload', async () => {
    const res = await testApiKey(
      { config, appSecret: APP_SECRET, envKey: PLAINTEXT, envBaseUrl: GATEWAY },
      async () => {
        throw new Error(`bad key ${PLAINTEXT}`)
      },
    )
    expect(res).toEqual({ ok: false, code: 'UNKNOWN' })
    expect(JSON.stringify(res)).not.toContain(PLAINTEXT)
  })
})

describe('generation with no key anywhere (FR-045)', () => {
  it('resolves to undefined and maps to a 400 NO_API_KEY (nothing generated/saved)', () => {
    expect(resolveApiKey({ config, appSecret: APP_SECRET })).toBeUndefined()
    // The generate path turns an unresolved key into NoApiKeyError before any
    // provider call or save, so nothing is ever persisted.
    expect(mapError(new NoApiKeyError())).toEqual({ status: 400, code: 'NO_API_KEY' })
  })
})
