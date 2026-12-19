// Publishes the version in package.json, after its release PR is merged: `pnpm release "<summary>"`.
// Tags master, waits for the workflow that publishes the Docker image, then creates the GitHub Release.
// Can be run again after a failure: it continues with the steps that are missing.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const WORKFLOW = 'docker-publish.yml'

function fail(message: string): never {
  console.error(`✗ ${message}`)
  process.exit(1)
}
/** Run a command and return its output. Its own error output is shown; a failure ends the script. */
function run(command: string, ...args: string[]): string {
  const { status, stdout, error } = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (status !== 0) fail(`${command} ${args.slice(0, 2).join(' ')} failed${error ? `: ${error.message}` : ''}`)
  return stdout.trim()
}

const summary = process.argv[2]?.trim()
if (!summary) fail('Usage: pnpm release "<summary>", for example "Docker image on GHCR"')

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const tag = `v${version}`

// Everything is checked before the tag is pushed, because that cannot be taken back.
if (run('git', 'branch', '--show-current') !== 'master') fail('Switch to master first')
if (run('git', 'status', '--porcelain')) fail('There are uncommitted changes')
run('git', 'fetch', '--quiet', 'origin', 'master')
const head = run('git', 'rev-parse', 'HEAD')
if (head !== run('git', 'rev-parse', 'origin/master')) fail('master differs from origin/master')

const section = readFileSync('CHANGELOG.md', 'utf8')
  .split(/^(?=## )/m)
  .find((s) => s.startsWith(`## ${tag} `))
const notes = section?.slice(section.indexOf('\n')).trim()
if (!notes) fail(`CHANGELOG.md has no text under "## ${tag} — <date>"`)

const releases = JSON.parse(run('gh', 'release', 'list', '--limit', '100', '--json', 'tagName')) as {
  tagName: string
}[]
if (releases.some((r) => r.tagName === tag)) fail(`${tag} is already released. Raise the version first`)

const tagPushed = run('git', 'ls-remote', '--tags', 'origin', `refs/tags/${tag}`) !== ''
const tagExists = run('git', 'tag', '--list', tag) !== ''
if (!tagPushed && tagExists && run('git', 'rev-parse', `${tag}^{commit}`) !== head) {
  fail(`A local ${tag} tag is on another commit`)
}

console.log(`${tag} — ${summary}\n\n${notes}\n`)
const prompt = createInterface({ input: process.stdin, output: process.stdout })
const answer = await prompt.question(
  tagPushed ? `${tag} is already pushed. Finish its release? (y/N) ` : `Publish ${tag}? (y/N) `,
)
prompt.close()
if (answer.trim().toLowerCase() !== 'y') fail('Stopped, nothing was published')

if (!tagPushed) {
  if (!tagExists) run('git', 'tag', '-a', tag, '-m', tag)
  run('git', 'push', '--quiet', 'origin', `refs/tags/${tag}`)
}

// The run appears a few seconds after the push.
let runId = ''
for (let i = 0; i < 30 && !runId; i++) {
  if (i) await sleep(2000)
  runId = run(
    'gh',
    ...['run', 'list', '--workflow', WORKFLOW, '--branch', tag, '--event', 'push'],
    ...['--json', 'databaseId', '--jq', '.[0].databaseId // empty'],
  )
}
if (!runId) fail(`No ${WORKFLOW} run for ${tag}. Look at GitHub Actions, then run this again`)
if (spawnSync('gh', ['run', 'watch', runId, '--exit-status', '--compact'], { stdio: 'inherit' }).status !== 0) {
  fail(`The image was not confirmed. Look at: gh run view ${runId} --log-failed. Then run this again`)
}

const url = execFileSync(
  'gh',
  ['release', 'create', tag, '--verify-tag', '--title', `${tag} — ${summary}`, '--notes-file', '-'],
  { input: notes, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] },
)
console.log(`✓ ${tag} is released: ${url.trim()}`)
