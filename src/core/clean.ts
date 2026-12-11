import { existsSync, readdirSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/**
 * A folder-based component (Experience Bundle, LWC, Aura, folder static resource, Digital Experience content...):
 * its files live in one directory that a retrieve returns in full.
 */
export type Bundle = { type: string; fullName: string; dir: string };

/** Anything shaped like an SDR SourceComponent. */
export type ComponentLike = { type: { name: string }; fullName: string; content?: string };

/** Folder-based metadata types: their content is a directory of files (bundle, mixed content, digital experience). */
export function isFolderType(type: { strategies?: { adapter?: string } } | undefined): boolean {
  return ['bundle', 'mixedContent', 'digitalExperience'].includes(type?.strategies?.adapter ?? '');
}

/** Paths compared case-insensitively on Windows, where the file system is. */
export function pathKey(path: string): string {
  const full = resolve(path);
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

/** Files under a directory, recursively (absolute paths). */
export function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(full);
    }
  };
  if (existsSync(dir) && statSync(dir).isDirectory()) walk(dir);
  return out;
}

/** The components whose content is a directory. */
export function bundlesOf(components: ComponentLike[]): Bundle[] {
  const seen = new Set<string>();
  const out: Bundle[] = [];
  for (const c of components) {
    if (!c.content || !existsSync(c.content) || !statSync(c.content).isDirectory()) continue;
    const key = pathKey(c.content);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: c.type.name, fullName: c.fullName, dir: resolve(c.content) });
  }
  return out;
}

/**
 * Files in a bundle's local directory that the retrieve didn't return, i.e. no longer in the org's version of it.
 * Files the project's .forceignore matches are kept (a retrieve never writes them). Returns [] when the retrieve
 * returned nothing inside the directory, so a bundle is never emptied by mistake.
 */
export function staleFiles(bundleDir: string, returned: Set<string>, isIgnored: (path: string) => boolean): string[] {
  const dirKey = pathKey(bundleDir) + sep;
  const returnedHere = [...returned].some((k) => k.startsWith(dirKey));
  if (!returnedHere) return [];
  return filesUnder(bundleDir).filter((f) => !returned.has(pathKey(f)) && !isIgnored(f));
}

/** Delete files, then any directories inside the bundle they leave empty. Returns the deleted files. */
export function removeFiles(bundleDir: string, files: string[]): string[] {
  const root = resolve(bundleDir);
  for (const f of files) unlinkSync(f);
  // Remove emptied directories bottom-up, never the bundle directory itself.
  const dirs = [...new Set(files.map((f) => dirname(resolve(f))))].sort((a, b) => b.length - a.length);
  for (let d of dirs) {
    while (d !== root && d.startsWith(root + sep) && existsSync(d) && readdirSync(d).length === 0) {
      rmdirSync(d);
      d = dirname(d);
    }
  }
  return files;
}

/** Path relative to the project, with forward slashes, for output. */
export function displayPath(path: string, projectDir: string): string {
  return relative(projectDir, path).split(sep).join('/');
}

/**
 * For a dry run: files of each local bundle that are missing from the copy retrieved elsewhere (a temp folder).
 * Matches local and retrieved bundles by type and name, and files by their path inside the bundle.
 */
export function staleAgainstCopy(
  local: Bundle[],
  retrieved: Bundle[],
  isIgnored: (path: string) => boolean,
): Array<{ bundle: Bundle; stale: string[] }> {
  const out: Array<{ bundle: Bundle; stale: string[] }> = [];
  for (const r of retrieved) {
    const l = local.find((b) => b.type === r.type && b.fullName === r.fullName);
    if (!l) continue;
    const inCopy = new Set(filesUnder(r.dir).map((f) => relativeKey(r.dir, f)));
    if (inCopy.size === 0) continue;
    const stale = filesUnder(l.dir).filter((f) => !inCopy.has(relativeKey(l.dir, f)) && !isIgnored(f));
    if (stale.length) out.push({ bundle: l, stale });
  }
  return out;
}

function relativeKey(dir: string, file: string): string {
  const rel = relative(dir, file).split(sep).join('/');
  return process.platform === 'win32' ? rel.toLowerCase() : rel;
}
