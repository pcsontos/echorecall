// Proves that a built Docker image works: `node scripts/check-image.ts <image>`.
// Starts it on an empty temporary data folder with a fake Gateway, so it needs no API key.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { TagLib } from 'taglib-wasm'

const image = process.argv[2] ?? ''
if (!image) {
  console.error('Usage: node scripts/check-image.ts <image>')
  process.exit(2)
}

const repoFile = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const { version } = JSON.parse(repoFile('package.json')) as { version: string }
const nodeVersion = repoFile('.node-version').trim()

const container = `echorecall-check-${randomUUID().slice(0, 8)}`
const dataDir = mkdtempSync(join(tmpdir(), 'echorecall-check-'))

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()

// On every way out that can be caught: a failure, Ctrl-C, a closed terminal.
process.on('exit', (code) => {
  if (code !== 0) spawnSync('docker', ['logs', '--tail', '50', container], { stdio: 'inherit' })
  // No error if it never started; any other error is shown.
  spawnSync('docker', ['rm', '-f', container], { stdio: ['ignore', 'ignore', 'inherit'] })
  rmSync(dataDir, { recursive: true, force: true })
})
process.on('SIGHUP', () => process.exit(129))
process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => process.exit(143))

/** The fake Gateway: one second of a 440 Hz tone for any text, only as raw audio (24 kHz, 16-bit, mono). */
const tone = Buffer.alloc(24_000 * 2)
for (let i = 0; i < 24_000; i++) {
  tone.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)), i * 2)
}
const gateway = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const ok = req.url === '/v1/audio/speech' && JSON.parse(body).response_format === 'pcm'
  res.writeHead(ok ? 200 : 404).end(ok ? tone : undefined)
})
// On every interface: on Linux the container does not reach the host's loopback.
gateway.listen(0, '0.0.0.0')
await once(gateway, 'listening')

/** Start the container and return its address once the page answers. */
async function start() {
  docker(
    ...['run', '-d', '--name', container, '-p', '127.0.0.1::3000'],
    // Not root, so that the files it leaves in the data folder can be deleted on Linux.
    ...['--user', `${process.getuid!()}:${process.getgid!()}`, '-v', `${dataDir}:/app/data`],
    ...['--add-host', 'host.docker.internal:host-gateway'],
    ...[
      '-e',
      `NUXT_OPENAI_BASE_URL=http://host.docker.internal:${(gateway.address() as AddressInfo).port}/v1`,
    ],
    ...['-e', 'NUXT_OPENAI_API_KEY=fake', image],
  )
  for (let attempt = 0; attempt < 60; attempt++) {
    assert.equal(
      docker('inspect', '-f', '{{.State.Running}}', container),
      'true',
      'the container stopped',
    )
    const url = `http://${docker('port', container, '3000/tcp')}`
    const page = await fetch(url, { signal: AbortSignal.timeout(5000) }).catch(() => undefined)
    if (page?.ok) return { url, html: await page.text() }
    await sleep(500)
  }
  assert.fail('the page does not answer')
}

async function get(url: string, options?: RequestInit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), ...options })
  assert.ok(response.ok, `${url} answered ${response.status}: ${await response.clone().text()}`)
  return response
}
const getAudio = async (url: string) => Buffer.from(await (await get(url)).arrayBuffer())

/** For each frame of an MP3 as `encodeMp3` makes it (24 kHz, 128 kbit/s, mono): does it hold any sound? */
function framesWithSound(mp3: Buffer): boolean[] {
  const FRAME_BYTES = 384 // 24 ms
  assert.equal(mp3.toString('latin1', 0, 3), 'ID3', 'the MP3 has no ID3 tag')
  const tagSize = mp3.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0)
  // TagLib adds an old ID3v1 tag at the end too.
  const end =
    mp3.toString('latin1', mp3.length - 128, mp3.length - 125) === 'TAG' ? -128 : undefined
  const audio = mp3.subarray(10 + tagSize, end)
  assert.equal(audio.length % FRAME_BYTES, 0, 'the MP3 ends inside a frame')
  const frames: boolean[] = []
  for (let at = 0; at < audio.length; at += FRAME_BYTES) {
    assert.equal(audio.toString('hex', at, at + 3), 'fff3c4', `no MP3 frame at byte ${at}`)
    // `part2_3_length` in the frame's side information: how many bits describe the sound.
    frames.push((((audio[at + 5]! & 0x7f) << 5) | (audio[at + 6]! >> 3)) > 0)
  }
  return frames
}

const passed = (what: string) => console.log(`✓ ${what}`)

const first = await start()
assert.equal(docker('exec', container, 'node', '--version'), `v${nodeVersion}`)
passed(`Node ${nodeVersion}`)

const shown = /data-test="app-version"[^>]*>([^<]*)</.exec(first.html)?.[1]
assert.equal(shown, `v${version}`, 'the page shows another version')
passed(`the page answers and shows v${version}`)

const metadata = { title: 'Árvíztűrő próba', artist: 'EchoRecall', album: 'Image check' }
const recording = (await (
  await get(`${first.url}/api/generations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text: 'Első. [pause 1s] Második.',
      voiceId: 'nova',
      model: 'tts-1',
      format: 'mp3',
      metadata,
    }),
  })
).json()) as { id: string; audioUrl: string }
const mp3 = await getAudio(first.url + recording.audioUrl)
// Each part is a second of sound, about 42 frames; the encoder blurs the edges by a few.
const frames = framesWithSound(mp3)
  .map((sound) => (sound ? '#' : '.'))
  .join('')
assert.match(frames, /^#{40,46}\.{37,43}#{40,46}$/, 'the MP3 is not sound, 1 s of silence, sound')
passed('a text with [pause 1s] became a valid MP3 with the pause in it')

const file = await (await TagLib.initialize()).open(new Uint8Array(mp3))
const { title, artist, album } = file.properties()
assert.deepEqual(
  { title, artist, album },
  {
    title: [metadata.title],
    artist: [metadata.artist],
    album: [metadata.album],
  },
)
passed('the Tags are in the file')

docker('rm', '-f', container)
const second = await start()
const { generations } = (await (await get(`${second.url}/api/generations`)).json()) as {
  generations: { id: string }[]
}
assert.deepEqual(
  generations.map(({ id }) => id),
  [recording.id],
  'the Recording is not listed',
)
assert.ok(mp3.equals(await getAudio(second.url + recording.audioUrl)), 'the audio changed')
passed('the Recording is there after the container is recreated')

process.exit(0)
