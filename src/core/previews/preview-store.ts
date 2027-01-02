import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { FileAudioStore } from '../library/audio-store'
import { PreviewNotFoundError } from '../shared/errors'
import { newId } from '../shared/ids'
import type { Format, PreviewLimits, PreviewStorage } from '../shared/types'
import { isUuid } from '../shared/uuid'
import type { GenerationInput } from '../tts/generate'
import { PREVIEW_MB } from './limit-value'

/** A stored Preview: what it was made from, and the Queue item it was made for. */
export interface StoredPreview extends GenerationInput {
  id: string
  itemId?: string
  format: Format
  createdAt: string
}

type PreviewRow = Pick<StoredPreview, 'id' | 'format' | 'createdAt'>
type PreviewFile = PreviewRow & { bytes: number }

/** Where a page of Previews ended: the time and id of its last one. */
type PreviewPlace = Pick<StoredPreview, 'id' | 'createdAt'>

const DAY_MS = 86_400_000

const SELECT = `SELECT id, item_id AS itemId, text, voice_id AS voiceId, model, format, speed, instructions,
                       created_at AS createdAt
                FROM previews`
// By the id within the same moment, so that a page can go on after any Preview, even a deleted one.
const NEWEST_FIRST = 'ORDER BY created_at DESC, id DESC'

const pathOf = ({ id, format }: Pick<StoredPreview, 'id' | 'format'>) => `previews/${id}.${format}`

/**
 * The Previews kept on the server (pcsontos/issue-tracker#267): the audio in `previews/` of the data
 * folder, the rest in a table of `echorecall.db`. Each one has an id of its own, as the same request
 * can give a different narrator.
 */
export class PreviewStore {
  private readonly db: Database.Database
  private readonly audio: FileAudioStore

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true })
    this.audio = new FileAudioStore(dataDir)
    this.db = new Database(join(dataDir, 'echorecall.db'))
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS previews (
        id           TEXT PRIMARY KEY,
        item_id      TEXT,
        text         TEXT NOT NULL,
        voice_id     TEXT NOT NULL,
        model        TEXT,
        format       TEXT NOT NULL,
        speed        REAL,
        instructions TEXT,
        created_at   TEXT NOT NULL
      );
    `)
  }

  /** Whether this audio is byte for byte that of the Preview with this id; false if there is none. */
  private async isAudioOf(id: unknown, bytes: Buffer): Promise<boolean> {
    try {
      return (await this.readAudio(id)).bytes.equals(bytes)
    } catch {
      // Gone or unreadable: nothing to be the same as.
      return false
    }
  }

  /**
   * Store the audio made for this input; an `itemId` that is not one is left out. Returns the new id, or
   * `currentId` if the audio is the same as that Preview's: it is not stored again.
   */
  async save(input: GenerationInput, bytes: Buffer, itemId?: unknown, currentId?: unknown): Promise<string> {
    if (isUuid(currentId) && await this.isAudioOf(currentId, bytes)) return currentId
    const id = newId()
    const format = (input.format ?? 'mp3') as Format
    const path = pathOf({ id, format })
    try {
      await this.audio.saveAt(path, bytes)
      this.db
        .prepare(
          `INSERT INTO previews (id, item_id, text, voice_id, model, format, speed, instructions, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id, isUuid(itemId) ? itemId : null, input.text, input.voiceId, input.model ?? null, format,
          input.speed ?? null, input.instructions ?? null, new Date().toISOString(),
        )
    } catch (err) {
      // No audio without its row, not even a half-written one; what went wrong first is what counts.
      await this.audio.deleteAt(path).catch(() => {})
      throw err
    }
    return id
  }

  /** The Previews there are of these ids, with their audio still in place. Any other value is skipped. */
  find(ids: readonly unknown[]): StoredPreview[] {
    const select = this.db.prepare(`${SELECT} WHERE id = ?`)
    return ids.filter(isUuid).flatMap((id) => this.present(select.get(id)) ?? [])
  }

  /** Whether there is a Preview made from exactly this request, for whichever Queue item. */
  hasFor(request: unknown): boolean {
    const given = (request ?? {}) as Record<string, unknown>
    // Anything else than a text or a number equals no stored value.
    const value = (key: keyof GenerationInput) => ['string', 'number'].includes(typeof given[key]) ? given[key] : null
    return this.db
      .prepare(`${SELECT} WHERE text = ? AND voice_id = ? AND model IS ? AND format = ?
                AND COALESCE(speed, 1) = ? AND instructions IS ?`)
      .all(value('text'), value('voiceId'), value('model'), value('format'), value('speed') ?? 1, value('instructions'))
      .some((row) => this.present(row) !== undefined)
  }

  /** The Previews made for a Queue item, and those it has carried, made for whichever; the newest first. */
  ofItem(itemId: unknown, carriedIds: readonly unknown[]): StoredPreview[] {
    return this.db
      .prepare(`${SELECT} WHERE item_id = ? OR id IN (SELECT value FROM json_each(?)) ${NEWEST_FIRST}`)
      .all(isUuid(itemId) ? itemId : null, JSON.stringify(carriedIds.filter(isUuid)))
      .flatMap((row) => this.present(row) ?? [])
  }

  /** At most `size` of all the Previews, the newest first, those `after` a place; and whether there are `more`. */
  page(size: number, after?: PreviewPlace): { previews: StoredPreview[]; more: boolean } {
    const rows = after
      ? this.db.prepare(`${SELECT} WHERE (created_at, id) < (?, ?) ${NEWEST_FIRST}`).iterate(after.createdAt, after.id)
      : this.db.prepare(`${SELECT} ${NEWEST_FIRST}`).iterate()
    const previews: StoredPreview[] = []
    for (const row of rows) {
      const preview = this.present(row)
      if (!preview) continue
      if (previews.length === size) return { previews, more: true }
      previews.push(preview)
    }
    return { previews, more: false }
  }

  /** A selected row without the values it has none of; undefined if there is none, or its audio is gone. */
  private present(row: unknown): StoredPreview | undefined {
    if (!row) return undefined
    const preview = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as unknown as StoredPreview
    return this.audio.existsAtSync(pathOf(preview)) ? preview : undefined
  }

  /** The audio exactly as it was made; throws PREVIEW_NOT_FOUND for any id that has none. */
  async readAudio(id: unknown): Promise<{ format: Format; bytes: Buffer }> {
    const [preview] = this.find([id])
    if (!preview) throw new PreviewNotFoundError()
    try {
      return { format: preview.format, bytes: await this.audio.readAt(pathOf(preview)) }
    } catch (err) {
      // Deleted since the check above.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new PreviewNotFoundError()
      throw err
    }
  }

  /** The number and size of the Previews there are. */
  usage(): Pick<PreviewStorage, 'count' | 'bytes'> {
    const files = this.files()
    return { count: files.length, bytes: files.reduce((sum, { bytes }) => sum + bytes, 0) }
  }

  /** How many Previews `cleanUp` would delete with these limits. */
  countOver(limits: PreviewLimits): number {
    return this.over(limits).length
  }

  /** Delete the Previews over the limits, and the rows whose audio has disappeared. */
  async cleanUp(limits: PreviewLimits): Promise<void> {
    // Without the folder itself, more is wrong than some lost files: the rows wait for it.
    const lost = this.audio.existsAtSync('previews')
      ? this.rows().filter((row) => !this.audio.existsAtSync(pathOf(row)))
      : []
    for (const row of [...lost, ...this.over(limits)]) await this.remove(row)
  }

  /** Delete the Previews of these ids. Any other value is skipped. */
  async delete(ids: readonly unknown[]): Promise<void> {
    const named = new Set(ids)
    for (const row of this.rows()) if (named.has(row.id)) await this.remove(row)
  }

  /** The audio first: a row without it counts as no Preview, a file without its row would stay for good. */
  private async remove(row: PreviewRow): Promise<void> {
    await this.audio.deleteAt(pathOf(row))
    this.db.prepare('DELETE FROM previews WHERE id = ?').run(row.id)
  }

  /**
   * The Previews over the age limit, and of the others the oldest ones that do not fit in the size
   * limit. The newest one is not deleted for its size, even when it is larger than the limit alone.
   */
  private over({ maxDays, maxMb }: PreviewLimits): PreviewFile[] {
    if (!maxDays && !maxMb) return []
    const cutoff = Date.now() - maxDays * DAY_MS
    let size = 0
    return this.files().filter(({ createdAt, bytes }, index) => {
      if (maxDays && Date.parse(createdAt) < cutoff) return true
      size += bytes
      return maxMb > 0 && index > 0 && size > maxMb * PREVIEW_MB
    })
  }

  /** Every Preview with its audio in place, the newest first. */
  // ponytail: asks the file system for each size; keep the size in the table if there are ever 100,000s.
  private files(): PreviewFile[] {
    return this.rows().flatMap((row) => {
      const bytes = this.audio.sizeAtSync(pathOf(row))
      return bytes === undefined ? [] : [{ ...row, bytes }]
    })
  }

  /** Every row, the newest first, whether its audio is in place or not. */
  private rows(): PreviewRow[] {
    return this.db
      .prepare('SELECT id, format, created_at AS createdAt FROM previews ORDER BY created_at DESC, rowid DESC')
      .all() as PreviewRow[]
  }
}
