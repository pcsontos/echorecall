import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineEventHandler, readBody, setResponseStatus } from 'h3'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption } from './select-menu'

// #123: running a Generate from the Queue panel, tested at the page seam (#113): mount
// /generate and fake only the HTTP API. The faked POST /api/generations holds every
// request until the test settles it by hand, so the test sets the order of events
// (item 1 running → stop requested → done).

registerEndpoint('/api/tts/catalog', () => ({
  voices: [
    { id: 'nova', label: 'Nova', source: 'builtin' },
    { id: 'coral', label: 'Coral', source: 'builtin' },
  ],
  models: [{ id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' }],
  voicesByModel: {},
  rates: {},
}))
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: {} }))
registerEndpoint('/api/settings/generation-defaults', () => ({
  generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'mp3' },
}))

type Outcome = { ok: true } | { ok: false; status: number; code: string; message: string }
type PostedBody = { text: string; voiceId: string; metadata: Record<string, unknown> }
interface Pending { body: PostedBody; settle: (o: Outcome) => void }

let posted: PostedBody[] = []
let pending: Pending[] = []
let nextId = 0
registerEndpoint('/api/generations', {
  method: 'POST',
  handler: defineEventHandler(async (event) => {
    const body = await readBody<PostedBody>(event)
    posted.push(body)
    const outcome = await new Promise<Outcome>((resolve) => pending.push({ body, settle: resolve }))
    if (outcome.ok) {
      nextId++
      return { id: `gen-${nextId}`, audioUrl: `/api/generations/gen-${nextId}/audio` }
    }
    setResponseStatus(event, outcome.status)
    return { error: { code: outcome.code, message: outcome.message } }
  }),
})

let wrapper: VueWrapper | undefined
beforeEach(() => {
  posted = []
  pending = []
})
afterEach(() => {
  // Never leave a request hanging into the next test.
  for (const p of pending) p.settle({ ok: true })
  wrapper?.unmount()
  wrapper = undefined
  localStorage.clear()
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(GeneratePage) }),
})

async function settle() {
  for (let i = 0; i < 6; i++) {
    await flushPromises()
    await new Promise((r) => setTimeout(r, 1))
  }
}

async function mountPage(options: { attachTo?: HTMLElement } = {}) {
  wrapper = await mountSuspended(Host, options)
  await settle()
  return wrapper
}

async function addText(w: VueWrapper, text: string) {
  await w.find('[data-test="add-text-input"]').setValue(text)
  await w.find('[data-test="add-text-submit"]').trigger('click')
  await flushPromises()
}

/** Settle the oldest held POST and let the page react. */
async function answer(outcome: Outcome = { ok: true }) {
  await settle()
  const next = pending.shift()
  if (!next) throw new Error('no POST /api/generations is waiting')
  next.settle(outcome)
  await settle()
}

// Each Queue item, by the text it was added with.
const rowTexts = (w: VueWrapper) =>
  w.findAll('[data-test="queue-row"]').map((r) => r.text().match(/(first|second|third)/)![0])
const generateButton = (w: VueWrapper) => w.find('[data-test="action-generate"]')

describe('Generate: run the Queue (#123)', () => {
  it('generates the selected Queue items only, and the button counts them', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')
    expect(generateButton(w).text()).toBe('3 felvétel generálása')

    await w.findAll('[data-test="queue-row-checkbox"]')[0]!.trigger('click')
    await w.findAll('[data-test="queue-row-checkbox"]')[2]!.trigger('click')
    await flushPromises()
    expect(generateButton(w).text()).toBe('2 felvétel generálása')

    await generateButton(w).trigger('click')
    await answer()
    await answer()

    expect(posted.map((b) => b.text)).toEqual(['first', 'third'])
    expect(rowTexts(w)).toEqual(['second'])
  })

  it('"Number from" renumbers the track numbers of the run', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    const stepper = w.find('[data-test="start-track-input"]')
    // The stepper is named by its visible label.
    expect(w.find(`label[for="${stepper.attributes('id')}"]`).text()).toBe('Számozás innen')
    await stepper.setValue('7')
    await stepper.trigger('blur')
    await flushPromises()

    await generateButton(w).trigger('click')
    await answer()
    await answer()

    expect(posted.map((b) => b.metadata.track)).toEqual(['7', '8'])
  })
})

// The dialog teleports to <body>, so its text is read there (every test unmounts its page,
// which closes its dialog); its buttons are reached through this page's own component tree.
const dialog = () => document.body.querySelector<HTMLElement>('[data-test="progress-modal"]')
const inDialog = (test: string) => dialog()?.querySelector<HTMLElement>(`[data-test="${test}"]`) ?? null
const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim()
// Each item of the run as read aloud: "name: state".
const dialogItems = () => [...(dialog()?.querySelectorAll('[data-test="progress-item"]') ?? [])].map(text)
const dialogButton = (test: string) => {
  const button = wrapper!.findAllComponents({ name: 'UButton' }).find((b) => b.attributes('data-test') === test)
  return button?.exists() ? button : undefined
}
async function click(test: string) {
  const button = dialogButton(test)
  if (!button) throw new Error(`no ${test} button`)
  await button.trigger('click')
  await settle()
}

describe('Generate: progress, stop and done dialogs (#123)', () => {
  it('shows the run item by item, stops after the current item on confirm, then sums up', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')

    await generateButton(w).trigger('click')
    await settle()
    // Item 1 is running.
    expect(dialog()?.getAttribute('aria-labelledby')).toBeTruthy()
    expect(dialog()?.textContent).toContain('Generálás folyamatban')
    expect(inDialog('progress-count')?.textContent?.trim()).toBe('1 / 3')
    expect(inDialog('progress-current')?.textContent).toContain('first')
    expect(dialogItems()).toEqual(['first: generálás…', 'second: várakozik', 'third: várakozik'])

    // Stop asks first, inline; "Continue" keeps the run going.
    await click('progress-close')
    expect(inDialog('progress-cancel-confirm')?.textContent).toContain('Leállítod a generálást?')
    await click('progress-cancel-confirm-no')
    expect(inDialog('progress-cancel-confirm')).toBeNull()

    // Stop requested while item 1 is still in flight: it finishes, nothing else starts.
    await click('progress-close')
    await click('progress-cancel-confirm-yes')
    await answer()

    expect(posted.map((b) => b.text)).toEqual(['first'])
    expect(pending).toHaveLength(0)
    expect(dialog()?.textContent).toContain('Generálás leállítva')
    expect(inDialog('progress-summary')?.textContent?.trim()).toBe('1 sikeres · 0 sikertelen · 2 kimaradt')
    expect(dialogItems()).toEqual(['first: kész', 'second: kimaradt', 'third: kimaradt'])
    expect(rowTexts(w)).toEqual(['second', 'third'])

    await click('progress-close')
    expect(dialog()).toBeNull()
  })

  it('the done dialog sums up a finished run with its failures', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')

    await generateButton(w).trigger('click')
    await answer()
    await answer({ ok: false, status: 429, code: 'RATE_LIMITED', message: 'Rate limit reached' })

    expect(dialog()?.textContent).toContain('Generálás kész')
    expect(inDialog('progress-count')?.textContent?.trim()).toBe('1 / 2')
    expect(inDialog('progress-summary')?.textContent?.trim()).toBe('1 sikeres · 1 sikertelen · 0 kimaradt')
    expect(dialogItems()).toEqual(['first: kész', 'second: Rate limit reached'])
    expect(inDialog('progress-failed-item')?.textContent).toBe('Rate limit reached')
  })

  it('makes the page inert while the run is in progress', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')

    await generateButton(w).trigger('click')
    await settle()
    // ✕, the checkboxes and the "⋯" menu (Clear queue) cannot be reached: they are inert.
    const inert = (test: string) => w.find(`[data-test="${test}"]`).element.closest('[inert]') !== null
    expect(inert('remove-item')).toBe(true)
    expect(inert('queue-row-checkbox')).toBe(true)
    expect(inert('queue-more')).toBe(true)

    await answer()
    expect(inert('remove-item')).toBe(true)
    await answer()
    await addText(w, 'later')
    expect(inert('remove-item')).toBe(false)
  })
})

describe('Generate: a failed Queue item and its Retry (#123)', () => {
  it('keeps a failed Queue item with a red Status dot, its error and a Retry that generates only it', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await generateButton(w).trigger('click')
    await answer()
    await answer({ ok: false, status: 502, code: 'PROVIDER_UNAVAILABLE', message: 'The speech provider is unavailable.' })
    await click('progress-close')
    await addText(w, 'third')

    expect(rowTexts(w)).toEqual(['second', 'third'])
    const failed = w.findAll('[data-test="queue-row"]')[0]!
    expect(failed.find('[data-test="queue-row-status"]').attributes('aria-label')).toBe('Sikertelen')
    expect(failed.find('[data-test="queue-row-error"]').text()).toBe('The speech provider is unavailable.')
    const queued = w.findAll('[data-test="queue-row"]')[1]!
    expect(queued.find('[data-test="queue-row-status"]').attributes('aria-label')).toBe('Sorban áll')
    expect(queued.find('[data-test="queue-row-retry"]').exists()).toBe(false)

    posted = []
    const retry = failed.find('[data-test="queue-row-retry"]')
    expect(retry.text()).toBe('Újrapróbálás')
    await retry.trigger('click')
    await settle()
    expect(dialogItems()).toEqual(['second: generálás…'])
    await answer()

    expect(posted.map((b) => b.text)).toEqual(['second'])
    expect(rowTexts(w)).toEqual(['third'])
  })

  it('a failed Queue item takes a working voice from the voice bar and is retried with it', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await generateButton(w).trigger('click')
    await answer({ ok: false, status: 400, code: 'provider_error', message: 'Unknown voice' })
    await click('progress-close')

    await pickOption(w, 'voice', 'coral')
    await w.find('[data-test="queue-row-checkbox"]').trigger('click')
    await settle()
    await w.find('[data-test="queue-apply-voice-bar"]').trigger('click')
    await settle()
    // The failed item shows the settings the retry will use.
    expect(w.find('[data-test="queue-row"]').text()).toContain('Coral · mp3')
    await w.find('[data-test="queue-row-retry"]').trigger('click')
    await answer()

    expect(posted.map((b) => b.voiceId)).toEqual(['nova', 'coral'])
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
  })

  it('"Retry" in the done dialog generates the run\'s failed Queue items again, and only those', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await addText(w, 'third')
    const busy = { ok: false as const, status: 429, code: 'RATE_LIMITED', message: 'Rate limit reached' }
    await generateButton(w).trigger('click')
    await answer(busy)
    await answer()
    await answer(busy)
    expect(dialogButton('progress-retry-failed')?.text()).toBe('Újrapróbálás')

    posted = []
    await click('progress-retry-failed')
    expect(dialog()?.textContent).toContain('Generálás folyamatban')
    expect(dialogItems()).toEqual(['first: generálás…', 'third: várakozik'])
    await answer()
    await answer()

    expect(posted.map((b) => b.text)).toEqual(['first', 'third'])
    expect(inDialog('progress-summary')?.textContent?.trim()).toBe('2 sikeres · 0 sikertelen · 0 kimaradt')
    expect(dialogButton('progress-retry-failed')).toBeUndefined()
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
  })

  it('a retried Queue item keeps the track number of its first attempt', async () => {
    const w = await mountPage()
    await addText(w, 'first')
    await addText(w, 'second')
    await generateButton(w).trigger('click')
    await answer()
    await answer({ ok: false, status: 429, code: 'RATE_LIMITED', message: 'Rate limit reached' })
    expect(posted.map((b) => b.metadata.track)).toEqual(['1', '2'])
    await click('progress-close')

    // "first" has left the Queue, so "second" now sits at the top: it must stay track 2.
    posted = []
    await w.find('[data-test="queue-row-retry"]').trigger('click')
    await answer()
    expect(posted.map((b) => b.metadata.track)).toEqual(['2'])
    expect(posted[0]!.metadata.title).toBe('second')
  })
})

// Ported from the old Generate page at the cutover (#152).
describe('Generate: Title and Track derived at the run', () => {
  it('sends the text as Title (120 characters at most, cut at the first line break) and the Queue position as Track', async () => {
    const w = await mountPage()
    const long = 'x'.repeat(130)
    const multiline = 'First line of the script\nSecond line stays out of the title'
    await addText(w, 'short text')
    await addText(w, long)
    await addText(w, multiline)

    await generateButton(w).trigger('click')
    await answer()
    await answer()
    await answer()

    const sent = (text: string) => posted.find((b) => b.text === text)!.metadata
    expect(sent('short text')).toMatchObject({ title: 'short text', track: '1' })
    expect(sent(long)).toMatchObject({ title: `${'x'.repeat(120)}…`, track: '2' })
    expect(sent(multiline)).toMatchObject({ title: 'First line of the script', track: '3' })
  })
})
