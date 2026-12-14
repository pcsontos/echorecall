/**
 * A stored Recording filename split into its editable base and its fixed extension
 * (the extension keeps its dot: `lesson.mp3` → `lesson` + `.mp3`). A name with no dot,
 * or only a leading one (`.hidden`), is all base.
 */
export function splitFilename(filename: string): { base: string; ext: string } {
  const dot = filename.lastIndexOf('.')
  return dot > 0 ? { base: filename.slice(0, dot), ext: filename.slice(dot) } : { base: filename, ext: '' }
}
