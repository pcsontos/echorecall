import { setImmediate } from 'node:timers/promises'
import { createMp3Encoder } from 'wasm-media-encoders'

// The raw speech audio the Gateway returns for `pcm`: 24 kHz, 16-bit little-endian, mono.
const SAMPLE_RATE = 24_000
const BYTES_PER_SAMPLE = 2
/** Same as the MP3s the Gateway returns. Constant, because the encoder writes no VBR header to read a duration from. */
const BITRATE = 128

/** Encode raw speech audio (24 kHz, 16-bit, mono) as one MP3, without a system binary. */
export async function encodeMp3(pcm: Buffer): Promise<Buffer> {
  // One encoder per call: it holds the state of the stream it is encoding.
  const encoder = await createMp3Encoder()
  encoder.configure({
    channels: 1,
    sampleRate: SAMPLE_RATE,
    outputSampleRate: SAMPLE_RATE,
    bitrate: BITRATE,
  })

  const total = Math.floor(pcm.length / BYTES_PER_SAMPLE)
  const chunks: Buffer[] = []
  for (let start = 0; start < total; start += SAMPLE_RATE) {
    const samples = new Float32Array(Math.min(SAMPLE_RATE, total - start))
    for (let i = 0; i < samples.length; i++) {
      samples[i] = pcm.readInt16LE((start + i) * BYTES_PER_SAMPLE) / 32_768
    }
    // Copied, because the encoder reuses its output buffer.
    chunks.push(Buffer.from(encoder.encode([samples])))
    // Encoding is synchronous: let other requests in after every second of audio.
    await setImmediate()
  }
  chunks.push(Buffer.from(encoder.finalize()))
  return Buffer.concat(chunks)
}
