// The raw speech audio the Gateway returns for `pcm`: 24 kHz, 16-bit little-endian, mono.
export const SAMPLE_RATE = 24_000
export const BYTES_PER_SAMPLE = 2

/** Samples up to this level count as silence: about -50 dB, below what is heard next to speech. */
const SILENCE_LEVEL = 100

interface SpokenPart {
  /** Raw speech audio: 24 kHz, 16-bit, mono. */
  pcm: Buffer
  pauseAfterMs: number
}

/**
 * Join spoken parts with silence. At every join the parts' own silence is cut, so each pause is
 * exactly as long as asked; an edge without a pause, at the very start or end, stays as it came.
 */
export function joinPcm(leadingPauseMs: number, parts: SpokenPart[]): Buffer {
  const pieces = [silence(leadingPauseMs)]
  parts.forEach(({ pcm, pauseAfterMs }, i) => {
    const cutStart = i > 0 || leadingPauseMs > 0
    const cutEnd = i < parts.length - 1 || pauseAfterMs > 0
    pieces.push(trimSilence(pcm, cutStart, cutEnd), silence(pauseAfterMs))
  })
  return Buffer.concat(pieces)
}

function silence(ms: number): Buffer {
  return Buffer.alloc(Math.round((ms / 1000) * SAMPLE_RATE) * BYTES_PER_SAMPLE)
}

function trimSilence(pcm: Buffer, cutStart: boolean, cutEnd: boolean): Buffer {
  let start = 0
  // Whole samples only: an odd byte would shift everything after it into noise.
  let end = Math.floor(pcm.length / BYTES_PER_SAMPLE)
  const isSilent = (sample: number) =>
    Math.abs(pcm.readInt16LE(sample * BYTES_PER_SAMPLE)) <= SILENCE_LEVEL
  if (cutStart) while (start < end && isSilent(start)) start++
  if (cutEnd) while (end > start && isSilent(end - 1)) end--
  return pcm.subarray(start * BYTES_PER_SAMPLE, end * BYTES_PER_SAMPLE)
}

/**
 * The WAV header for this many bytes of raw speech audio (24 kHz, 16-bit, mono). Without Node's
 * Buffer, as the browser puts it before a PCM Preview.
 */
export function wavHeader(pcmLength: number): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(44)
  const view = new DataView(header.buffer)
  const ascii = (at: number, text: string) => header.set([...text].map((c) => c.charCodeAt(0)), at)
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + pcmLength, true)
  ascii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true) // size of the format block
  view.setUint16(20, 1, true) // uncompressed
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE * BYTES_PER_SAMPLE, true)
  view.setUint16(32, BYTES_PER_SAMPLE, true)
  view.setUint16(34, BYTES_PER_SAMPLE * 8, true)
  ascii(36, 'data')
  view.setUint32(40, pcmLength, true)
  return header
}

/** Put raw speech audio (24 kHz, 16-bit, mono) into a WAV file. */
export function encodeWav(pcm: Buffer): Buffer {
  return Buffer.concat([wavHeader(pcm.length), pcm])
}
