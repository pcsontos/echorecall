import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { UApp } from '#components'
import GeneratePage from '~/pages/generate.vue'
import { pickOption } from './select-menu'

// #125: queue files (Save / Load queue) and batch import on Generate, tested at the page
// seam (#113): mount /generate and fake only the HTTP API. A download is observed where
// it leaves the page (the anchor click); a picked file is handed to the hidden file input.

const catalog = {
  voices: [
    { id: 'coral', label: 'Coral', source: 'builtin' },
    { id: 'nova', label: 'Nova', source: 'builtin' },
    { id: '9c0d6e10', label: 'Magyar próba', source: 'gateway' },
  ],
  models: [
    { id: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', source: 'builtin', provider: 'openai' },
    { id: 'tts-1', label: 'tts-1', source: 'builtin', provider: 'openai' },
    { id: 'voicestudio-omnivoice', label: 'voicestudio-omnivoice', source: 'gateway', provider: 'voicestudio' },
  ],
  voicesByModel: {
    'voicestudio-omnivoice': [{ id: '9c0d6e10', label: 'Magyar próba', source: 'gateway' }],
  },
  rates: {},
}
registerEndpoint('/api/tts/catalog', () => catalog)
registerEndpoint('/api/settings/defaults', () => ({ defaultTags: { artist: 'Base artist' } }))
// When set, GET /api/settings/generation-defaults waits until the test releases it.
let configuredGate: Promise<void> | undefined
registerEndpoint('/api/settings/generation-defaults', async () => {
  await configuredGate
  return { generationDefaults: { voiceId: 'nova', model: 'tts-1', format: 'flac' } }
})
registerEndpoint('/api/generations', () => ({ generations: [], total: 0, page: 1, pageSize: 5 }))

let wrapper: VueWrapper | undefined
beforeEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  configuredGate = undefined
  localStorage.clear()
})

const Host = defineComponent({
  setup: () => () => h(UApp, null, { default: () => h(GeneratePage) }),
})

async function settle() {
  for (let i = 0; i < 6; i++) await flushPromises()
}

async function mountPage() {
  wrapper = await mountSuspended(Host, { attachTo: document.body })
  await settle()
  return wrapper
}

async function addText(w: VueWrapper, text: string) {
  await w.find('[data-test="add-text-input"]').setValue(text)
  await w.find('[data-test="add-text-submit"]').trigger('click')
  await flushPromises()
}

const rowTexts = (w: VueWrapper) =>
  w.findAll('[data-test="queue-row-text"]').map((p) => p.text())

/** Click a button by its data-test, found through this wrapper (dialogs teleport to <body>). */
async function click(w: VueWrapper, dataTest: string) {
  await w.findAllComponents({ name: 'UButton' }).find((b) => b.attributes('data-test') === dataTest)!.trigger('click')
  await settle()
}

/** Open the Queue panel's "⋯" menu and return the menu item that holds `dataTest`. */
async function menuItem(w: VueWrapper, dataTest: string): Promise<HTMLElement> {
  await w.find('[data-test="queue-more"]').trigger('keydown', { key: 'Enter' })
  await settle()
  // The menu teleports to <body>: reach it through this wrapper's own component tree.
  const menu = w.findComponent({ name: 'DropdownMenuContent' })
  return menu.find(`[data-test="${dataTest}"]`).element.closest<HTMLElement>('[role="menuitem"]')!
}

/** Record the downloads the page starts (anchor clicks), without navigating. */
function captureDownloads() {
  const downloads: { href: string; download: string }[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ href: this.href, download: this.download })
  })
  return downloads
}

describe('Generate: Save queue (#125)', () => {
  it('downloads the current Queue as a queue file', async () => {
    const w = await mountPage()
    await addText(w, 'first line')
    await addText(w, 'second line')
    const downloads = captureDownloads()

    const save = await menuItem(w, 'action-save-queue')
    expect(save.textContent).toContain('Sor mentése')
    save.click()
    await settle()

    expect(downloads).toHaveLength(1)
    expect(downloads[0]!.download).toBe('echorecall-queue.echoqueue.json')
    const doc = JSON.parse(decodeURIComponent(downloads[0]!.href.split(',')[1]!))
    expect(doc).toMatchObject({ schema: 'echorecall.queue', version: 1 })
    expect(doc.items.map((i: { text: string }) => i.text)).toEqual(['first line', 'second line'])
    expect(doc.items[0]).toMatchObject({ voiceId: 'nova', model: 'tts-1', format: 'flac' })
  })
})

function queueFile(texts: string[]): File {
  return new File([JSON.stringify({
    schema: 'echorecall.queue',
    version: 1,
    items: texts.map((text) => ({
      text, voiceId: 'coral', model: 'gpt-4o-mini-tts', format: 'mp3', metadata: { album: 'Saved' }, source: 'text',
    })),
  })], 'saved.echoqueue.json', { type: 'application/json' })
}

/** Hand `file` to the page's hidden file input, as the browser's file picker would. */
async function pick(w: VueWrapper, input: string, file: File) {
  const el = w.find(`[data-test="${input}"]`)
  Object.defineProperty(el.element, 'files', { configurable: true, value: [file] })
  await el.trigger('change')
  await settle()
}

const dialog = (name: string) => document.body.querySelector<HTMLElement>(`[data-test="${name}"]`)

describe('Generate: Load queue (#125)', () => {
  it('opens the file picker from the "⋯" menu and restores a saved Queue onto an empty one', async () => {
    const w = await mountPage()
    const pickerClick = vi.spyOn(w.find('[data-test="queue-file-input"]').element as HTMLInputElement, 'click')

    const load = await menuItem(w, 'action-load-queue')
    expect(load.textContent).toContain('Sor betöltése')
    load.click()
    await settle()
    expect(pickerClick).toHaveBeenCalledOnce()

    await pick(w, 'queue-file-input', queueFile(['saved one', 'saved two']))

    expect(rowTexts(w)).toEqual(['saved one', 'saved two'])
    expect(w.find('[data-test="queue-row"]').text()).toContain('Coral')
    expect(dialog('confirm-dialog')).toBeNull()
  })

  it('asks before replacing a non-empty Queue; cancel leaves it untouched', async () => {
    const w = await mountPage()
    await addText(w, 'keep me')

    await pick(w, 'queue-file-input', queueFile(['loaded row']))

    const confirm = dialog('confirm-dialog')
    expect(confirm).not.toBeNull()
    expect(confirm!.textContent).toContain('Lecseréled a jelenlegi sort?')
    expect(confirm!.textContent).toContain('1 tétel')
    await click(w, 'confirm-cancel')

    expect(dialog('confirm-dialog')).toBeNull()
    expect(rowTexts(w)).toEqual(['keep me'])
  })

  it('replaces the Queue once the user confirms', async () => {
    const w = await mountPage()
    await addText(w, 'keep me')
    await addText(w, 'and me')

    await pick(w, 'queue-file-input', queueFile(['loaded row']))
    expect(dialog('confirm-dialog')!.textContent).toContain('2 tétel')
    expect(dialog('confirm-ok')!.textContent).toContain('Sor cseréje')
    await click(w, 'confirm-ok')

    expect(dialog('confirm-dialog')).toBeNull()
    expect(rowTexts(w)).toEqual(['loaded row'])
  })

  it('shows why a file is not a queue file and leaves the Queue alone', async () => {
    const w = await mountPage()
    await addText(w, 'keep me')

    await pick(w, 'queue-file-input', new File(['{"schema":"something.else"}'], 'x.json'))

    const alert = w.find('[data-test="queue-import-error"]')
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('nem EchoRecall listafájl')
    expect(rowTexts(w)).toEqual(['keep me'])
    expect(dialog('confirm-dialog')).toBeNull()
  })
})

describe('Generate: batch helpers in the "⋯" menu (#125)', () => {
  it('downloads the YAML example without touching the Queue', async () => {
    const w = await mountPage()
    await addText(w, 'existing')
    const downloads = captureDownloads()

    const example = await menuItem(w, 'action-download-batch-example')
    expect(example.textContent).toContain('YAML-példa letöltése')
    example.click()
    await settle()

    expect(downloads).toEqual([
      { href: expect.stringMatching(/\/examples\/echorecall-batch-v1\.yaml$/), download: 'echorecall-batch-v1.yaml' },
    ])
    expect(rowTexts(w)).toEqual(['existing'])
  })

  it('links the batch-format guide, opening in a new tab', async () => {
    const w = await mountPage()

    const guide = await menuItem(w, 'action-batch-documentation')
    expect(guide.textContent).toContain('Kötegformátum útmutató')
    expect(guide.tagName).toBe('A')
    expect(guide.getAttribute('href')).toBe('https://github.com/pcsontos/echorecall/blob/master/docs/batch-import.md')
    expect(guide.getAttribute('target')).toBe('_blank')
  })
})

const mixedYaml = () => new File([`schema: echorecall.batch
version: 1
items:
  - text: First lesson
  - text: Second lesson
    voiceId: nova
  - text: Third lesson
    format: mp4
`], 'lessons.yaml', { type: 'application/yaml' })

/** The Queue items as handed to the Queue panel (Tags are not shown in the rows). */
const panelItems = (w: VueWrapper) =>
  w.findComponent({ name: 'QueuePanel' }).props('items') as { text: string; metadata: Record<string, unknown> }[]

describe('Generate: batch import (#125)', () => {
  it('Import opens the batch file picker', async () => {
    const w = await mountPage()
    const pickerClick = vi.spyOn(w.find('[data-test="batch-file-input"]').element as HTMLInputElement, 'click')

    const importButton = w.find('[data-test="action-import-batch"]')
    expect(importButton.text()).toBe('Importálás')
    await importButton.trigger('click')

    expect(pickerClick).toHaveBeenCalledOnce()
  })

  it('previews the counts and candidates, then appends only the valid ones with the settings and Tags of the pick', async () => {
    const w = await mountPage()
    await addText(w, 'existing')
    await pickOption(w, 'voice', 'coral')
    await w.find('[data-test="meta-album"]').setValue('Lessons')

    await pick(w, 'batch-file-input', mixedYaml())
    // Changes made while the preview is open do not reach the import.
    await pickOption(w, 'voice', 'nova')
    await w.find('[data-test="meta-album"]').setValue('Changed')
    await settle()

    const preview = dialog('batch-import-preview-dialog')!
    expect(preview.textContent).toContain('lessons.yaml')
    expect(dialog('batch-preview-counts')!.textContent).toMatch(/2\s*érvényes.*1\s*hibás.*0\s*üres/s)
    const rows = [...preview.querySelectorAll<HTMLElement>('[data-test="batch-preview-row"]')]
    expect(rows.map((r) => r.dataset.valid)).toEqual(['true', 'true', 'false'])
    expect(rows[0]!.textContent).toContain('Coral · tts-1 · flac')
    expect(rows[1]!.textContent).toContain('Nova · tts-1 · flac')
    expect(rows[2]!.querySelector('[data-test="batch-preview-issue"]')!.textContent).toContain('Nem támogatott formátum')
    expect(rowTexts(w)).toEqual(['existing'])

    const confirm = dialog('batch-preview-confirm')!
    expect(confirm.textContent).toContain('2 tétel a sorhoz')
    await click(w, 'batch-preview-confirm')

    expect(dialog('batch-import-preview-dialog')).toBeNull()
    expect(rowTexts(w)).toEqual(['existing', 'First lesson', 'Second lesson'])
    const rowsAfter = w.findAll('[data-test="queue-row"]')
    expect(rowsAfter[1]!.text()).toContain('Coral · flac')
    expect(rowsAfter[2]!.text()).toContain('Nova · flac')
    expect(panelItems(w).slice(1).map((i) => i.metadata)).toEqual([
      expect.objectContaining({ artist: 'Base artist', album: 'Lessons' }),
      expect.objectContaining({ artist: 'Base artist', album: 'Lessons' }),
    ])
    expect(document.body.textContent).toContain('2 importálva, 1 elutasítva ebből: lessons.yaml.')
  })

  it('shows a file picked while the defaults load as being read, then previews it with the resolved settings', async () => {
    let release!: () => void
    configuredGate = new Promise((r) => { release = r })
    const w = await mountPage()
    await pick(w, 'batch-file-input', new File(['Only line'], 'lines.txt', { type: 'text/plain' }))
    const importButton = () => w.find('[data-test="action-import-batch"]')
    expect(importButton().attributes('disabled')).toBeDefined()
    expect(w.find('[data-test="batch-import-status"]').text()).toContain('lines.txt')
    expect(dialog('batch-import-preview-dialog')).toBeNull()

    release()
    await vi.waitFor(() => expect(dialog('batch-preview-row')).not.toBeNull())
    expect(dialog('batch-preview-row')!.textContent).toContain('Nova · tts-1 · flac')
    expect(importButton().attributes('disabled')).toBeUndefined()
  })

  it('shows each candidate\'s own voice · model · format (#153)', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', new File([`schema: echorecall.batch
version: 1
items:
  - text: Plain
  - text: Own settings
    voiceId: coral
    model: gpt-4o-mini-tts
    format: wav
`], 'own.yaml', { type: 'application/yaml' }))

    const rows = [...dialog('batch-import-preview-dialog')!.querySelectorAll<HTMLElement>('[data-test="batch-preview-row"]')]
    const cells = (row: HTMLElement) =>
      ['voice', 'model', 'format'].map((c) => row.querySelector(`[data-test="batch-preview-${c}"]`)!.textContent!.trim())
    expect(cells(rows[0]!)).toEqual(['Nova', 'tts-1', 'flac'])
    expect(cells(rows[1]!)).toEqual(['Coral', 'gpt-4o-mini-tts', 'wav'])
  })

  it('without a valid candidate the confirm is disabled and says why (#153)', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', new File([`schema: echorecall.batch
version: 1
items:
  - text: Bad format
    format: mp4
`], 'bad.yaml', { type: 'application/yaml' }))

    const confirm = dialog('batch-preview-confirm')!
    expect(confirm.hasAttribute('disabled')).toBe(true)
    const reason = dialog('batch-preview-disabled-reason')!
    expect(reason.textContent).toContain('Nincs importálható érvényes elem.')
    expect(confirm.getAttribute('aria-describedby')).toBe(reason.id)

    await click(w, 'batch-preview-confirm')
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
  })

  it('cancelling the preview adds nothing', async () => {
    const w = await mountPage()

    await pick(w, 'batch-file-input', mixedYaml())
    await click(w, 'batch-preview-cancel')

    expect(dialog('batch-import-preview-dialog')).toBeNull()
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
  })

  it('shows why a batch file cannot be parsed, with the line and column, and adds nothing', async () => {
    const w = await mountPage()

    await pick(w, 'batch-file-input', new File([
      'schema: echorecall.batch\nversion: 1\nitems:\n  - text: one\n    text: two\n',
    ], 'broken.yaml'))

    const alert = w.find('[data-test="batch-import-error"]')
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('ismétlődő kulcsot')
    expect(alert.text()).toMatch(/5\. sor/)
    expect(alert.text()).toMatch(/\d+\. oszlop/)
    expect(dialog('batch-import-preview-dialog')).toBeNull()
    expect(w.findAll('[data-test="queue-row"]')).toHaveLength(0)
  })

  it('pages through a long batch, 100 candidates a page', async () => {
    const w = await mountPage()
    const lines = Array.from({ length: 101 }, (_, i) => `Line ${i + 1}`).join('\n')

    await pick(w, 'batch-file-input', new File([lines], 'long.txt', { type: 'text/plain' }))

    const shown = () => [...document.body.querySelectorAll('[data-test="batch-preview-row"]')]
    expect(shown()).toHaveLength(100)
    expect(dialog('batch-preview-page')!.textContent).toContain('1 / 2')
    await click(w, 'batch-preview-next')

    expect(shown()).toHaveLength(1)
    expect(shown()[0]!.textContent).toContain('Line 101')
    expect(dialog('batch-preview-confirm')!.textContent).toContain('101 tétel a sorhoz')
  })

  it('announces the parsing and then the preview to screen readers', async () => {
    const w = await mountPage()
    // Hold the file read, so the page is caught while it is still reading the file.
    const file = mixedYaml()
    const content = await file.text()
    let finishRead!: () => void
    vi.spyOn(file, 'text').mockReturnValue(new Promise((resolve) => { finishRead = () => resolve(content) }))
    const input = w.find('[data-test="batch-file-input"]')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
    await input.trigger('change')
    await flushPromises()

    const status = w.find('[data-test="batch-import-status"]')
    expect(status.attributes('role')).toBe('status')
    expect(status.text()).toBe('lessons.yaml feldolgozása…')
    finishRead()
    await settle()
    expect(w.find('[data-test="batch-import-status"]').text()).toBe('2 érvényes, 1 elutasított.')
  })

  it('the file error can be closed, and the next good pick clears it', async () => {
    const w = await mountPage()
    const broken = () => new File(['schema: nope\n'], 'broken.yaml')
    const alert = () => w.find('[data-test="batch-import-error"]')

    await pick(w, 'batch-file-input', broken())
    expect(alert().exists()).toBe(true)
    await alert().find('button').trigger('click')
    await settle()
    expect(alert().exists()).toBe(false)

    await pick(w, 'batch-file-input', broken())
    expect(alert().exists()).toBe(true)
    await pick(w, 'batch-file-input', mixedYaml())
    expect(alert().exists()).toBe(false)
  })
})

// Ported from the old Generate page at the cutover (#152).
describe('Generate: batch import, the model\'s own voice by name (#232)', () => {
  it('gives an item with a model but no voice that model\'s voice, and shows voices by name', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', new File([`schema: echorecall.batch
version: 1
items:
  - text: Own model
    model: voicestudio-omnivoice
  - text: Typed voice
    model: voicestudio-omnivoice
    voiceId: my-typed-id
`], 'voices.yaml', { type: 'application/yaml' }))

    const voiceCells = [...dialog('batch-import-preview-dialog')!.querySelectorAll('[data-test="batch-preview-voice"]')]
      .map((c) => c.textContent!.trim())
    expect(voiceCells).toEqual(['Magyar próba', 'my-typed-id'])

    await click(w, 'batch-preview-confirm')
    expect(panelItems(w).map((i) => i.voiceId)).toEqual(['9c0d6e10', 'my-typed-id'])
    const metas = w.findAll('[data-test="queue-row-meta"]').map((p) => p.text())
    expect(metas[0]).toMatch(/^Magyar próba · /)
    expect(metas[1]).toMatch(/^my-typed-id · /)
  })
})

describe('Generate: batch import, file kinds and hidden fields', () => {
  const twoRows = () => new File([`schema: echorecall.batch
version: 1
items:
  - text: First YAML row
  - text: Second YAML row
`], 'narration.yaml', { type: 'application/yaml' })

  it('leaves a hidden field\'s Defaults off the imported Queue items, and keeps the visible ones', async () => {
    localStorage.setItem('echorecall:viewprefs:metadataFields', JSON.stringify([
      { id: 'artist', visible: false },
      { id: 'album', visible: true },
    ]))
    const w = await mountPage()
    await w.find('[data-test="meta-album"]').setValue('Lessons')
    await pick(w, 'batch-file-input', twoRows())
    await click(w, 'batch-preview-confirm')

    expect(panelItems(w)).toHaveLength(2)
    for (const item of panelItems(w)) {
      expect(item.metadata.artist).toBeUndefined()
      expect(item.metadata.album).toBe('Lessons')
    }
  })

  it('lets the same file be picked again after a cancelled preview', async () => {
    const w = await mountPage()
    const file = twoRows()
    // A browser fires no `change` for the file already picked: the page must empty the
    // input after each pick. happy-dom cannot hold a picked file, so the reset is watched.
    const input = w.find('[data-test="batch-file-input"]').element as HTMLInputElement
    const resets = vi.spyOn(input, 'value', 'set')
    await pick(w, 'batch-file-input', file)
    await click(w, 'batch-preview-cancel')

    expect(resets).toHaveBeenCalledWith('')
    await pick(w, 'batch-file-input', file)
    expect(document.body.querySelectorAll('[data-test="batch-preview-row"]')).toHaveLength(2)
    expect(panelItems(w)).toHaveLength(0)
  })

  it('offers .txt, .yaml, .yml and .json, and previews each kind', async () => {
    const w = await mountPage()
    const accept = w.find('[data-test="batch-file-input"]').attributes('accept')!
    for (const ext of ['.txt', '.yaml', '.yml', '.json']) expect(accept).toContain(ext)

    for (const name of ['batch.yml', 'batch.json']) {
      const content = name.endsWith('.json')
        ? JSON.stringify({ schema: 'echorecall.batch', version: 1, items: [{ text: `${name} row` }] })
        : `schema: echorecall.batch\nversion: 1\nitems:\n  - text: ${name} row\n`
      await pick(w, 'batch-file-input', new File([content], name))
      expect(dialog('batch-import-preview-dialog')!.textContent).toContain(`${name} row`)
      await click(w, 'batch-preview-cancel')
    }
  })

  it('imports the valid items of a JSON batch with their own Tags', async () => {
    const w = await mountPage()
    await addText(w, 'existing')
    await pick(w, 'batch-file-input', new File([JSON.stringify({
      schema: 'echorecall.batch',
      version: 1,
      items: [
        { text: 'Valid JSON row', metadata: { artist: 'JSON artist' } },
        { text: '', metadata: { artist: 'Rejected artist' } },
      ],
    })], 'narration.json', { type: 'application/json' }))

    expect(dialog('batch-preview-counts')!.textContent).toMatch(/1\s*érvényes.*1\s*hibás/s)
    await click(w, 'batch-preview-confirm')

    expect(rowTexts(w)).toEqual(['existing', 'Valid JSON row'])
    expect(panelItems(w)[1]!.metadata).toMatchObject({ artist: 'JSON artist' })
  })
})

// pcsontos/issue-tracker#273: checkboxes choose which valid items go to the Queue.
describe('Generate: batch import, choosing items (issue-tracker#273)', () => {
  const lessons = () => new File([`schema: echorecall.batch
version: 1
items:
  - text: Lesson one
    voiceId: coral
    metadata: { album: One }
  - text: Lesson two
  - text: Broken lesson
    format: mp4
  - text: Lesson four
    voiceId: coral
    format: wav
    metadata: { album: Four }
  - text: Lesson five
`], 'chosen.yaml', { type: 'application/yaml' })

  const previewRows = () => [...document.body.querySelectorAll<HTMLElement>('[data-test="batch-preview-row"]')]
  const rowBox = (row: HTMLElement) => row.querySelector<HTMLElement>('[role="checkbox"]')
  const checkedRows = () => previewRows().map((r) => rowBox(r)?.getAttribute('aria-checked') ?? null)
  async function press(el: HTMLElement) {
    el.click()
    await settle()
  }

  it('opens with every valid item selected, so confirming at once adds them all', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', lessons())

    expect(checkedRows()).toEqual(['true', 'true', null, 'true', 'true'])
    expect(dialog('batch-preview-confirm')!.textContent).toContain('4 tétel a sorhoz')
    await click(w, 'batch-preview-confirm')
    expect(rowTexts(w)).toEqual(['Lesson one', 'Lesson two', 'Lesson four', 'Lesson five'])
  })

  it('adds only the selected items, in file order, with their own settings and Tags', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', lessons())
    // Cleared and selected again: the order stays the file's.
    for (const row of [0, 1, 4, 0]) await press(rowBox(previewRows()[row]!)!)

    expect(checkedRows()).toEqual(['true', 'false', null, 'true', 'false'])
    // The chips keep describing the file.
    expect(dialog('batch-preview-counts')!.textContent).toMatch(/4\s*érvényes.*1\s*hibás/s)
    expect(dialog('batch-preview-confirm')!.textContent).toContain('2 tétel a sorhoz')
    await click(w, 'batch-preview-confirm')

    expect(rowTexts(w)).toEqual(['Lesson one', 'Lesson four'])
    expect(panelItems(w)).toMatchObject([
      { voiceId: 'coral', format: 'flac', metadata: { album: 'One' } },
      { voiceId: 'coral', format: 'wav', metadata: { album: 'Four' } },
    ])
    expect(document.body.textContent).toContain('2 importálva, 1 elutasítva ebből: chosen.yaml.')
  })

  it('adds only the selected items of a JSON batch', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', new File([JSON.stringify({
      schema: 'echorecall.batch', version: 1, items: [{ text: 'JSON one' }, { text: 'JSON two' }, { text: 'JSON three' }],
    })], 'chosen.json', { type: 'application/json' }))
    await press(rowBox(previewRows()[1]!)!)
    await click(w, 'batch-preview-confirm')

    expect(rowTexts(w)).toEqual(['JSON one', 'JSON three'])
  })

  it('toggles an item once by its row or its checkbox, and leaves a rejected item alone', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', lessons())

    await press(previewRows()[0]!.querySelector('p')!)
    expect(checkedRows()).toEqual(['false', 'true', null, 'true', 'true'])
    await press(rowBox(previewRows()[0]!)!)
    expect(checkedRows()).toEqual(['true', 'true', null, 'true', 'true'])

    await press(previewRows()[2]!.querySelector('p')!)
    expect(checkedRows()).toEqual(['true', 'true', null, 'true', 'true'])
    expect(dialog('batch-preview-confirm')!.textContent).toContain('4 tétel a sorhoz')
  })

  it('names each checkbox after its item', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', lessons())

    expect(rowBox(previewRows()[3]!)!.getAttribute('aria-label')).toBe('4. elem: Lesson four')
  })

  const barBox = () => dialog('batch-preview-select-all')!

  it('selects or clears every valid item from the bar; the mixed state selects all', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', lessons())
    const bar = () => dialog('batch-preview-selection-bar')!.textContent!.replace(/\s+/g, ' ').trim()
    expect(barBox().getAttribute('aria-checked')).toBe('true')
    expect(bar()).toBe('4 kijelölve / 4 érvényes')

    await press(rowBox(previewRows()[1]!)!)
    expect(barBox().getAttribute('aria-checked')).toBe('mixed')
    expect(bar()).toBe('3 kijelölve / 4 érvényes')

    await press(barBox())
    expect(checkedRows()).toEqual(['true', 'true', null, 'true', 'true'])
    await press(barBox())
    expect(checkedRows()).toEqual(['false', 'false', null, 'false', 'false'])
    expect(barBox().getAttribute('aria-checked')).toBe('false')
    expect(bar()).toBe('0 kijelölve / 4 érvényes')
  })

  it('with nothing selected the confirm is disabled and says why', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', lessons())
    expect(dialog('batch-preview-disabled-reason')).toBeNull()
    await press(barBox())

    const confirm = dialog('batch-preview-confirm')!
    expect(confirm.textContent).toContain('0 tétel a sorhoz')
    expect(confirm.hasAttribute('disabled')).toBe(true)
    const reason = dialog('batch-preview-disabled-reason')!
    expect(reason.textContent).toContain('Jelölj ki legalább egy tételt.')
    expect(confirm.getAttribute('aria-describedby')).toBe(reason.id)

    await press(rowBox(previewRows()[0]!)!)
    expect(dialog('batch-preview-disabled-reason')).toBeNull()
    expect(confirm.hasAttribute('disabled')).toBe(false)
  })

  it('shows no bar for a file without a valid item', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', new File([JSON.stringify({
      schema: 'echorecall.batch', version: 1, items: [{ text: '' }],
    })], 'bad.json', { type: 'application/json' }))

    expect(previewRows()).toHaveLength(1)
    expect(dialog('batch-preview-selection-bar')).toBeNull()
  })

  it('keeps the selection across pages, and the bar covers the whole file', async () => {
    const w = await mountPage()
    const lines = Array.from({ length: 101 }, (_, i) => `Line ${i + 1}`).join('\n')
    await pick(w, 'batch-file-input', new File([lines], 'long.txt', { type: 'text/plain' }))

    await press(rowBox(previewRows()[0]!)!)
    await click(w, 'batch-preview-next')
    expect(checkedRows()).toEqual(['true'])
    expect(barBox().getAttribute('aria-checked')).toBe('mixed')
    await click(w, 'batch-preview-previous')
    expect(checkedRows().slice(0, 2)).toEqual(['false', 'true'])

    // All, then none, from page 1: page 2 follows.
    await press(barBox())
    await press(barBox())
    await click(w, 'batch-preview-next')
    expect(checkedRows()).toEqual(['false'])
    await press(rowBox(previewRows()[0]!)!)
    await click(w, 'batch-preview-confirm')
    expect(rowTexts(w)).toEqual(['Line 101'])
  })

  it('starts with everything selected when the same file is picked again after a cancel', async () => {
    const w = await mountPage()
    await pick(w, 'batch-file-input', lessons())
    await press(barBox())
    await click(w, 'batch-preview-cancel')
    await pick(w, 'batch-file-input', lessons())

    expect(checkedRows()).toEqual(['true', 'true', null, 'true', 'true'])
  })
})
