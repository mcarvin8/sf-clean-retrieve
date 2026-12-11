# sf-clean-retrieve

[![NPM](https://img.shields.io/npm/v/sf-clean-retrieve.svg?label=sf-clean-retrieve)](https://www.npmjs.com/package/sf-clean-retrieve)
[![Downloads/week](https://img.shields.io/npm/dw/sf-clean-retrieve.svg)](https://npmjs.org/package/sf-clean-retrieve)
[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](https://raw.githubusercontent.com/mcarvin8/sf-clean-retrieve/refs/heads/main/LICENSE.md)
[![codecov](https://codecov.io/gh/mcarvin8/sf-clean-retrieve/graph/badge.svg)](https://codecov.io/gh/mcarvin8/sf-clean-retrieve)
[![Mutation testing badge](https://img.shields.io/endpoint?style=flat&url=https%3A%2F%2Fbadge-api.stryker-mutator.io%2Fgithub.com%2Fmcarvin8%2Fsf-clean-retrieve%2Fmain)](https://dashboard.stryker-mutator.io/reports/github.com/mcarvin8/sf-clean-retrieve/main)

A Salesforce CLI plugin that retrieves metadata **without leaving stale files behind** in folder-based components.

## Install

```bash
sf plugins install sf-clean-retrieve
```

The plugin is unsigned, so `sf` asks you to confirm the install. To skip the prompt, add `sf-clean-retrieve` to `unsignedPluginAllowList.json` in your sf config folder.

## The problem

`sf project retrieve start` writes the files the org returns, but it doesn't reliably remove local files that were renamed or removed in the org. The library behind it only compares the **top level** of a bundle's folder:

- a stale file directly in the bundle folder is removed (e.g. `lwc/card/old.js`);
- a stale **folder** that the org no longer has is removed;
- a stale file **inside a folder that still exists** is kept. In an Experience Bundle that's every renamed or removed page under `views/`, `routes/`, `themes/` and similar, because those folders always exist. The same goes for nested files in static resources and LWC/Aura subfolders.

Those leftover files then get committed and deployed again.

## What `sf clean retrieve` does

1. Retrieves the folder-based components you asked for into a **temporary folder**, to get the org's exact file list.
2. Runs the **normal retrieve** into your project, exactly like `sf project retrieve start`.
3. Deletes each local file in those bundles that **the org no longer has**, then any folders that leaves empty.

Safety:

- Nothing is deleted if either retrieve fails, or for components the org didn't return.
- Files your `.forceignore` matches are never deleted.
- Only files **inside** a folder-based component's folder are ever deleted: never whole components, never other files.
- `--dry-run` lists what would be removed and changes nothing (only the temporary retrieve runs).

Folder-based types include ExperienceBundle, DigitalExperienceBundle / DigitalExperience, LightningComponentBundle, AuraDefinitionBundle, StaticResource (folder resources) and the other bundle types in the metadata registry.

## Usage

```bash
# Preview
sf clean retrieve --target-org dev --metadata ExperienceBundle:Customer_Portal1 --dry-run

# Retrieve and clean
sf clean retrieve --target-org dev --metadata ExperienceBundle:Customer_Portal1
sf clean retrieve --target-org dev --manifest manifest/package.xml
sf clean retrieve --target-org dev --source-dir force-app/main/default/lwc
```

| Flag | Description |
|---|---|
| `-o, --target-org` | Org to retrieve from (required). |
| `-x, --manifest` | Retrieve the components in a package.xml. |
| `-m, --metadata` | Metadata to retrieve, e.g. `ExperienceBundle:Customer_Portal1` or `LightningComponentBundle` (repeatable). |
| `-d, --source-dir` | Retrieve the components in a local directory (repeatable). |
| `-w, --wait` | Minutes to wait for each retrieve (default 33). |
| `--delete-missing` | Also delete whole local components the org no longer has (see below). |
| `--dry-run` | List what would be removed without changing the project. |
| `--api-version` | API version for the retrieve. |
| `--json` | Machine-readable result: `status`, `retrieved`, `removed` (project-relative paths), `deletedComponents`, `keptComponents`, `uncheckedTypes`, `warnings`. |

Example output:

```
Retrieving 1 folder-based component(s) into a temporary folder... Succeeded
Retrieving 1 component(s)... Succeeded
Retrieved 1 component(s).
Removed 2 stale file(s) from ExperienceBundle Customer_Portal1:
  force-app/main/default/experiences/Customer_Portal1/views/oldPage.json
  force-app/main/default/experiences/Customer_Portal1/routes/oldPage.json
```

Review the deletions with `git status` / `git diff` before committing, as with any retrieve.

## Deleting components the org no longer has

A retrieve never returns a component that was deleted in the org (for example an LWC someone removed), so its local copy stays. With `--delete-missing`, the command also lists the requested types in the org (Metadata API `listMetadata`) and deletes each local component of those types that the org doesn't have:

```bash
sf clean retrieve --target-org dev --metadata LightningComponentBundle --delete-missing --dry-run
sf clean retrieve --target-org dev --manifest manifest/package.xml --delete-missing
```

Which components are checked follows what you asked for: every local component of a type requested with a wildcard (`-m LightningComponentBundle`, `<members>*</members>`, `--source-dir`), or only the named ones (`-m ApexClass:OldHelper`).

A local component that isn't in the org may be new work that hasn't been deployed yet, so it's only deleted when:

- **every file of it is committed to git, with no changes**. A component with a new or edited file is kept and reported as kept (`keptComponents`). Outside a git repository, nothing is deleted;
- the org **listed at least one component of its type**. An empty list is more likely a type the Metadata API can't list than every component being gone, so the type is reported as not checked (`uncheckedTypes`);
- its type isn't **filed in folders**: reports, dashboards, documents, email templates and their folders are never checked;
- the retrieve **didn't return it** after all.

Names are compared case-insensitively, so a difference in case never deletes anything. Use `--dry-run` first; the deletions are ordinary file deletions that `git restore` brings back.

## Commands

<!-- commands -->
* [`sf clean retrieve`](#sf-clean-retrieve)

## `sf clean retrieve`

Retrieve metadata and remove stale files from folder-based components.

```
USAGE
  $ sf clean retrieve -o <value> [--json] [--flags-dir <value>] [--api-version <value>] [-x <value>] [-m <value>...]
    [-d <value>...] [-w <value>] [--delete-missing] [--dry-run]

FLAGS
  -d, --source-dir=<value>...  Retrieve the components in this local directory.
  -m, --metadata=<value>...    Metadata to retrieve, e.g. ExperienceBundle:Customer_Portal1 or LightningComponentBundle.
  -o, --target-org=<value>     (required) Username or alias of the target org. Not required if the `target-org`
                               configuration variable is already set.
  -w, --wait=<value>           [default: 33] Minutes to wait for each retrieve.
  -x, --manifest=<value>       Retrieve the components in this manifest (package.xml).
      --api-version=<value>    Override the api version used for api requests made by this command
      --delete-missing         Also delete whole local components of the requested types that the org no longer has
                               (git-tracked, unchanged ones only).
      --dry-run                List the stale files without changing your project (retrieves into a temporary folder
                               only).

GLOBAL FLAGS
  --flags-dir=<value>  Import flag values from a directory.
  --json               Format output as json.

DESCRIPTION
  Retrieve metadata and remove stale files from folder-based components.

  A plain retrieve writes the files the org returns but leaves behind files that were renamed or removed in the org, for
  example in the views/ and routes/ folders of an Experience Bundle. This command first retrieves the folder-based
  components (ExperienceBundle, DigitalExperience, LightningComponentBundle, AuraDefinitionBundle, folder static
  resources, and others) into a temporary folder to get the org's exact file list, then runs the normal retrieve into
  your project, then deletes each local bundle file the org no longer has. Nothing is deleted if a retrieve fails, for
  components the org did not return, or for files your .forceignore matches. Use --dry-run to list what would be removed
  without changing anything.

  With --delete-missing, it also deletes whole local components of the requested types that the org no longer has (for
  example an LWC deleted in the org), as listed by the Metadata API. Only components whose files are all committed to
  git and unchanged are deleted, so new local work is never touched; reports, dashboards, documents, email templates and
  their folders are never checked, nor any type the org lists nothing for.

EXAMPLES
  $ sf clean retrieve --target-org dev --metadata ExperienceBundle:Customer_Portal1

  $ sf clean retrieve --target-org dev --manifest manifest/package.xml --dry-run

  $ sf clean retrieve --target-org dev --source-dir force-app/main/default/lwc

  $ sf clean retrieve --target-org dev --metadata LightningComponentBundle --delete-missing --dry-run
```

_See code: [src/commands/clean/retrieve.ts](https://github.com/mcarvin8/sf-clean-retrieve/blob/main/src/commands/clean/retrieve.ts)_
<!-- commandsstop -->

## Not covered

- Whole components removed from the org, unless you pass `--delete-missing` (above).
- Non-folder types: their single file is overwritten by the retrieve, so they can't go stale this way.

## Development

```bash
npm ci
npm run build
npm test                 # unit tests with coverage, type-check, lint (no org needed)
npm run test:nuts        # runs the built plugin (no org needed)
npm run test:nuts:org    # against a new scratch org; needs TESTKIT_AUTH_URL (a Dev Hub's sfdx auth URL)
sf plugins link .
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, ...): release-please uses them to open release PRs, and merging a release PR publishes to npm.

## License

MIT
