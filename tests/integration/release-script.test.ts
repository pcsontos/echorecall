import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// Runs scripts/release.ts in a throwaway repo: `origin` is a local folder and `gh` is a fake,
// so nothing can reach GitHub.
const script = resolve('scripts/release.ts')
const FAKE_GH = `#!/bin/sh
echo "$*" >> "$GH_DIR/calls"
case "$1 $2" in
  "release list") cat "$GH_DIR/releases" ;;
  "run list") echo 42 ;;
  "run watch") exit "$(cat "$GH_DIR/watch-status")" ;;
  "release create") cat > "$GH_DIR/notes"; echo https://example.test/release ;;
esac
`
let dir: string
let repo: string
let env: NodeJS.ProcessEnv

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim()
const remoteTags = () => git('ls-remote', '--tags', 'origin')
const ghFile = (name: string) => join(dir, name)
const release = (args = ['The summary'], input = 'y\n') =>
  spawnSync(process.execPath, [script, ...args], { cwd: repo, env, input, encoding: 'utf8' })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'echorecall-release-'))
  repo = join(dir, 'repo')
  env = {
    ...process.env,
    PATH: `${dir}:${process.env.PATH}`,
    GH_DIR: dir,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.test',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.test',
  }
  writeFileSync(ghFile('gh'), FAKE_GH)
  chmodSync(ghFile('gh'), 0o755)
  writeFileSync(ghFile('releases'), '[{"tagName":"v1.0.0"}]')
  writeFileSync(ghFile('watch-status'), '0')
  execFileSync('git', ['init', '-q', '--bare', join(dir, 'origin.git')], { env })
  execFileSync('git', ['init', '-q', '-b', 'master', repo], { env })
  writeFileSync(join(repo, 'package.json'), '{"version":"1.1.0"}')
  writeFileSync(
    join(repo, 'CHANGELOG.md'),
    '# Changelog\n\n## v1.1.0 — today\n\nNew text.\n\n### Fixes\n\n- One\n\n## v1.0.0 — before\n\nOld text.\n',
  )
  git('add', '.')
  git('commit', '-qm', 'release')
  git('remote', 'add', 'origin', join(dir, 'origin.git'))
  git('push', '-q', 'origin', 'master')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('pnpm release', () => {
  it('pushes an annotated tag and creates the release from its changelog section', () => {
    const result = release()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(git('cat-file', '-t', 'v1.1.0')).toBe('tag')
    expect(remoteTags()).toContain(`${git('rev-parse', 'HEAD')}\trefs/tags/v1.1.0^{}`)
    expect(readFileSync(ghFile('notes'), 'utf8')).toBe('New text.\n\n### Fixes\n\n- One')
    expect(readFileSync(ghFile('calls'), 'utf8')).toContain('--title v1.1.0 — The summary')
  })

  it('creates no release when the workflow fails, and finishes when run again', () => {
    writeFileSync(ghFile('watch-status'), '1')
    expect(release().status).toBe(1)
    expect(existsSync(ghFile('notes'))).toBe(false)

    // master may move on before the second try; the tag must stay where it was.
    const tagged = remoteTags()
    git('commit', '-q', '--allow-empty', '-m', 'later')
    git('push', '-q', 'origin', 'master')
    writeFileSync(ghFile('watch-status'), '0')
    expect(release().status).toBe(0)
    expect(existsSync(ghFile('notes'))).toBe(true)
    expect(remoteTags()).toBe(tagged)
  })

  it.each<[string, () => void, string]>([
    ['another branch', () => git('switch', '-qc', 'other'), 'Switch to master'],
    ['uncommitted changes', () => writeFileSync(join(repo, 'x'), ''), 'uncommitted'],
    ['an unpushed commit', () => git('commit', '-q', '--allow-empty', '-m', 'x'), 'differs'],
    ['a released version', () => writeFileSync(ghFile('releases'), '[{"tagName":"v1.1.0"}]'), 'already released'],
    [
      'no changelog section',
      () => {
        writeFileSync(join(repo, 'CHANGELOG.md'), '## v1.1.01 — x\n\nText\n')
        git('commit', '-qam', 'x')
        git('push', '-q', 'origin', 'master')
      },
      'CHANGELOG.md has no text',
    ],
  ])('publishes nothing with %s', (_name, arrange, message) => {
    arrange()
    const result = release()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(message)
    expect(remoteTags()).toBe('')
  })

  it.each([
    ['no summary', [], 'y\n'],
    ['the answer no', ['The summary'], 'n\n'],
    ['only Enter', ['The summary'], '\n'],
  ])('publishes nothing with %s', (_name, args, input) => {
    expect(release(args, input).status).toBe(1)
    expect(remoteTags()).toBe('')
  })
})
