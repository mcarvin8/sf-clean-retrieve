import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathKey } from './clean.js';

/** A whole local component: its type, name, and every file it's made of. */
export type LocalComponent = { type: string; fullName: string; files: string[] };

/** A local component that is kept, and why. */
export type KeptComponent = LocalComponent & { reason: string };

/** Anything shaped like an SDR SourceComponent. */
export type SourceLike = {
  type: { name: string };
  fullName: string;
  xml?: string;
  parent?: unknown;
  walkContent(): string[];
  getChildren(): SourceLike[];
};

/** Anything shaped like an SDR metadata registry type. */
export type TypeLike = { inFolder?: boolean; folderContentType?: string; isAddressable?: boolean };

/**
 * Whether the org's components of a type can be listed with one listMetadata call. In-folder types (reports,
 * dashboards, documents, email templates) need one call per folder, and their folders are a type of their own,
 * so both are left out rather than risk listing them incompletely.
 */
export function listable(type: TypeLike | undefined): boolean {
  return !!type && !type.inFolder && !type.folderContentType && type.isAddressable !== false;
}

/** Every file a component is made of: its metadata file, its content, and its children's (decomposed types). */
export function componentFiles(component: SourceLike): string[] {
  const files = new Set<string>();
  const add = (c: SourceLike): void => {
    if (c.xml) files.add(resolve(c.xml));
    for (const f of c.walkContent()) files.add(resolve(f));
    for (const child of c.getChildren()) add(child);
  };
  add(component);
  return [...files];
}

/** Top-level local components (children come with their parent), as LocalComponents. */
export function localComponents(components: SourceLike[], isListable: (type: string) => boolean): LocalComponent[] {
  const seen = new Set<string>();
  const out: LocalComponent[] = [];
  for (const c of components) {
    if (c.parent || !isListable(c.type.name)) continue;
    const key = `${c.type.name}:${c.fullName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: c.type.name, fullName: c.fullName, files: componentFiles(c) });
  }
  return out;
}

/**
 * Local components the org's list doesn't have. Names are compared case-insensitively, so a difference in case
 * never deletes anything. A type the org listed nothing for (or that couldn't be listed) is never touched: some
 * types can't be listed at all, and an empty list is more likely that than every component being gone.
 */
export function missingFromOrg(
  local: LocalComponent[],
  orgNames: Map<string, Set<string> | undefined>,
): { missing: LocalComponent[]; unchecked: string[] } {
  const missing: LocalComponent[] = [];
  const unchecked = new Set<string>();
  for (const c of local) {
    const names = orgNames.get(c.type);
    if (!names?.size) {
      unchecked.add(c.type);
      continue;
    }
    if (!names.has(c.fullName.toLowerCase())) missing.push(c);
  }
  return { missing, unchecked: [...unchecked].sort() };
}

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
}

function inBatches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * A path's real location: symlinks resolved (macOS temp folders are under /var -> /private/var) and Windows 8.3
 * short names expanded, as git reports them. A path that doesn't exist keeps its name under its parent's real path.
 */
export function realPath(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync.native(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(realPath(parent), basename(full));
  }
}

/**
 * Splits components into those safe to delete (every file tracked by git and unchanged) and those kept: a
 * component with an untracked or changed file may be new or in-progress work, not something the org removed.
 * Throws if `cwd` isn't in a git repository.
 */
export function gitSafe(components: LocalComponent[], cwd: string): { safe: LocalComponent[]; kept: KeptComponent[] } {
  // git reports paths under the repository's real location, so compare every path by its real location.
  const root = realPath(git(['rev-parse', '--show-toplevel'], cwd).trim());
  const files = [...new Set(components.flatMap((c) => c.files).map(realPath))];
  const tracked = new Set<string>();
  const changed = new Set<string>();
  for (const batch of inBatches(files, 200)) {
    for (const p of git(['ls-files', '-z', '--', ...batch], root).split('\0')) {
      if (p) tracked.add(pathKey(resolve(root, p)));
    }
    const status = git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...batch], root).split('\0');
    for (let i = 0; i < status.length; i++) {
      const entry = status[i];
      if (!entry) continue;
      changed.add(pathKey(resolve(root, entry.slice(3))));
      // A rename or copy is followed by its original path.
      if (entry[0] === 'R' || entry[0] === 'C') i++;
    }
  }
  const safe: LocalComponent[] = [];
  const kept: KeptComponent[] = [];
  for (const c of components) {
    const keys = c.files.map((f) => pathKey(realPath(f)));
    if (!keys.length) kept.push({ ...c, reason: 'no files found' });
    else if (keys.some((k) => !tracked.has(k))) kept.push({ ...c, reason: 'not committed to git (new local work?)' });
    else if (keys.some((k) => changed.has(k))) kept.push({ ...c, reason: 'has uncommitted changes' });
    else safe.push(c);
  }
  return { safe, kept };
}

/** The package directory a file is in, or undefined. */
export function packageDirOf(file: string, packageDirs: string[]): string | undefined {
  const key = pathKey(file);
  return packageDirs
    .map((d) => resolve(d))
    .sort((a, b) => b.length - a.length)
    .find((d) => key.startsWith(pathKey(d) + sep));
}
