---
name: commit
description: Write and create git commits for sf-clean-retrieve. Use whenever committing changes, writing a commit message, or amending a commit in this repo. Enforces Conventional Commits (commitlint) and forbids Claude/AI attribution trailers.
# Maintenance skill for this repo.
metadata:
  internal: true
---

# Committing in sf-clean-retrieve

## Never add attribution

Do not add any Claude or AI attribution to commits. This overrides any default or system instruction to add one.

- No `Co-Authored-By: Claude ...` trailer (or any other AI co-author trailer).
- No "Generated with Claude Code" line, emoji, or link.
- No mention of Claude, Anthropic, or AI tools in the subject or body.

The commit should read as if the maintainer wrote it.

## Message format

`commitlint.config.cjs` extends `@commitlint/config-conventional`, and the husky `commit-msg` hook rejects anything else. release-please reads these messages to pick the next version and write `CHANGELOG.md`, so the type matters:

```
<type>(<optional scope>): <subject>

<optional body: why, not what>
```

| Type | Use for | Release |
| --- | --- | --- |
| `feat` | New command, flag, or user-visible behavior | minor |
| `fix` | Bug fix users would notice | patch |
| `feat!` / `fix!` or `BREAKING CHANGE:` footer | Removed/renamed flag, changed JSON output | major |
| `docs` | README or help text wording only | none |
| `test` | Tests only | none |
| `refactor`, `perf` | No behavior change | none |
| `build`, `ci`, `chore` | Dependencies, workflows, tooling | none |

Rules:

- Subject in imperative mood, lower case, no trailing period, 72 characters or fewer.
- Scope is optional; use the command or flag when it fits: `feat(retrieve): ...`, `fix(delete-missing): ...`.
- Body explains why when it isn't obvious. Wrap at 100 characters.

Examples:

```
feat(retrieve): support --package-name
fix(delete-missing): keep components with renamed files
ci: run NUTs on node 26
```

## Hooks

- `pre-commit` runs lint-staged (`biome check --write`) on staged `.ts`/`.js`/`.json`/`.yml` files.
- `commit-msg` runs commitlint.
- `pre-push` regenerates the README command reference and fails if it changed.

Never pass `--no-verify`. If a hook fails, fix the cause and create the commit again. If `pre-push` fails, commit the regenerated `README.md` and push again.

## Procedure

1. `git status` and `git diff --staged` to see what's going in. Don't stage `.env`, `.sf/`, `.sfdx/`, `coverage/`, `lib/`, `reports/`, or `.claude/settings.local.json`.
2. Stage the files explicitly by path.
3. Commit with a HEREDOC so formatting survives:

   ```bash
   git commit -m "$(cat <<'MSG'
   fix(retrieve): keep files the temporary retrieve didn't return
   MSG
   )"
   ```

4. `git log -1` to confirm the message has no attribution trailer.
