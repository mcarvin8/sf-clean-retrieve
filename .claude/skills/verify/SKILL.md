---
name: verify
description: Build, lint, and test sf-clean-retrieve. Use before committing, before opening a PR, after changing src/ or test/, or when asked to run the tests, check coverage, run NUTs, or run mutation testing.
# Maintenance skill for this repo.
metadata:
  internal: true
---

# Verifying changes

Uses npm (not yarn), Biome (not ESLint/Prettier), and Vitest (not Mocha/nyc). Scripts run through wireit, which caches results.

| Command | What it does |
| --- | --- |
| `npm run build` | `tsc` compile + `biome check` |
| `npm run test` | Type-checks tests, runs Vitest with coverage, lints |
| `npm run test:only` | Vitest with coverage only |
| `npm run lint:dependencies` | knip: unused files, exports, dependencies |
| `npm run lint:engine` | ls-engines: `engines.node` matches the dependency graph |
| `npm run format` | Biome format `src` and `test` |
| `npm run test:nuts` | NUTs through the built plugin, no org (`test/commands/**/*.nut.ts`) |
| `npm run test:nuts:org` | NUTs against a new one-day scratch org (`test/org-nuts`) |
| `npm run test:mutation:incremental` | Stryker on `src` files changed vs `origin/main` |
| `npm run readme` | Regenerate the README command reference |

Coverage thresholds (in `vitest.config.ts`): 95% on lines, statements, branches, and functions. CI fails below them. Coverage only counts files the unit tests import, so keep logic in `src/core`.

## Org NUTs

`test:nuts:org` needs a Dev Hub's sfdx auth URL in `TESTKIT_AUTH_URL`. Set it without printing it:

```powershell
$env:TESTKIT_AUTH_URL = (sf org auth show-sfdx-auth-url --target-org <dev hub> --json | ConvertFrom-Json).result.sfdxAuthUrl
npm run test:nuts:org
Remove-Item Env:TESTKIT_AUTH_URL
```

The fixture is `test/fixtures/org-project`. The test deploys it, then adds stale files and components locally and checks what `clean retrieve` removes and keeps.

## Mutation testing

Stryker doesn't support TypeScript 7. CI pins TypeScript 6 first (`npm install typescript@6.0.3 --no-save`); do the same locally, then `npm install` to restore.

## Windows gotcha

Run Vitest from a path with an upper-case drive letter (`C:\...`). From `c:\...`, Vitest can load two copies of itself and every file fails with `TypeError: Cannot read properties of undefined (reading 'config')`. In PowerShell: `Set-Location 'C:\Users\...\sf-clean-retrieve'` first.

## Test layout

- `test/clean.test.ts`: stale-file logic in `src/core/clean.ts`, with temp folders.
- `test/missing.test.ts`: `--delete-missing` logic in `src/core/missing.ts`, with real temp git repos.
- `test/commands/clean/retrieve.nut.ts`: help and error handling through the built plugin.
- `test/org-nuts/clean-retrieve.nut.ts`: the full command against a scratch org.

Don't name a source folder `lib` anywhere: `.gitignore`, Biome, and Stryker ignore every `lib` folder, not just the build output.
