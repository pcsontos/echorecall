---
name: release
description: Release a new EchoRecall version, from the version bump and the changelog to the published Docker image and GitHub Release. Use when the user asks to release or publish a new version.
argument-hint: "patch | minor | major (empty: you propose it)"
---

# Release EchoRecall

You do every step. The user answers one question, at step 5. Asking for a release covers the release branch, its commit, the push and the PR. It does not cover the merge or the publishing.

Run `pnpm` with the Node version of the repo: `mise exec -- pnpm …`.

1. **Check.** Be on a clean, up-to-date `master`. List what is new: `git log $(git describe --tags --abbrev=0)..HEAD`. If nothing is new, say so and stop.
2. **Choose the step**, unless the user gave one: `major` if something users rely on stops working, `minor` for a new feature, otherwise `patch`. If nothing changed for someone who uses or installs EchoRecall, say that a release has no use yet, and stop.
3. **Prepare.** On `chore/release-vX.Y.Z`, run `pnpm bumpp <step> -y`. Then write the new section at the top of `CHANGELOG.md`:
   - Read the PRs and their issues, not only the commit subjects.
   - Follow the sections already there: `## vX.Y.Z — Month D, YYYY`, then only the headings that have content. English, and the words of `GLOSSARY.md`.
   - Write what changes for the user. Leave out refactoring, tests and tooling. Name every change that can surprise: changed behaviour, new limits.
4. **Open the PR.** Run `pnpm test`, `pnpm test:component`, `pnpm typecheck` and `pnpm lint` at the same time; stop if one fails. Only `package.json` and `CHANGELOG.md` may be changed. Commit as `chore: Release vX.Y.Z`, push, open the PR.
5. **Ask once.** Show the version, the whole changelog section, and a short summary for the release title. Ask whether to merge the PR and publish the version: publishing pushes the tag, the public Docker image and the GitHub Release. Wait for the answer. If the user changes the text, update the PR and ask again.
6. **Publish.** Squash-merge the PR and delete its branch. On the updated `master`, check that `HEAD` is the release commit, then run `echo y | pnpm release "<summary>"`. The `y` is the user's answer from step 5. If the script stops, fix the cause and run it again: it continues where it stopped.
7. **Report** the GitHub Release link. Then ask whether to install the version on peter-mbp, following "Updating" in `services/echorecall/README.md` of the homelab repo. That is a separate permission.
