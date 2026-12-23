import type { RereadOutcome } from '#core/client'

export type RereadState = 'waiting' | 'current' | RereadOutcome | 'notRead'
export interface RereadFile { id: string; name: string; state: RereadState }
export interface RereadRun {
  /** The run goes on, or its outcome has not been dismissed yet. */
  pending: boolean
  running: boolean
  /** Stop was asked for, and the file in progress is still being read. */
  stopping: boolean
  files: RereadFile[]
}

/**
 * Re-read one Recording's Tags from its file (pcsontos/issue-tracker#245). A failed request
 * counts as unreadable, so a run over a selection goes on with the rest. The caller reads
 * the Library again.
 */
export async function rereadRecording(id: string): Promise<RereadOutcome> {
  try {
    const { outcome } = await $fetch<{ outcome: RereadOutcome }>(`/api/generations/${id}/reread`, { method: 'POST' })
    return outcome
  } catch {
    return 'unreadable'
  }
}

/**
 * The Re-read of the selected Recordings, one request each. The run belongs to the app, not
 * to the Library page (pcsontos/issue-tracker#249): it goes on when the page is left, and
 * only a full page load ends it. There is one at a time, and its outcome is kept until it is
 * dismissed.
 */
export function useRereadRun() {
  const { t } = useI18n()
  const run = useState<RereadRun>('reread-run', () => ({ pending: false, running: false, stopping: false, files: [] }))

  const countOf = (state: RereadState) => run.value.files.filter((f) => f.state === state).length
  const processed = computed(() => countOf('updated') + countOf('unchanged') + countOf('unreadable'))
  const outcome = computed(() => {
    const read = t('shell.library.reread.outcome', {
      updated: countOf('updated'),
      unchanged: countOf('unchanged'),
      unreadable: countOf('unreadable'),
    })
    const notRead = countOf('notRead')
    return notRead > 0 ? `${read} · ${t('shell.library.reread.notRead', { count: notRead })}` : read
  })

  /** The files Retry runs again: the unreadable and the not-read ones. */
  const retryable = computed(() => run.value.files.filter((f) => f.state === 'unreadable' || f.state === 'notRead'))

  /** Re-read the waiting files of the run. */
  async function readWaiting() {
    const current = run.value
    current.running = true
    current.stopping = false
    for (const file of current.files.filter((f) => f.state === 'waiting')) {
      if (current.stopping) {
        file.state = 'notRead'
        continue
      }
      file.state = 'current'
      file.state = await rereadRecording(file.id)
    }
    current.running = false
  }

  /** Start a run, unless one goes on or its outcome is still to be dismissed. */
  function start(recordings: { id: string; name: string }[]) {
    if (run.value.pending) return
    const files = recordings.map((r): RereadFile => ({ ...r, state: 'waiting' }))
    run.value = { pending: true, running: false, stopping: false, files }
    readWaiting()
  }
  function retry() {
    if (run.value.running) return
    for (const file of retryable.value) file.state = 'waiting'
    readWaiting()
  }
  /** The file in progress still finishes. */
  function stop() {
    run.value.stopping = true
  }
  /** Let go of the outcome. The files stay, so the dialog does not change while it fades out. */
  function dismiss() {
    if (!run.value.running) run.value.pending = false
  }

  return { run, processed, outcome, retryable, start, retry, stop, dismiss }
}
