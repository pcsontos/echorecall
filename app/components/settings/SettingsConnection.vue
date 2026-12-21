<script setup lang="ts">
// Connection section of Settings (#147, Paper "Section — Kapcsolat" card): the API key,
// the Gateway URL and the connection status line. Nothing has a Save button: the key saves
// on Enter / blur of its Replace input, and each save drives the shared "Saved
// automatically" indicator through `trackSave`; the Gateway URL saves on Enter / blur too.
// The requests go through useSettings.
import type { Ref } from 'vue'
import { parseBaseUrl } from '#core/client'

/** The address or the key was saved or removed, or the connection retested (#242). */
const emit = defineEmits<{ changed: [] }>()

const { t } = useI18n()
const {
  status,
  baseUrlStatus,
  baseUrlDraft,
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
const { trackSave } = useSettingsSaveStatus()

onMounted(load)

// The saves running now: Retest waits for them (see retest).
const pendingSaves = new Set<Promise<boolean>>()
// Each field has its own in-flight flag (useSettings' `saving` is shared by both), so a key
// save never blocks or disables the Gateway URL field, nor the other way round.
const keySaving = ref(false)
const urlSaving = ref(false)

/**
 * Run one save of a field through the indicator (a save that reports failure becomes an
 * error there), with the field's flag set until it settles. Resolves to whether it worked.
 */
async function tracked(flag: Ref<boolean>, save: () => Promise<boolean>): Promise<boolean> {
  flag.value = true
  const running = trackSave(save)
  pendingSaves.add(running)
  try {
    const ok = await running
    if (ok) emit('changed')
    return ok
  } finally {
    pendingSaves.delete(running)
    flag.value = false
  }
}

// ── API key ────────────────────────────────────────────────────────────────────────
const storageDisabled = computed(() => status.value?.secretConfigured === false)
const replacing = ref(false)
const keyDraft = ref('')
// The key the server just refused: leaving the field again does not resend it (Enter does).
let rejectedKey: string | null = null
const keyInput = useTemplateRef<{ inputRef?: HTMLInputElement }>('keyInput')

async function startReplace() {
  if (storageDisabled.value) return
  error.value = null
  keyDraft.value = ''
  rejectedKey = null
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
async function commitKey(via: 'enter' | 'blur') {
  if (!replacing.value || keySaving.value) return
  const key = keyDraft.value.trim()
  if (!key) {
    cancelReplace()
    return
  }
  if (via === 'blur' && key === rejectedKey) return
  if (await tracked(keySaving, () => setKey(key))) {
    replacing.value = false
    keyDraft.value = ''
    rejectedKey = null
  } else {
    rejectedKey = key
  }
}

// ── Gateway URL ────────────────────────────────────────────────────────────────────
// The address is required (#239): with none, the source column says so and a help line
// stands under the field; right after the saved one is cleared, a field error instead.
const addressMissing = computed(() => baseUrlStatus.value?.source === 'none')

// An invalid URL is caught here, before any request, so it shows only as the field error
// and never reaches the indicator. Leaving the URL as it is saves nothing; emptying it
// clears the app setting (back to the environment URL, or to none), when there is one.
async function commitUrl() {
  if (urlSaving.value) return
  const raw = baseUrlDraft.value.trim()
  const shown = baseUrlStatus.value?.baseUrl ?? ''
  if (!raw) {
    baseUrlError.value = null
    if (baseUrlStatus.value?.source === 'ui') {
      const cleared = await tracked(urlSaving, async () => {
        await clearBaseUrl()
        return baseUrlError.value === null
      })
      if (cleared && addressMissing.value) baseUrlError.value = t('shell.settings.connection.gatewayRequired')
    } else baseUrlDraft.value = shown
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
  await tracked(urlSaving, () => setBaseUrl(raw))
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
  if (gateway.state.value === 'missing') return t('shell.gateway.missing')
  if (gateway.state.value === 'unknown') return t('shell.settings.connection.status.notChecked')
  return gateway.state.value === 'ok'
    ? t('shell.settings.connection.status.ok')
    : t(`settings.openaiKey.testCodes.${gateway.reason.value ?? 'UNKNOWN'}`)
})
const checkedAgo = computed(() => {
  const at = gateway.checkedAt.value
  if (at === null || gateway.state.value === 'unknown' || gateway.state.value === 'missing') return ''
  const minutes = Math.max(0, Math.floor((now.value - at) / 60_000))
  if (minutes < 1) return t('shell.settings.connection.status.checkedNow')
  if (minutes < 60) return t('shell.settings.connection.status.checkedMinutes', { n: minutes }, minutes)
  const hours = Math.floor(minutes / 60)
  return t('shell.settings.connection.status.checkedHours', { n: hours }, hours)
})

// Tests the saved key and URL. A click on Retest blurs the field being edited first, so
// the save that blur started is awaited: the test must see what the user just typed.
async function retest() {
  if (testing.value) return
  await Promise.all(pendingSaves)
  await testKey()
  emit('changed')
  now.value = Date.now()
}

const removeOpen = ref(false)
async function confirmRemove() {
  removeOpen.value = false
  await tracked(keySaving, async () => {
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
              :disabled="keySaving"
              :ui="{ base: 'h-10 font-mono' }"
              class="w-full"
              @keydown.enter.prevent="commitKey('enter')"
              @keydown.esc.prevent="cancelReplace"
              @blur="commitKey('blur')"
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
              :disabled="keySaving"
              @click="removeOpen = true"
            >
              {{ t('shell.settings.connection.remove') }}
            </UButton>
          </template>
        </div>
        <p v-if="storageDisabled" data-test="key-storage-disabled" class="text-xs leading-4 text-warning">
          {{ t('shell.settings.connection.storageDisabled') }}
        </p>
        <!-- Not a field error: the input is closed here (a failed load or Remove), so the
             message stands under the row instead of in UFormField's #error slot. -->
        <p v-if="error && !replacing" data-test="key-error" role="alert" class="text-xs leading-4 text-error">{{ error }}</p>
      </div>
    </div>

    <!-- Gateway URL -->
    <div class="flex items-start gap-4 border-b border-default px-6 py-5">
      <div class="flex w-40 shrink-0 flex-col gap-[3px] pt-[11px]">
        <!-- The label column is the row's own (Paper), so a native label names the input
             here rather than UFormField's label slot above the field. -->
        <label for="gateway-url" class="text-sm leading-[18px] font-semibold text-highlighted">
          {{ t('shell.settings.connection.gatewayUrl') }}
        </label>
        <!-- No source while the status is unknown (not loaded, or the load failed). -->
        <span v-if="baseUrlStatus" data-test="base-url-status" class="text-xs leading-4 text-muted">
          {{ addressMissing ? t('shell.settings.connection.required') : t(`settings.openaiKey.source.${baseUrlStatus.source}`) }}
        </span>
      </div>
      <UFormField
        :error="baseUrlError ?? false"
        :help="addressMissing ? t('shell.settings.connection.gatewayHelp') : undefined"
        :ui="{ help: 'text-[13px] leading-[18px]' }"
        class="min-w-0 flex-1"
      >
        <UInput
          id="gateway-url"
          v-model="baseUrlDraft"
          data-test="base-url-input"
          type="url"
          autocomplete="off"
          size="lg"
          :placeholder="t('settings.openaiKey.baseUrlPlaceholder')"
          :disabled="urlSaving"
          :ui="{ base: 'h-10 font-mono' }"
          class="w-full"
          @keydown.enter.prevent="commitUrl"
          @blur="commitUrl"
        />
        <template v-if="baseUrlError" #error>
          <span data-test="base-url-error" role="alert">{{ baseUrlError }}</span>
        </template>
        <template v-if="addressMissing" #help="{ help }">
          <span data-test="base-url-help">{{ help }}</span>
        </template>
      </UFormField>
    </div>

    <!-- Connection status -->
    <div class="flex items-center gap-2.5 px-6 py-4">
      <!-- Native dot: UChip marks another element, there is none here. -->
      <span class="size-2 shrink-0 rounded-full" :class="GATEWAY_DOT_CLASS[gateway.state.value]" />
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
        class="-mr-1.5 px-1.5 font-semibold text-highlighted"
        :loading="testing"
        :disabled="gateway.state.value === 'missing'"
        :ui="{ base: 'disabled:opacity-50' }"
        @click="retest"
      >
        {{ t('shell.settings.connection.status.retest') }}
      </UButton>
    </div>

    <ConfirmDialog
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
