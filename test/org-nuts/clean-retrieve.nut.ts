import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execCmd, TestSession } from '@salesforce/cli-plugins-testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CleanRetrieveResult } from '../../src/index.js';

/**
 * Runs clean retrieve against a scratch org. Needs a Dev Hub's auth URL in TESTKIT_AUTH_URL. Locally, set it from
 * `sf org auth show-sfdx-auth-url --target-org <dev hub> --json` (`result.sfdxAuthUrl`).
 * Run with `npm run test:nuts:org`; `npm run test:nuts` leaves these out.
 *
 * The fixture deploys an LWC with a nested module (card/utils/helper.js) and a folder static resource with a
 * subfolder (assets/css/site.css). The test then adds, locally only:
 * - stale files inside folders the org also has, which a plain retrieve keeps (card/utils/old.js, assets/css/old.css);
 * - a component committed to git but not in the org (lwc/ghost), which --delete-missing deletes;
 * - a component not committed to git (lwc/draft), which --delete-missing keeps as new work.
 */
const LWC = join('force-app', 'main', 'default', 'lwc');
const RESOURCES = join('force-app', 'main', 'default', 'staticresources');
const STALE = [join(LWC, 'card', 'utils', 'old.js'), join(RESOURCES, 'assets', 'css', 'old.css')];
const KEPT = [
  join(LWC, 'card', 'card.js'),
  join(LWC, 'card', 'utils', 'helper.js'),
  join(RESOURCES, 'assets', 'css', 'site.css'),
  join(RESOURCES, 'assets', 'readme.txt'),
];
const META = `<?xml version="1.0" encoding="UTF-8"?>
<LightningComponentBundle xmlns="http://soap.sforce.com/2006/04/metadata">
    <apiVersion>62.0</apiVersion>
    <isExposed>false</isExposed>
</LightningComponentBundle>
`;

function lwc(dir: string, name: string): void {
  mkdirSync(join(dir, LWC, name), { recursive: true });
  writeFileSync(
    join(dir, LWC, name, `${name}.js`),
    "import { LightningElement } from 'lwc';\nexport default class X extends LightningElement {}\n",
  );
  writeFileSync(join(dir, LWC, name, `${name}.js-meta.xml`), META);
}

function git(dir: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
}

describe('clean retrieve against a scratch org', () => {
  let session: TestSession;
  let username: string;
  let dir: string;
  const command = (flags: string): CleanRetrieveResult | undefined =>
    execCmd<CleanRetrieveResult>(
      `clean retrieve --target-org ${username} --metadata LightningComponentBundle --metadata StaticResource ${flags} --json`,
      { ensureExitCode: 0 },
    ).jsonOutput?.result;

  beforeAll(async () => {
    session = await TestSession.create({
      project: { sourceDir: join('test', 'fixtures', 'org-project') },
      devhubAuthStrategy: 'AUTO',
      // One day, so an org a cancelled run leaves behind expires instead of holding a scratch org slot.
      scratchOrgs: [{ config: 'config/project-scratch-def.json', setDefault: true, duration: 1 }],
    });
    username = [...session.orgs.values()][0]?.username as string;
    dir = session.project.dir;
    execCmd('project deploy start --source-dir force-app --wait 30 --json', { ensureExitCode: 0, cli: 'sf' });

    for (const f of STALE) writeFileSync(join(dir, f), '// stale\n');
    lwc(dir, 'ghost');
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.email', 'nuts@example.com');
    git(dir, 'config', 'user.name', 'NUTs');
    git(dir, 'config', 'commit.gpgsign', 'false');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'fixture');
    lwc(dir, 'draft');
  });

  afterAll(async () => {
    await session?.clean();
  });

  it('dry run lists stale files and the component missing from the org, changing nothing', () => {
    const result = command('--delete-missing --dry-run');

    expect(result?.dryRun).toBe(true);
    expect(result?.removed.sort()).toEqual(STALE.map((f) => f.split('\\').join('/')).sort());
    expect(result?.deletedComponents.map((c) => c.fullName)).toEqual(['ghost']);
    expect(result?.keptComponents).toEqual([
      { type: 'LightningComponentBundle', fullName: 'draft', reason: 'not committed to git (new local work?)' },
    ]);
    for (const f of [...STALE, join(LWC, 'ghost', 'ghost.js'), join(LWC, 'draft', 'draft.js')]) {
      expect(existsSync(join(dir, f))).toBe(true);
    }
  });

  it('retrieves, removes the stale files and the missing component, and keeps everything else', () => {
    const result = command('--delete-missing');

    expect(result?.dryRun).toBe(false);
    expect(result?.retrieved).toBeGreaterThan(0);
    expect(result?.removed.sort()).toEqual(STALE.map((f) => f.split('\\').join('/')).sort());
    expect(result?.deletedComponents.map((c) => c.fullName)).toEqual(['ghost']);
    for (const f of STALE) expect(existsSync(join(dir, f))).toBe(false);
    expect(existsSync(join(dir, LWC, 'ghost'))).toBe(false);
    expect(existsSync(join(dir, LWC, 'draft', 'draft.js'))).toBe(true);
    for (const f of KEPT) expect(existsSync(join(dir, f))).toBe(true);
  });

  it('without --delete-missing, leaves components missing from the org alone', () => {
    const result = command('');
    expect(result?.removed).toEqual([]);
    expect(result?.deletedComponents).toEqual([]);
    expect(existsSync(join(dir, LWC, 'draft', 'draft.js'))).toBe(true);
  });
});
