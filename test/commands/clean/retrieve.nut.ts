import { execCmd, TestSession } from '@salesforce/cli-plugins-testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** Checks that need no org: the command loads from the built plugin, and fails cleanly without an org. */
describe('clean retrieve NUTs', () => {
  let session: TestSession;

  beforeAll(async () => {
    session = await TestSession.create({ devhubAuthStrategy: 'NONE' });
  });

  afterAll(async () => {
    await session?.clean();
  });

  it('shows its help, including --delete-missing and --dry-run', () => {
    const output = execCmd('clean retrieve --help', { ensureExitCode: 0 }).shellOutput.stdout;
    expect(output).toContain('Retrieve metadata and remove stale files from folder-based components.');
    expect(output).toContain('--delete-missing');
    expect(output).toContain('--dry-run');
  });

  it('fails without an authorized org, before retrieving anything', () => {
    // The exit code depends on where the error is raised (flag parsing exits 2 through the installed CLI), so
    // check for a failure and the error itself rather than one exit code.
    const result = execCmd('clean retrieve --target-org nobody@example.invalid --metadata ApexClass --json');
    expect(result.shellOutput.code).not.toBe(0);
    expect((result.jsonOutput as { name?: string } | undefined)?.name).toBe('NamedOrgNotFoundError');
  });
});
