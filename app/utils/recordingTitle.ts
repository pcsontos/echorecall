/** What a Recording is called on screen: its Title tag, or its filename when it has none. */
export function recordingTitle(recording: { filename: string; metadata?: { title?: string } | null }): string {
  return recording.metadata?.title || recording.filename
}
