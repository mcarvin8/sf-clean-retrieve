import { resolve } from 'node:path';
import { Flags, SfCommand } from '@salesforce/sf-plugins-core';
import { type CleanRetrieveResult, cleanRetrieve } from '../../core/retrieve.js';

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
    return cleanRetrieve({
      connection: flags['target-org'].getConnection(flags['api-version']),
      apiVersion: flags['api-version'],
      manifest: flags.manifest ? resolve(flags.manifest) : undefined,
      metadata: flags.metadata,
      sourceDirs: flags['source-dir']?.map((d) => resolve(d)),
      wait: flags.wait,
      deleteMissing: flags['delete-missing'],
      dryRun: flags['dry-run'],
      onEvent: (e) => {
        if (e.type === 'retrieveStart') this.spinner.start(e.message);
        else if (e.type === 'retrieveEnd') this.spinner.stop(e.status);
        else if (e.type === 'warning') this.warn(e.message);
        else this.log(e.message);
      },
    });
  }
}
