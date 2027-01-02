# EchoRecall

Turn written text into spoken audio and keep a permanent, browsable library of
everything you've generated. EchoRecall is a small web app: build a list of
text, pick a voice and format, and generate a whole batch at once — every
successful clip is saved so you can replay, retag, download, or delete it later
without regenerating.

- **Generation workspace** — a single scrolling queue builder: type a script or preview and import `.txt`, YAML, or JSON batches, choose Voice/Model/Format and visible metadata fields, then edit, select, reorder, bulk-delete, save/load, and generate pending rows. A downloadable YAML example and [batch format guide](docs/batch-import.md) make the structured contract reusable. Generation targets checked rows (or all rows), reports per-item progress, cost, and failures, supports graceful cancellation, and removes successful rows while keeping failures for retry.
- **Voices, models & formats** — choose a voice and model, and render to MP3, WAV, FLAC, Opus, AAC, or PCM.
- **Pauses** — `[pause]`, `[pause 1.5s]`, `[pause 800ms]` or `[pause 1m]` in the text becomes real silence, up to 1 minute each, with any model. Works with MP3, WAV, and PCM.
- **Slow, fast and spelled-out passages** — `[slow]…[/slow]` and `[fast]…[/fast]` change the Tempo of a passage (0.7× and 1.15×; no effect with `gpt-4o-mini-tts`), `[spell]TV[/spell]` spells it out. Changing the Tempo within a text works with MP3, WAV, and PCM; a text entirely inside `[slow]` or `[fast]` works with every format. An item can hold 50 pauses and slow, fast or spelled-out passages in all.
- **Standards-based metadata** — attach title, artist, album, genre, comment, languages, a recording date, and repeatable custom text/URL tags, written as ID3v2.4 / Vorbis comments where the format supports them. FLAC and Opus only allow ASCII field names, so a custom field is stored there without accents (`Vendég` → `VENDEG`), and one whose name has no ASCII form (such as `Гость`) is left out of the file; the Library keeps the original name.
- **Persistent library** — every generation is stored (SQLite + on-disk audio under `data/`) and survives restarts; replay makes no new provider call. Files are saved with human-readable, title-slugged names under a `YYYY/MM/DD` folder.
- **Library workspace** — the same two-pane layout (results table + an audio-tags panel with previous/next), plus a **waveform review player** with zoom and loop regions (playback aid only — it never modifies the audio). Server-side search, sort, filter (voice/format/date), and pagination; rename, retag, delete, or bulk-clean by filter.
- **Personalize** — light/dark theme and language (English / Hungarian, Hungarian default), persisted per browser.
- **In-app OpenAI key** — optionally set/replace/clear the OpenAI key from **Settings** (a modal opened from the toolbar or header); it is encrypted at rest and never returned to the client.
- **Versioned** — the running app version is shown in the header and bumped with one release command.

There is no built-in authentication — secure network access yourself (localhost,
reverse proxy, or VPN).

## Stack

TypeScript (strict) on Node.js · Nuxt 4 (Vue 3 + Nitro) · `@nuxt/ui` v4 (+ color-mode,
dashboard primitives) · `@nuxtjs/i18n` (en/hu) · `wavesurfer.js` (Library waveform review,
display/playback only) · `yaml` (strict YAML 1.2 and JSON duplicate-property checks) · OpenAI TTS · multi-format audio with ID3/Vorbis tagging via
`taglib-wasm` · MP3 encoding via `wasm-media-encoders` (both pure WASM — no system binary) · SQLite (`better-sqlite3`) + filesystem
audio under `data/` · Vitest + `@nuxt/test-utils` · Docker Compose. A framework-agnostic
core lives in `src/core/`; the Nuxt server (`server/`) and UI (`app/`) are adapters over it.

## Prerequisites

- **Node.js 26.15.0** — pinned in `.mise.toml` / `.node-version`. Using [mise](https://mise.jdx.dev)
  (`mise install`) is recommended; the native `better-sqlite3` addon must be built
  against this version. (Node ≥ 24.23 is required for the WASM tagger.)
- **pnpm 12** (`npm install -g pnpm@12.6.0`; Node 26 comes without Corepack).
- An **OpenAI API key** with TTS access — set it in `.env` or in **Settings** (the in-app modal).

## Local development

```bash
pnpm install
cp .env.example .env          # then set NUXT_OPENAI_API_KEY=sk-... (or set it in Settings)
pnpm dev                      # http://localhost:3102
```

Environment variables (server-only; never commit real keys):

| Variable                     | Required | Default  | Purpose                                                                 |
| ---------------------------- | -------- | -------- | ----------------------------------------------------------------------- |
| `NUXT_OPENAI_API_KEY`        | no\*     | —        | OpenAI key for TTS. \*Required unless you set one in Settings.           |
| `NUXT_OPENAI_BASE_URL`       | yes\*\*  | —        | Address of the OpenAI-compatible speech Gateway (for example LiteLLM `http://localhost:4000/v1`). \*\*Required unless you set it in Settings → Connection (the in-app value wins over this env). There is no default: without an address nothing is sent anywhere, and Generate says so. |
| `NUXT_DATA_DIR`              | no       | `./data` | Where the SQLite DB + audio are kept.                                   |
| `NUXT_APP_SECRET`            | no       | —        | 32+ char secret enabling the encrypted in-app OpenAI key; unset → env key only. |

Voices per model: the Voice menu on Generate shows the voices a model lists on the
Gateway in `model_info.voices` (LiteLLM `/model/info`), in that order, the first one being
the fallback. A model without a list offers the 13 built-in OpenAI voices.

```yaml
model_list:
  - model_name: voicestudio-omnivoice
    litellm_params: { ... }
    model_info:
      mode: audio_speech
      voices:
        - { id: "<voice_id>", label: "<name>" }
```

Any voice id can also be typed into the Voice menu's search field ("Use voice id …"), so an
OpenAI-compatible service whose voices no list knows can be tried with only its address and key. The id must
start with a letter or digit and hold only letters, digits and `_ . / : + -` (at most 128).

Default tag values (Artist, Album, Genre, Comment, Languages — Title is never defaulted)
are configured in **Settings** ("Default tag values") and persisted in the app;
they are no longer set via environment variables. Upgrading from a release that used
`NUXT_DEFAULT_TAG_*`? Those values are not migrated — re-enter them once in Settings.

## Tests, types, and lint

```bash
pnpm test            # core unit + server integration (TTS provider mocked — no live calls)
pnpm test:component  # Vue component tests (@nuxt/test-utils)
pnpm test:adapters   # GATED: real taglib-wasm tagger and MP3 encoder (+ optional live OpenAI if keyed)
pnpm typecheck       # nuxt typecheck
pnpm lint            # eslint + check:arch + check:unused
pnpm check:arch      # boundaries between app/, server/ and src/core/, and import cycles (dependency-cruiser)
pnpm check:unused    # unused files, exports and dependencies (knip)
pnpm graph           # writes graph.svg, the dependencies between the folders (gitignored)
```

`check:arch`, `check:unused`, `graph` and `lint` need the files that `nuxt prepare` generates in
`.nuxt/`. `pnpm install` runs it; after adding or renaming a component or composable, run `pnpm nuxt prepare` again if the dev
server is not running. `pnpm graph` needs [Graphviz](https://graphviz.org) (`brew install graphviz`).
The rules are in `.dependency-cruiser.mjs`, the exceptions to the dead-code check in `knip.ts`.
Point to `src/core/` with `import.meta.dirname`, not with `new URL(…, import.meta.url)`: knip
treats a file named in `new URL` as an entry and does not check its exports.

The default suites mock the TTS provider and tagger at the core port boundary, so they
never touch the network or a system binary. The real WASM tagger and MP3 encoder are
exercised only by the opt-in `test:adapters` suite.

## Release

In Claude Code, `/release` does all of this, changelog included, and asks once before it publishes. By
hand:

1. On a release branch, raise the version. This only changes `version` in `package.json`:

   ```bash
   pnpm bumpp <patch|minor|major>
   ```

2. Describe the release at the top of `CHANGELOG.md`.
3. Run `pnpm test:component`: the publishing workflow does not run the component tests.
4. Commit both files as `chore: Release vX.Y.Z`, open a PR and merge it.
5. Publish it from an up-to-date `master`. The summary becomes part of the GitHub Release's title:

   ```bash
   git switch master && git pull
   pnpm release "<summary>"
   ```

`pnpm release` shows the release notes and asks before it publishes. Then it tags `master` and pushes
the tag, which publishes the [Docker image](#published-image), waits for that workflow, and creates
the GitHub Release from the `CHANGELOG.md` section. It needs the `gh` CLI, signed in. If it stops
halfway, run it again: it continues where it stopped.

Use the `bumpp` script, not `bumpp` directly: on its own it also commits, tags and pushes, and the
image would be published before the merge.

The sidebar shows the version from `package.json`, so it needs no further edit. A release does not
update running installations: each one changes its image version itself.

## Docker

```bash
# Reads NUXT_* vars from .env; serves on http://localhost:3102
docker compose up --build -d
```

`docker-compose.yml` passes the OpenAI key, `NUXT_OPENAI_BASE_URL`, and `NUXT_APP_SECRET`
through from `.env`. The Gateway address is required, from `.env` or from Settings; the
others are optional. It also bind-mounts `./data` so the SQLite
database and generated audio persist across container recreation. No extra system packages
are needed — `better-sqlite3` is built in the image and the tagger ships as WASM via npm.
Stop with `docker compose down`.

To check that a built image works, give its name to the check script (after `pnpm install`):

```bash
docker build -t echorecall .
node scripts/check-image.ts echorecall
```

It starts the image on a free port with a temporary data folder and a fake Gateway, so it needs
no API key and leaves `data/` alone. It checks the Node and app versions, an MP3 with a pause, its
Tags, and that the Recording survives recreating the container. It exits with an error if any of
these fails, and removes its container and data either way.

### Published image

Each release from v1.2.1 on is a public image for `linux/arm64`, under its version (without the
`v`) and as `latest`:

```bash
docker pull ghcr.io/pcsontos/echorecall:1.2.1
```

It listens on port 3000 and keeps its data in `/app/data`; the environment variables are the ones
above. Inside a container `localhost` is the container itself, so a Gateway on the host needs
another address in `NUXT_OPENAI_BASE_URL`.

[`docker-publish.yml`](.github/workflows/docker-publish.yml) builds it when a `v*.*.*` tag is
pushed: it compares the tag with the `package.json` version, runs the unit and integration tests,
typecheck and lint, builds the image, runs the check script on it, and then pushes it. If any step
before the push fails, nothing is published. To try it before a release, start it by hand on
`master`; that run does everything except the push:

```bash
gh workflow run docker-publish.yml --ref master
```

## Project layout

```
src/core/      framework-agnostic domain: batch/, tts/, library/, settings/, shared/
server/        Nitro API routes (server/api/, incl. settings/) + DI container & error mapping
app/           Nuxt UI: components/ (generate, library, settings, common), composables/, pages/
public/        static browser assets, including the canonical batch YAML example
docs/          user-facing author guides, including the batch import contract
i18n/locales/  en.json · hu.json
tests/         unit/ · integration/ · component/ · adapters/ (gated)
scripts/       check-image.ts: proves that a built Docker image works
data/          runtime SQLite DB + audio/ + previews/ (gitignored; Docker volume)
specs/         feature specs, plans, data models, API contracts, quickstarts
```

## Documentation

The current feature — preview-first **structured batch import** for text, YAML, and JSON — is
documented in the [batch format guide](docs/batch-import.md) and specified in
[`specs/008-batch-import/`](specs/008-batch-import/) (see its
[`quickstart.md`](specs/008-batch-import/quickstart.md) for end-to-end validation steps).
The dashboard redesign is specified in
[`specs/005-dashboard-redesign/`](specs/005-dashboard-redesign/). The batch studio, formats,
tagging, library, settings, defaults, and versioning are
specified in [`specs/002-studio-enhancements/`](specs/002-studio-enhancements/); the original
single-generation baseline lives in
[`specs/001-tts-generation-library/`](specs/001-tts-generation-library/).

## Third-party notice

MP3 encoding uses [LAME](https://lame.sourceforge.io/), compiled to WebAssembly in
[`wasm-media-encoders`](https://github.com/arseneyr/wasm-media-encoders). The package itself is
MIT-licensed; LAME is licensed under the
[GNU LGPL](https://github.com/arseneyr/lame/blob/HEAD/COPYING)
([source](https://github.com/arseneyr/lame)).
