---
name: add-command
description: Add or change an `sf clean` command or flag in sf-clean-retrieve. Use when creating a new subcommand, adding a flag to `sf clean retrieve`, or changing a command's output.
# Maintenance skill for this repo.
metadata:
  internal: true
---

# Adding a clean command or flag

Commands stay thin. Logic lives in `src/core` where it's unit-tested without an org.

1. **Core logic**: `src/core/<feature>.ts`. Take plain data or structural types (like `ComponentLike`, `SourceLike`, `TypeLike`) rather than SDR classes or a connection, so tests can build inputs by hand.
2. **Command**: `src/commands/clean/<name>.ts`, copying the shape of `retrieve.ts`:
   - `public static override readonly summary`, `description`, `examples` (use `<%= config.bin %> <%= command.id %>`), and a `summary` on each flag. Write summaries as one plain sentence. Keep each example short enough that `    $ sf clean <name> ...` stays under 120 characters, or `oclif readme` wraps it differently on Linux and Windows.
   - `Flags.requiredOrg()` + `Flags.orgApiVersion()` when it reads the org.
   - Don't reuse `-o` (target-org), `-x` (manifest), `-m` (metadata), `-d` (source-dir), or `-w` (wait) for anything else; they match `sf project retrieve start`.
   - Return a JSON-serializable result type, exported from `src/index.ts`. Adding a field is fine; removing or renaming one is a breaking change (`feat!`).
3. **Safety**: anything that deletes files needs a `--dry-run` path that reports the same plan, must do nothing when a retrieve fails, and must respect `.forceignore`. Whole-component deletion must keep anything not committed to git.
4. **Tests**: unit tests in `test/`, a NUT in `test/commands/clean/` only if it runs without an org, and a case in `test/org-nuts/` when the change affects what's retrieved or deleted.
5. **Docs**: `npm run readme` regenerates the command reference; update the prose sections of `README.md` by hand.
6. Run the `verify` skill, then commit with the `commit` skill (`feat(<name>): ...`).

## Domain rules to keep

- A plain retrieve (SDR) only deletes stale files at the top level of a bundle folder; nested stale files survive. That's the gap this plugin fills.
- Don't use `RetrieveResult.getFileResponses()` to decide deletions: for mixedContent types it lists files read back from disk, so stale files show as "Changed". Compare against a retrieve into a temporary folder instead.
- `listMetadata` can't list in-folder types (reports, dashboards, documents, email templates) without a folder, and returns nothing for some types. Never treat an empty list as "everything was deleted".
