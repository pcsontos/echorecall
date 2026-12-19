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

/** Put raw speech audio (24 kHz, 16-bit, mono) into a WAV file. */
export function encodeWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16) // size of the format block
  header.writeUInt16LE(1, 20) // uncompressed
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * BYTES_PER_SAMPLE, 28)
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32)
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}
