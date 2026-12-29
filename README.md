# sf-clean-retrieve

[![NPM](https://img.shields.io/npm/v/sf-clean-retrieve.svg?label=sf-clean-retrieve)](https://www.npmjs.com/package/sf-clean-retrieve)
[![Downloads/week](https://img.shields.io/npm/dw/sf-clean-retrieve.svg)](https://npmjs.org/package/sf-clean-retrieve)
[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](https://raw.githubusercontent.com/mcarvin8/sf-clean-retrieve/refs/heads/main/LICENSE.md)
[![VS Code Extension](https://img.shields.io/github/v/release/mcarvin8/sf-clean-retrieve-vscode?label=VS%20Code%20Extension)](https://marketplace.visualstudio.com/items?itemName=mcarvin8.sf-clean-retrieve-vscode)
[![codecov](https://codecov.io/gh/mcarvin8/sf-clean-retrieve/graph/badge.svg)](https://codecov.io/gh/mcarvin8/sf-clean-retrieve)
[![Mutation testing badge](https://img.shields.io/endpoint?style=flat&url=https%3A%2F%2Fbadge-api.stryker-mutator.io%2Fgithub.com%2Fmcarvin8%2Fsf-clean-retrieve%2Fmain)](https://dashboard.stryker-mutator.io/reports/github.com/mcarvin8/sf-clean-retrieve/main)

Retrieve Salesforce metadata without leaving stale files behind.

`sf project retrieve start` writes what the org returns, but it doesn't clean up what the org no longer has. Rename a page in an Experience Builder site, delete a module from an LWC, or remove an image from a static resource, and the old file stays in your project. Developers commit it with their next retrieve, and it gets deployed again, sometimes undoing the change someone made in the org.

`sf-clean-retrieve` runs the same retrieve and then removes those leftovers: files inside Experience Bundles, Digital Experiences, LWC, Aura and static resources that the org dropped, at any depth. With `--delete-missing`, it also deletes whole components the org no longer has, such as an LWC someone deleted, while keeping anything that's new local work.

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>

  - [Requirements](#requirements)
  - [Install](#install)
  - [Quick start](#quick-start)
  - [Why stale files happen](#why-stale-files-happen)
  - [How it works](#how-it-works)
  - [Components the org no longer has](#components-the-org-no-longer-has)
  - [What it never deletes](#what-it-never-deletes)
  - [Use from code](#use-from-code)
  - [CLI Command Reference](#cli-command-reference)
  - [Issues](#issues)
  - [License](#license)
</details>

---

## Requirements

- [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli)
- Node.js 22.22 or later
- A Salesforce DX project and an authenticated org to retrieve from
- `git` on the path, and a git repository, for `--delete-missing`

## Install

```bash
sf plugins install sf-clean-retrieve@x.y.z
```

The plugin isn't signed, so `sf plugins install` asks you to confirm. To skip the prompt (for example on shared developer machines), add `sf-clean-retrieve` to `unsignedPluginAllowList.json` in your sf config folder.

## VS Code extension

Prefer to work in the editor? [SF Clean Retrieve for VS Code](https://marketplace.visualstudio.com/items?itemName=mcarvin8.sf-clean-retrieve-vscode) runs `sf clean retrieve` against your default org from the Command Palette. You don't need to install the plugin separately to use the VS Code extension, it's bundled with it.

## Quick start

```bash
# 1. See what's stale in an Experience Builder site, without changing anything
sf clean retrieve --target-org dev --metadata ExperienceBundle:Customer_Portal1 --dry-run

# 2. Retrieve it and remove the stale files
sf clean retrieve --target-org dev --metadata ExperienceBundle:Customer_Portal1

# 3. Retrieve a manifest, and also delete components the org no longer has
sf clean retrieve --target-org dev --manifest manifest/package.xml --delete-missing --dry-run
sf clean retrieve --target-org dev --manifest manifest/package.xml --delete-missing

# 4. Review the result like any retrieve
git status
```

Example output:

```
Retrieving 1 folder-based component(s) into a temporary folder... Succeeded
Retrieving 1 component(s)... Succeeded
Retrieved 1 component(s).
Removed 2 stale file(s) from ExperienceBundle Customer_Portal1:
  force-app/main/default/experiences/Customer_Portal1/views/oldPage.json
  force-app/main/default/experiences/Customer_Portal1/routes/oldPage.json
```

## Why stale files happen

Folder-based components (Experience Bundles, Digital Experiences, LWC, Aura, folder static resources and the other bundle types) are a directory of files rather than a single file. When a retrieve writes one, the Salesforce CLI's source library only compares the **top level** of the component's folder with what the org returned:

| Local file the org no longer has | Removed by a plain retrieve? |
| --- | --- |
| Directly in the component folder, such as `lwc/card/old.js` | Yes |
| In a subfolder the org no longer has | Yes, with the subfolder |
| In a subfolder that still exists, such as `experiences/Portal/views/oldPage.json` | **No** |

The last row is the common one. An Experience Bundle's `views/`, `routes/` and `themes/` folders always exist, so every renamed or removed page stays behind, and so do nested files in static resources and LWC or Aura subfolders.

Whole components are worse: a retrieve never returns a component that was deleted in the org, so nothing tells you its local copy is stale.

## How it works

1. **The org's file list.** The folder-based components you asked for are retrieved into a temporary folder first, which gives the exact list of files the org has for each one.
2. **The normal retrieve.** Everything you asked for is retrieved into your project, exactly like `sf project retrieve start` with the same `--manifest`, `--metadata` or `--source-dir`.
3. **The cleanup.** Each local file in those components that isn't in the org's list is deleted, then any folders that leaves empty.

`--dry-run` stops after step 1 and lists what would be removed. Only the temporary retrieve runs, so your project isn't touched. The `--json` result lists every removed file as a project-relative path.

## Components the org no longer has

With `--delete-missing`, the command also lists the requested types in the org (Metadata API `listMetadata`) and deletes each local component of those types that the org doesn't have.

The components it checks follow what you asked for:

- a whole type (`-m LightningComponentBundle`, `<members>*</members>` in a manifest, or `--source-dir`) checks every local component of that type;
- named components (`-m ApexClass:OldHelper`) check just those.

A local component that isn't in the org might be new work that hasn't been deployed yet, so it's deleted only when all of these are true:

- **Every file of it is committed to git, unchanged.** A component with a new or edited file is kept, and listed in `keptComponents` with the reason. Outside a git repository, no component is deleted.
- **The org listed at least one component of its type.** An empty list more likely means the Metadata API can't list that type than that every component is gone, so the type is skipped and listed in `uncheckedTypes`.
- **Its type isn't filed in folders.** Reports, dashboards, documents, email templates and their folders are never checked.
- **The retrieve didn't return it** after all.

Names are compared case-insensitively, so a difference in case never deletes anything. Run it with `--dry-run` first; deleted files are ordinary git changes that `git restore` brings back.

## What it never deletes

- Anything, when either retrieve fails. Components the org didn't return keep all their files.
- Files your `.forceignore` matches.
- Files outside a folder-based component's folder, except whole components removed with `--delete-missing`.
- Components with uncommitted changes or files not in git, even with `--delete-missing`.

Single-file metadata types (Apex classes, objects, fields and so on) can't go stale this way: a retrieve overwrites their file. They're only affected by `--delete-missing`.

## Use from code

The package also exports the command's logic, for tools such as editor extensions that run it without the CLI. It is ESM-only.

```ts
import { AuthInfo, Connection } from '@salesforce/core';
import { cleanRetrieve } from 'sf-clean-retrieve';

const connection = await Connection.create({ authInfo: await AuthInfo.create({ username: 'dev@example.com' }) });
const result = await cleanRetrieve({
  connection,
  projectDir: '/path/to/project',
  sourceDirs: ['force-app/main/default/lwc'],
  dryRun: true,
  onEvent: (e) => console.log(e.type, 'message' in e ? e.message : e.status),
});
```

Options match the flags: `manifest`, `metadata`, `sourceDirs` (relative paths resolve against `projectDir`), `apiVersion`, `wait`, `deleteMissing` and `dryRun`. It returns the same result as `--json`. `onEvent` receives `retrieveStart`/`retrieveEnd` around each retrieve, `warning`s, and the report's `info` lines. If a retrieve fails it throws an `SfError` and removes nothing.

## CLI Command Reference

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

## Issues

Bugs or feature requests? Submit an [issue](https://github.com/mcarvin8/sf-clean-retrieve/issues).

---

## License

[MIT](LICENSE.md)
