import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Connection, SfError, SfProject } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import {
  ComponentSet,
  ComponentSetBuilder,
  ComponentStatus,
  ForceIgnore,
  RegistryAccess,
  RequestStatus,
  type RetrieveResult,
} from '@salesforce/source-deploy-retrieve';
import { type Bundle, bundlesOf, displayPath, isFolderType, removeFiles, staleAgainstCopy } from './clean.js';
import {
  gitSafe,
  type KeptComponent,
  type LocalComponent,
  listable,
  localComponents,
  missingFromOrg,
  packageDirOf,
} from './missing.js';

export type CleanRetrieveResult = {
  status: string;
  dryRun: boolean;
  /** Components the retrieve wrote into the project (none on a dry run). */
  retrieved: number;
  /** Stale bundle files removed, or that would be removed on a dry run (project-relative). */
  removed: string[];
  /** With deleteMissing: whole components deleted (or that would be on a dry run) because the org doesn't have them. */
  deletedComponents: Array<{ type: string; fullName: string; files: string[] }>;
  /** With deleteMissing: components the org doesn't have that were kept, and why. */
  keptComponents: Array<{ type: string; fullName: string; reason: string }>;
  /** With deleteMissing: requested types the org listed nothing for, so their components weren't checked. */
  uncheckedTypes: string[];
  warnings: string[];
};

/**
 * What a clean retrieve reports while it runs. The CLI command prints these; an editor extension can show them
 * as progress and output lines.
 */
export type CleanRetrieveEvent =
  /** A retrieve started, e.g. "Retrieving 3 component(s)". */
  | { type: 'retrieveStart'; message: string }
  /** That retrieve finished with this request status. */
  | { type: 'retrieveEnd'; status: string }
  /** Something was skipped or failed without stopping the run; also collected in the result's warnings. */
  | { type: 'warning'; message: string }
  /** A line of the report: what was (or would be) removed, deleted or kept. */
  | { type: 'info'; message: string };

export type CleanRetrieveOptions = {
  /** Connection to the org to retrieve from. */
  connection: Connection;
  /** The Salesforce DX project (or a folder inside it). Defaults to the current directory. */
  projectDir?: string;
  /** Manifest (package.xml) path, relative to projectDir or absolute. */
  manifest?: string;
  /** Metadata entries, e.g. ExperienceBundle:Customer_Portal1 or LightningComponentBundle. */
  metadata?: string[];
  /** Local source folders or files, relative to projectDir or absolute. */
  sourceDirs?: string[];
  /** API version for the component set; the connection carries its own. */
  apiVersion?: string;
  /** Minutes to wait for each retrieve. Default 33. */
  wait?: number;
  /** Also delete whole local components of the requested types that the org no longer has (git-tracked, unchanged). */
  deleteMissing?: boolean;
  /** Report what would be removed without changing the project (retrieves into a temporary folder only). */
  dryRun?: boolean;
  onEvent?: (event: CleanRetrieveEvent) => void;
};

type MissingPlan = { remove: LocalComponent[]; kept: KeptComponent[]; unchecked: string[] };

type Plan = Array<{ bundle: Bundle; stale: string[] }>;

/**
 * Retrieves the requested components and removes stale files from folder-based components (and, with
 * deleteMissing, whole components the org no longer has). This is `sf clean retrieve` without the CLI: the command
 * is a wrapper around it. Throws, having removed nothing, if a retrieve fails.
 */
export async function cleanRetrieve(options: CleanRetrieveOptions): Promise<CleanRetrieveResult> {
  if (!options.manifest && !options.metadata?.length && !options.sourceDirs?.length) {
    throw new SfError(
      'Choose what to retrieve with a manifest, metadata or source directories.',
      'NothingRequestedError',
    );
  }
  const emit = (event: CleanRetrieveEvent): void => options.onEvent?.(event);
  const conn = options.connection;
  const wait = options.wait ?? 33;
  const project = await SfProject.resolve(options.projectDir);
  const projectDir = project.getPath();
  const base = options.projectDir ? resolve(options.projectDir) : process.cwd();
  const packageDirs = project.getPackageDirectories().map((d) => d.fullPath);
  const defaultDir = project.getDefaultPackage().fullPath;
  const ignore = ForceIgnore.findAndCreate(projectDir);
  const isIgnored = (path: string): boolean => ignore.denies(path);
  const registry = new RegistryAccess(undefined, projectDir);
  const warnings: string[] = [];
  const warn = (message: string): void => {
    if (warnings.includes(message)) return;
    warnings.push(message);
    emit({ type: 'warning', message });
  };
  const info = (message: string): void => emit({ type: 'info', message });

  const cs = await ComponentSetBuilder.build({
    projectDir,
    apiversion: options.apiVersion,
    manifest: options.manifest
      ? { manifestPath: resolve(base, options.manifest), directoryPaths: packageDirs }
      : undefined,
    metadata: options.metadata?.length ? { metadataEntries: options.metadata, directoryPaths: packageDirs } : undefined,
    sourcepath: options.sourceDirs?.map((d) => resolve(base, d)),
  });
  if (cs.size === 0) throw new SfError('Nothing to retrieve: no components matched.', 'NothingToRetrieveError');

  const retrieve = async (set: ComponentSet, output: string, merge: boolean, what: string): Promise<RetrieveResult> => {
    emit({ type: 'retrieveStart', message: `Retrieving ${set.size} ${what}` });
    const op = await set.retrieve({ usernameOrConnection: conn, output, merge });
    const result = await op.pollStatus({ timeout: Duration.minutes(wait) });
    const status = String(result.response.status);
    emit({ type: 'retrieveEnd', status });
    for (const r of result.getFileResponses()) {
      if (r.state === ComponentStatus.Failed) warn(`${r.type} ${r.fullName}: ${r.error}`);
    }
    if (status !== String(RequestStatus.Succeeded) && status !== String(RequestStatus.SucceededPartial)) {
      throw new SfError(`Retrieve ${status}; nothing was removed.`, 'RetrieveFailedError');
    }
    return result;
  };

  // 1. The org's exact file list for folder-based components, from a retrieve into a temporary folder.
  const folderMembers = cs.toArray().filter((m) => isFolderType(registry.getTypeByName(m.type.name)));
  const local = bundlesOf(cs.getSourceComponents().toArray());
  let plan: Plan = [];
  if (folderMembers.length) {
    const temp = mkdtempSync(join(tmpdir(), 'sf-clean-retrieve-'));
    try {
      const copy = await retrieve(
        new ComponentSet(folderMembers, registry),
        temp,
        false,
        'folder-based component(s) into a temporary folder',
      );
      plan = staleAgainstCopy(local, bundlesOf(copy.components.getSourceComponents().toArray()), isIgnored);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }

  const missing = options.deleteMissing
    ? await planMissing(cs.getSourceComponents().toArray(), registry, conn, projectDir, warn)
    : undefined;

  if (options.dryRun) {
    report(plan, projectDir, true, info);
    if (missing) reportMissing(missing, missing.remove, projectDir, true, info);
    return {
      status: 'DryRun',
      dryRun: true,
      retrieved: 0,
      removed: plan.flatMap((p) => p.stale).map((f) => displayPath(f, projectDir)),
      ...missingResult(missing, missing?.remove ?? [], projectDir),
      warnings,
    };
  }

  // 2. The normal retrieve into the project.
  const result = await retrieve(cs, defaultDir, true, 'component(s)');
  // File responses can list stale files too (they are read back from the folder), so count components.
  const retrieved = result.components.getSourceComponents().toArray().length;
  info(`Retrieved ${retrieved} component(s).`);

  // 3. Delete what the org no longer has (the retrieve may already have deleted some of it).
  const removed: Plan = [];
  for (const { bundle, stale } of plan) {
    const remaining = stale.filter((f) => existsSync(f));
    const gone = stale.filter((f) => !existsSync(f));
    const deleted = [...gone, ...removeFiles(bundle.dir, remaining)];
    if (deleted.length) removed.push({ bundle, stale: deleted });
  }
  report(removed, projectDir, false, info);

  // 4. Delete whole components the org doesn't have, unless the retrieve just returned them after all.
  const deleted: LocalComponent[] = [];
  if (missing) {
    const returned = new Set(result.components.toArray().map((c) => `${c.type.name}:${c.fullName}`.toLowerCase()));
    for (const c of missing.remove) {
      if (returned.has(`${c.type}:${c.fullName}`.toLowerCase())) {
        missing.kept.push({ ...c, reason: 'the retrieve returned it' });
        continue;
      }
      const root = packageDirOf(c.files[0], packageDirs);
      if (!root) {
        missing.kept.push({ ...c, reason: 'not in a package directory' });
        continue;
      }
      removeFiles(
        root,
        c.files.filter((f) => existsSync(f)),
      );
      deleted.push(c);
    }
    reportMissing(missing, deleted, projectDir, false, info);
  }
  return {
    status: String(result.response.status),
    dryRun: false,
    retrieved,
    removed: removed.flatMap((p) => p.stale).map((f) => displayPath(f, projectDir)),
    ...missingResult(missing, deleted, projectDir),
    warnings,
  };
}

/** Local components of the requested types that the org's list doesn't have, and which of them are safe to delete. */
async function planMissing(
  components: Parameters<typeof localComponents>[0],
  registry: RegistryAccess,
  conn: Connection,
  projectDir: string,
  warn: (message: string) => void,
): Promise<MissingPlan> {
  const isListable = (name: string): boolean => {
    try {
      return listable(registry.getTypeByName(name));
    } catch {
      return false;
    }
  };
  const local = localComponents(components, isListable);
  const types = [...new Set(local.map((c) => c.type))].sort();
  const orgNames = new Map<string, Set<string> | undefined>();
  // listMetadata takes up to 3 types per call.
  for (let i = 0; i < types.length; i += 3) {
    const batch = types.slice(i, i + 3);
    try {
      const listed = await conn.metadata.list(
        batch.map((type) => ({ type })),
        conn.getApiVersion(),
      );
      for (const type of batch) orgNames.set(type, new Set());
      for (const p of Array.isArray(listed) ? listed : listed ? [listed] : []) {
        orgNames.get(p.type)?.add(p.fullName.toLowerCase());
      }
    } catch (e) {
      warn(
        `Couldn't list ${batch.join(', ')} in the org (${e instanceof Error ? e.message : String(e)}); not checking them.`,
      );
    }
  }
  const { missing, unchecked } = missingFromOrg(local, orgNames);
  if (!missing.length) return { remove: [], kept: [], unchecked };
  try {
    const { safe, kept } = gitSafe(missing, projectDir);
    return { remove: safe, kept, unchecked };
  } catch {
    warn('The project is not in a git repository, so no whole components are deleted.');
    return { remove: [], kept: missing.map((c) => ({ ...c, reason: 'not in a git repository' })), unchecked };
  }
}

function missingResult(
  missing: MissingPlan | undefined,
  deleted: LocalComponent[],
  projectDir: string,
): Pick<CleanRetrieveResult, 'deletedComponents' | 'keptComponents' | 'uncheckedTypes'> {
  return {
    deletedComponents: deleted.map((c) => ({
      type: c.type,
      fullName: c.fullName,
      files: c.files.map((f) => displayPath(f, projectDir)),
    })),
    keptComponents: (missing?.kept ?? []).map(({ type, fullName, reason }) => ({ type, fullName, reason })),
    uncheckedTypes: missing?.unchecked ?? [],
  };
}

function reportMissing(
  missing: MissingPlan,
  deleted: LocalComponent[],
  projectDir: string,
  dryRun: boolean,
  info: (message: string) => void,
): void {
  if (missing.unchecked.length) {
    info(`Not checked for components missing from the org (the org listed none): ${missing.unchecked.join(', ')}`);
  }
  if (!deleted.length && !missing.kept.length) {
    info('No components missing from the org.');
    return;
  }
  for (const c of deleted) {
    info(`${dryRun ? 'Would delete' : 'Deleted'} ${c.type} ${c.fullName} (not in the org), ${c.files.length} file(s):`);
    for (const f of c.files) info(`  ${displayPath(f, projectDir)}`);
  }
  for (const c of missing.kept) info(`Kept ${c.type} ${c.fullName} (not in the org): ${c.reason}.`);
}

function report(plan: Plan, projectDir: string, dryRun: boolean, info: (message: string) => void): void {
  if (!plan.length) {
    info('No stale files.');
    return;
  }
  const verb = dryRun ? 'Would remove' : 'Removed';
  for (const { bundle, stale } of plan) {
    info(`${verb} ${stale.length} stale file(s) from ${bundle.type} ${bundle.fullName}:`);
    for (const f of stale) info(`  ${displayPath(f, projectDir)}`);
  }
  if (dryRun) info('Dry run: nothing was changed. Run again without --dry-run to retrieve and remove them.');
}
