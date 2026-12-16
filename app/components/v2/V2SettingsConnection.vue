<script setup lang="ts">
// Connection section of v2 Settings (#147, Paper "Section — Kapcsolat" card): the API key,
// the Gateway URL and the connection status line. Nothing has a Save button: the key saves
// on Enter / blur of its Replace input, and each save drives the shared "Saved
// automatically" indicator through `track`; the Gateway URL saves on Enter / blur too.
// The requests are the old modal's (useSettings).
import { parseBaseUrl } from '#core/client'

const { t } = useI18n()
const {
  status,
  baseUrlStatus,
  baseUrlDraft,
  saving,
  error,
  baseUrlError,
  load,
  setKey,
  clearKey,
  setBaseUrl,
  clearBaseUrl,
  testing,
  testKey,
} = useSettings()
const gateway = useGatewayStatus()
const { track } = useSettingsSaveStatus()

onMounted(load)

// The save running now, if any: Retest waits for it (see retest).
const pendingSave = ref<Promise<boolean> | null>(null)

/**
 * Run one save through the indicator (a save that reports failure becomes an error there)
 * and remember it as the pending save until it settles. Resolves to whether it worked.
 */
async function tracked(save: () => Promise<boolean>): Promise<boolean> {
  const running = track(async () => {
    if (!(await save())) throw new Error('save failed')
    return true
  }).catch(() => false)
  pendingSave.value = running
  try {
    return await running
  } finally {
    if (pendingSave.value === running) pendingSave.value = null
  }
}

// ── API key ────────────────────────────────────────────────────────────────────────
const storageDisabled = computed(() => status.value?.secretConfigured === false)
const replacing = ref(false)
const keyDraft = ref('')
const keyInput = useTemplateRef<{ inputRef?: HTMLInputElement }>('keyInput')

async function startReplace() {
  if (storageDisabled.value) return
  error.value = null
  keyDraft.value = ''
  replacing.value = true
  await nextTick()
  keyInput.value?.inputRef?.focus()
}

function cancelReplace() {
  replacing.value = false
  keyDraft.value = ''
  error.value = null
}

// Enter and blur both land here; blur also follows Enter once the input goes away, so a
// commit already running (or a closed input) is a no-op. An empty input just closes.
async function commitKey() {
  if (!replacing.value || saving.value) return
  const key = keyDraft.value.trim()
  if (!key) {
    cancelReplace()
    return
  }
  if (await tracked(() => setKey(key))) {
    replacing.value = false
    keyDraft.value = ''
  }
}

// ── Gateway URL ────────────────────────────────────────────────────────────────────
// An invalid URL is caught here, before any request, so it shows only as the field error
// and never reaches the indicator. Leaving the URL as it is saves nothing; emptying it
// clears the app setting (back to the environment URL or the default), when there is one.
async function commitUrl() {
  if (saving.value) return
  const raw = baseUrlDraft.value.trim()
  const shown = baseUrlStatus.value?.baseUrl ?? ''
  if (!raw) {
    baseUrlError.value = null
    if (baseUrlStatus.value?.source === 'ui') await tracked(async () => {
      await clearBaseUrl()
      return baseUrlError.value === null
    })
    else baseUrlDraft.value = shown
    return
  }
  let parsed: string | undefined
  try {
    parsed = parseBaseUrl(raw)
  } catch {
    baseUrlError.value = t('settings.openaiKey.errors.invalidBaseUrl')
    return
  }
  baseUrlError.value = null
  if (parsed === shown) {
    baseUrlDraft.value = shown
    return
  }
  await tracked(() => setBaseUrl(raw))
}

// ── Status line ────────────────────────────────────────────────────────────────────
// The last Gateway check (a test here, or a generation) with its age. Nothing tests on
// its own; only the age label follows a local clock, refreshed every 30 s.
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  now.value = Date.now()
  clock = setInterval(() => (now.value = Date.now()), 30_000)
})
onBeforeUnmount(() => clearInterval(clock))

const statusText = computed(() => {
  if (gateway.state.value === 'unknown') return t('shell.settings.connection.status.notChecked')
  return gateway.state.value === 'ok'
    ? t('shell.settings.connection.status.ok')
    : t(`settings.openaiKey.testCodes.${gateway.reason.value ?? 'UNKNOWN'}`)
})
const checkedAgo = computed(() => {
  const at = gateway.checkedAt.value
  if (at === null || gateway.state.value === 'unknown') return ''
  const minutes = Math.max(0, Math.floor((now.value - at) / 60_000))
  if (minutes < 1) return t('shell.settings.connection.status.checkedNow')
  if (minutes < 60) return t('shell.settings.connection.status.checkedMinutes', { n: minutes }, minutes)
  const hours = Math.floor(minutes / 60)
  return t('shell.settings.connection.status.checkedHours', { n: hours }, hours)
})
const STATUS_DOT: Record<string, string> = { ok: 'bg-success', error: 'bg-error', unknown: 'bg-muted' }

// Tests the saved key and URL. A click on Retest blurs the field being edited first, so
// the save that blur started is awaited: the test must see what the user just typed.
async function retest() {
  if (testing.value) return
  await pendingSave.value
  await testKey()
  now.value = Date.now()
}

const removeOpen = ref(false)
async function confirmRemove() {
  removeOpen.value = false
  await tracked(async () => {
    await clearKey()
    return error.value === null
  })
}
</script>

<template>
  <div class="flex flex-col rounded-lg border border-default bg-default">
    <!-- API key -->
    <div class="flex items-start gap-4 border-b border-default px-6 py-5">
      <div class="flex w-40 shrink-0 flex-col gap-[3px] pt-[11px]">
        <span class="text-sm leading-[18px] font-semibold text-highlighted">{{ t('shell.settings.connection.apiKey') }}</span>
        <span v-if="status?.configured" data-test="key-source" class="text-xs leading-4 text-muted">
          {{ t(`settings.openaiKey.source.${status.source}`) }}
        </span>
      </div>
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <div class="flex items-center gap-4">
          <UFormField
            v-if="replacing"
            :label="t('shell.settings.connection.keyInputLabel')"
            :ui="{ label: 'sr-only' }"
            :error="error ?? false"
            class="min-w-0 flex-1"
          >
            <UInput
              ref="keyInput"
              v-model="keyDraft"
              data-test="key-input"
              type="password"
              autocomplete="off"
              size="lg"
              :placeholder="t('settings.openaiKey.placeholder')"
              :disabled="saving"
              :ui="{ base: 'font-mono' }"
              class="w-full"
              @keydown.enter.prevent="commitKey"
              @keydown.esc.prevent="cancelReplace"
              @blur="commitKey"
            />
            <template v-if="error" #error>
              <span role="alert">{{ error }}</span>
            </template>
          </UFormField>
          <p
            v-else
            data-test="key-status"
            class="flex h-10 min-w-0 flex-1 items-center truncate rounded-md bg-elevated px-3 font-mono text-sm"
            :class="status?.configured ? 'text-highlighted' : 'text-muted'"
          >
            {{ status?.configured ? status.masked : t('shell.settings.connection.keyNotSet') }}
          </p>
          <template v-if="!replacing">
            <UButton
              data-test="key-replace"
              color="neutral"
              variant="outline"
              size="lg"
              :disabled="storageDisabled || !status"
              @click="startReplace"
            >
              {{ status?.configured ? t('shell.settings.connection.replace') : t('shell.settings.connection.set') }}
            </UButton>
            <UButton
              v-if="status?.source === 'ui' && !storageDisabled"
              data-test="key-clear"
              color="error"
              variant="link"
              size="lg"
              class="px-1"
              :disabled="saving"
              @click="removeOpen = true"
            >
              {{ t('shell.settings.connection.remove') }}
            </UButton>
          </template>
        </div>
        <p v-if="storageDisabled" data-test="key-storage-disabled" class="text-xs leading-4 text-warning">
          {{ t('shell.settings.connection.storageDisabled') }}
        </p>
        <p v-if="error && !replacing" data-test="key-error" role="alert" class="text-xs leading-4 text-error">{{ error }}</p>
      </div>
    </div>

    <!-- Gateway URL -->
    <div class="flex items-start gap-4 border-b border-default px-6 py-5">
      <div class="flex w-40 shrink-0 flex-col gap-[3px] pt-[11px]">
        <label for="v2-gateway-url" class="text-sm leading-[18px] font-semibold text-highlighted">
          {{ t('shell.settings.connection.gatewayUrl') }}
        </label>
        <span data-test="base-url-status" class="text-xs leading-4 text-muted">
          {{ t(`settings.openaiKey.source.${baseUrlStatus?.source ?? 'none'}`) }}
        </span>
      </div>
      <UFormField :error="baseUrlError ?? false" class="min-w-0 flex-1">
        <UInput
          id="v2-gateway-url"
          v-model="baseUrlDraft"
          data-test="base-url-input"
          type="url"
          autocomplete="off"
          size="lg"
          :placeholder="t('settings.openaiKey.baseUrlPlaceholder')"
          :disabled="saving"
          :ui="{ base: 'font-mono' }"
          class="w-full"
          @keydown.enter.prevent="commitUrl"
          @blur="commitUrl"
        />
        <template v-if="baseUrlError" #error>
          <span data-test="base-url-error" role="alert">{{ baseUrlError }}</span>
        </template>
      </UFormField>
    </div>

    <!-- Connection status -->
    <div class="flex items-center gap-2.5 px-6 py-4">
      <!-- Native dot: UChip marks another element, there is none here. -->
      <span class="size-2 shrink-0 rounded-full" :class="STATUS_DOT[gateway.state.value]" />
      <p
        data-test="connection-status"
        :data-state="gateway.state.value"
        role="status"
        class="min-w-0 flex-1 text-sm leading-4 text-highlighted"
      >{{ statusText }}<span v-if="checkedAgo" class="text-muted"> · {{ checkedAgo }}</span></p>
      <UButton
        data-test="key-test"
        color="neutral"
        variant="link"
        class="px-0 font-semibold text-highlighted"
        :loading="testing"
        @click="retest"
      >
        {{ t('shell.settings.connection.status.retest') }}
      </UButton>
    </div>

    <V2ConfirmDialog
      :open="removeOpen"
      :title="t('shell.settings.connection.removeConfirm.title')"
      :message="t('shell.settings.connection.removeConfirm.message')"
      :confirm-label="t('shell.settings.connection.removeConfirm.confirm')"
      :cancel-label="t('shell.settings.connection.removeConfirm.cancel')"
      icon="i-lucide-key-round"
      tone="error"
      @confirm="confirmRemove"
      @cancel="removeOpen = false"
    />
  </div>
</template>
