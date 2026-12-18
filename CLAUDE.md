<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan
at specs/009-litellm-tts-gateway/plan.md
<!-- SPECKIT END -->

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues in the private `pcsontos/issue-tracker` repo, labelled `project-echorecall`, managed with the `gh` CLI. Never open issues in `pcsontos/echorecall`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles use their default label strings. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` plus `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Agent memory

Durable working rules and private references live in the private issue-tracker clone; where the clone is missing, the import is skipped.

@~/github/pcsontos/issue-tracker/echorecall/agent-memory.md
