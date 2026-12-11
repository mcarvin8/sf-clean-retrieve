import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Connection, SfProject } from '@salesforce/core';
import { Duration } from '@salesforce/kit';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import {
  ComponentSet,
  ComponentSetBuilder,
  ComponentStatus,
  ForceIgnore,
  RegistryAccess,
  RequestStatus,
  type RetrieveResult,
} from '@salesforce/source-deploy-retrieve';
import { type Bundle, bundlesOf, displayPath, isFolderType, removeFiles, staleAgainstCopy } from '../../core/clean.js';
import {
  gitSafe,
  type KeptComponent,
  type LocalComponent,
  listable,
  localComponents,
  missingFromOrg,
  packageDirOf,
} from '../../core/missing.js';

export type CleanRetrieveResult = {
  status: string;
  dryRun: boolean;
  /** Components the retrieve wrote into the project (none on a dry run). */
  retrieved: number;
  /** Stale bundle files removed, or that would be removed on a dry run (project-relative). */
  removed: string[];
  /** With --delete-missing: whole components deleted (or that would be on a dry run) because the org doesn't have them. */
  deletedComponents: Array<{ type: string; fullName: string; files: string[] }>;
  /** With --delete-missing: components the org doesn't have that were kept, and why. */
  keptComponents: Array<{ type: string; fullName: string; reason: string }>;
  /** With --delete-missing: requested types the org listed nothing for, so their components weren't checked. */
  uncheckedTypes: string[];
  warnings: string[];
};

type MissingPlan = { remove: LocalComponent[]; kept: KeptComponent[]; unchecked: string[] };

type Plan = Array<{ bundle: Bundle; stale: string[] }>;

export default class CleanRetrieve extends SfCommand<CleanRetrieveResult> {
  public static override readonly summary = 'Retrieve metadata and remove stale files from folder-based components.';
  public static override readonly description =
    'A plain retrieve writes the files the org returns but leaves behind files that were renamed or removed in the ' +
    'org, for example in the views/ and routes/ folders of an Experience Bundle. This command first retrieves the ' +
    'folder-based components (ExperienceBundle, DigitalExperience, LightningComponentBundle, AuraDefinitionBundle, ' +
    "folder static resources, and others) into a temporary folder to get the org's exact file list, then runs the " +
    'normal retrieve into your project, then deletes each local bundle file the org no longer has. Nothing is ' +
    'deleted if a retrieve fails, for components the org did not return, or for files your .forceignore matches. ' +
    'Use --dry-run to list what would be removed without changing anything.\n\n' +
    'With --delete-missing, it also deletes whole local components of the requested types that the org no longer ' +
    'has (for example an LWC deleted in the org), as listed by the Metadata API. Only components whose files are all ' +
    'committed to git and unchanged are deleted, so new local work is never touched; reports, dashboards, documents, ' +
    'email templates and their folders are never checked, nor any type the org lists nothing for.';
  public static override readonly examples = [
    '<%= config.bin %> <%= command.id %> --target-org dev --metadata ExperienceBundle:Customer_Portal1',
    '<%= config.bin %> <%= command.id %> --target-org dev --manifest manifest/package.xml --dry-run',
    '<%= config.bin %> <%= command.id %> --target-org dev --source-dir force-app/main/default/lwc',
    '<%= config.bin %> <%= command.id %> --target-org dev --metadata LightningComponentBundle --delete-missing --dry-run',
  ];
  public static override readonly flags = {
    'target-org': Flags.requiredOrg(),
    'api-version': Flags.orgApiVersion(),
    manifest: Flags.file({
      char: 'x',
      summary: 'Retrieve the components in this manifest (package.xml).',
      exists: true,
    }),
    metadata: Flags.string({
      char: 'm',
      summary: 'Metadata to retrieve, e.g. ExperienceBundle:Customer_Portal1 or LightningComponentBundle.',
      multiple: true,
    }),
    'source-dir': Flags.string({
      char: 'd',
      summary: 'Retrieve the components in this local directory.',
      multiple: true,
    }),
    wait: Flags.integer({ char: 'w', summary: 'Minutes to wait for each retrieve.', default: 33, min: 1 }),
    'delete-missing': Flags.boolean({
      summary:
        'Also delete whole local components of the requested types that the org no longer has (git-tracked, unchanged ones only).',
      default: false,
    }),
    'dry-run': Flags.boolean({
      summary: 'List the stale files without changing your project (retrieves into a temporary folder only).',
      default: false,
    }),
  };

  public async run(): Promise<CleanRetrieveResult> {
    const { flags } = await this.parse(CleanRetrieve);
    if (!flags.manifest && !flags.metadata?.length && !flags['source-dir']?.length) {
      this.error('Choose what to retrieve with --manifest, --metadata or --source-dir.');
    }

    const project = await SfProject.resolve();
    const projectDir = project.getPath();
    const packageDirs = project.getPackageDirectories().map((d) => d.fullPath);
    const defaultDir = project.getDefaultPackage().fullPath;
    const ignore = ForceIgnore.findAndCreate(projectDir);
    const isIgnored = (path: string): boolean => ignore.denies(path);
    const registry = new RegistryAccess(undefined, projectDir);

    const cs = await ComponentSetBuilder.build({
      projectDir,
      apiversion: flags['api-version'],
      manifest: flags.manifest ? { manifestPath: resolve(flags.manifest), directoryPaths: packageDirs } : undefined,
      metadata: flags.metadata?.length ? { metadataEntries: flags.metadata, directoryPaths: packageDirs } : undefined,
      sourcepath: flags['source-dir']?.map((d) => resolve(d)),
    });
    if (cs.size === 0) this.error('Nothing to retrieve: no components matched.');

    const conn = flags['target-org'].getConnection(flags['api-version']);
    const warnings: string[] = [];

    // 1. The org's exact file list for folder-based components, from a retrieve into a temporary folder.
    const folderMembers = cs.toArray().filter((m) => isFolderType(registry.getTypeByName(m.type.name)));
    const local = bundlesOf(cs.getSourceComponents().toArray());
    let plan: Plan = [];
    if (folderMembers.length) {
      const temp = mkdtempSync(join(tmpdir(), 'sf-clean-retrieve-'));
      try {
        const copy = await this.retrieve(
          new ComponentSet(folderMembers, registry),
          conn,
          temp,
          false,
          flags.wait,
          warnings,
          'folder-based component(s) into a temporary folder',
        );
        plan = staleAgainstCopy(local, bundlesOf(copy.components.getSourceComponents().toArray()), isIgnored);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    }

    const missing = flags['delete-missing']
      ? await this.planMissing(cs.getSourceComponents().toArray(), registry, conn, projectDir, warnings)
      : undefined;

    if (flags['dry-run']) {
      this.report(plan, projectDir, true);
      if (missing) this.reportMissing(missing, missing.remove, projectDir, true);
      return {
        status: 'DryRun',
        dryRun: true,
        retrieved: 0,
        removed: plan.flatMap((p) => p.stale).map((f) => displayPath(f, projectDir)),
        ...this.missingResult(missing, missing?.remove ?? [], projectDir),
        warnings,
      };
    }

    // 2. The normal retrieve into the project.
    const result = await this.retrieve(cs, conn, defaultDir, true, flags.wait, warnings, 'component(s)');
    // File responses can list stale files too (they are read back from the folder), so count components.
    const retrieved = result.components.getSourceComponents().toArray().length;
    this.log(`Retrieved ${retrieved} component(s).`);

    // 3. Delete what the org no longer has (the retrieve may already have deleted some of it).
    const removed: Plan = [];
    for (const { bundle, stale } of plan) {
      const remaining = stale.filter((f) => existsSync(f));
      const gone = stale.filter((f) => !existsSync(f));
      const deleted = [...gone, ...removeFiles(bundle.dir, remaining)];
      if (deleted.length) removed.push({ bundle, stale: deleted });
    }
    this.report(removed, projectDir, false);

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
      this.reportMissing(missing, deleted, projectDir, false);
    }
    return {
      status: String(result.response.status),
      dryRun: false,
      retrieved,
      removed: removed.flatMap((p) => p.stale).map((f) => displayPath(f, projectDir)),
      ...this.missingResult(missing, deleted, projectDir),
      warnings,
    };
  }

  /** Local components of the requested types that the org's list doesn't have, and which of them are safe to delete. */
  private async planMissing(
    components: Parameters<typeof localComponents>[0],
    registry: RegistryAccess,
    conn: Connection,
    projectDir: string,
    warnings: string[],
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
        const w = `Couldn't list ${batch.join(', ')} in the org (${e instanceof Error ? e.message : String(e)}); not checking them.`;
        warnings.push(w);
        this.warn(w);
      }
    }
    const { missing, unchecked } = missingFromOrg(local, orgNames);
    if (!missing.length) return { remove: [], kept: [], unchecked };
    try {
      const { safe, kept } = gitSafe(missing, projectDir);
      return { remove: safe, kept, unchecked };
    } catch {
      const w = 'The project is not in a git repository, so no whole components are deleted.';
      warnings.push(w);
      this.warn(w);
      return { remove: [], kept: missing.map((c) => ({ ...c, reason: 'not in a git repository' })), unchecked };
    }
  }

  private missingResult(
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

  private reportMissing(missing: MissingPlan, deleted: LocalComponent[], projectDir: string, dryRun: boolean): void {
    if (missing.unchecked.length) {
      this.log(
        `Not checked for components missing from the org (the org listed none): ${missing.unchecked.join(', ')}`,
      );
    }
    if (!deleted.length && !missing.kept.length) {
      this.log('No components missing from the org.');
      return;
    }
    for (const c of deleted) {
      this.log(
        `${dryRun ? 'Would delete' : 'Deleted'} ${c.type} ${c.fullName} (not in the org), ${c.files.length} file(s):`,
      );
      for (const f of c.files) this.log(`  ${displayPath(f, projectDir)}`);
    }
    for (const c of missing.kept) this.log(`Kept ${c.type} ${c.fullName} (not in the org): ${c.reason}.`);
  }

  private async retrieve(
    cs: ComponentSet,
    conn: Connection,
    output: string,
    merge: boolean,
    wait: number,
    warnings: string[],
    what: string,
  ): Promise<RetrieveResult> {
    this.spinner.start(`Retrieving ${cs.size} ${what}`);
    const op = await cs.retrieve({ usernameOrConnection: conn, output, merge });
    const result = await op.pollStatus({ timeout: Duration.minutes(wait) });
    const status = String(result.response.status);
    this.spinner.stop(status);
    for (const r of result.getFileResponses()) {
      if (r.state === ComponentStatus.Failed) {
        const w = `${r.type} ${r.fullName}: ${r.error}`;
        if (!warnings.includes(w)) {
          warnings.push(w);
          this.warn(w);
        }
      }
    }
    if (status !== String(RequestStatus.Succeeded) && status !== String(RequestStatus.SucceededPartial)) {
      this.error(`Retrieve ${status}; nothing was removed.`);
    }
    return result;
  }

  private report(plan: Plan, projectDir: string, dryRun: boolean): void {
    if (!plan.length) {
      this.log('No stale files.');
      return;
    }
    const verb = dryRun ? 'Would remove' : 'Removed';
    for (const { bundle, stale } of plan) {
      this.log(`${verb} ${stale.length} stale file(s) from ${bundle.type} ${bundle.fullName}:`);
      for (const f of stale) this.log(`  ${displayPath(f, projectDir)}`);
    }
    if (dryRun) this.log('Dry run: nothing was changed. Run again without --dry-run to retrieve and remove them.');
  }
}
