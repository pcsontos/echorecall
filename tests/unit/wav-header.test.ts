import { describe, expect, it } from 'vitest'
import { wavHeader } from '../../src/core/client'

describe('wavHeader', () => {
  it('describes 24 kHz, 16-bit mono sound of the given length', () => {
    // Byte for byte the header of a WAV file with 4 bytes of sound.
    expect(Buffer.from(wavHeader(4)).toString('hex')).toBe(
      '52494646' + '28000000' + '57415645' // RIFF, 40 bytes follow, WAVE
      + '666d7420' + '10000000' + '0100' + '0100' // fmt, 16 bytes, uncompressed, mono
      + 'c05d0000' + '80bb0000' + '0200' + '1000' // 24000 Hz, 48000 bytes/s, 2 bytes, 16 bits
      + '64617461' + '04000000', // data, 4 bytes
    )
  })
})
