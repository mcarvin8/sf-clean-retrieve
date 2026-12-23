# sf-clean-retrieve

Salesforce CLI plugin (`sf clean retrieve`) that retrieves metadata and removes stale files from folder-based components, plus whole components the org no longer has (`--delete-missing`).

- Logic in `src/core`, a thin oclif command in `src/commands/clean`. `src/core/retrieve.ts` holds `cleanRetrieve()`, the whole run, exported from `src/index.ts` for sf-clean-retrieve-vscode; the command only parses flags and prints its events. Keep `src/core` free of oclif and `sf-plugins-core` so the library can be bundled without them. Help text lives in the command's static `summary`, `description`, `examples` and flag `summary` fields (no `messages/` folder).
- Tooling: npm, Biome, Vitest, knip, wireit, husky + commitlint, release-please. No ESLint, Prettier, Mocha, nyc, or yarn.
- Never add Claude/AI attribution (Co-Authored-By trailers, "Generated with Claude Code") to commits or PRs.

Skills in `.claude/skills`:

- `commit`: Conventional Commits, hooks, no attribution.
- `pull-request`: PR title/description, no attribution.
- `verify`: build, lint, test, NUTs, Windows Vitest gotcha.
- `add-command`: adding or changing a `clean` command or flag.
