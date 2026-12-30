import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { FileAudioStore } from '../library/audio-store'
import { PreviewNotFoundError } from '../shared/errors'
import { newId } from '../shared/ids'
import type { Format } from '../shared/types'
import { isUuid } from '../shared/uuid'
import type { GenerationInput } from '../tts/generate'

/** A stored Preview: what it was made from, and the Queue item it was made for. */
export interface StoredPreview extends GenerationInput {
  id: string
  itemId?: string
  format: Format
  createdAt: string
}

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

  /** Store the audio made for this input; an `itemId` that is not one is left out. Returns the new id. */
  async save(input: GenerationInput, bytes: Buffer, itemId?: unknown): Promise<string> {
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
    const select = this.db.prepare(
      `SELECT id, item_id AS itemId, text, voice_id AS voiceId, model, format, speed, instructions,
              created_at AS createdAt
       FROM previews WHERE id = ?`,
    )
    return ids.filter(isUuid).flatMap((id) => {
      const row = select.get(id) as Record<string, unknown> | undefined
      if (!row) return []
      const preview = Object.fromEntries(
        Object.entries(row).filter(([, value]) => value !== null),
      ) as unknown as StoredPreview
      return this.audio.existsAtSync(pathOf(preview)) ? [preview] : []
    })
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
}
