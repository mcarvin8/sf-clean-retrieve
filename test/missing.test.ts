import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  componentFiles,
  gitSafe,
  type LocalComponent,
  listable,
  localComponents,
  missingFromOrg,
  packageDirOf,
  realPath,
  type SourceLike,
} from '../src/core/missing.js';

function source(
  type: string,
  fullName: string,
  files: string[],
  children: SourceLike[] = [],
  parent?: unknown,
): SourceLike {
  const [xml, ...content] = files;
  return {
    type: { name: type },
    fullName,
    xml,
    parent,
    walkContent: () => content,
    getChildren: () => children,
  };
}

function component(type: string, fullName: string, files: string[] = []): LocalComponent {
  return { type, fullName, files };
}

function write(root: string, files: string[]): string[] {
  return files.map((f) => {
    const full = join(root, f);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, f);
    return full;
  });
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'scr-git-'));
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

describe('listable types', () => {
  it('leaves out in-folder types, folder types and non-addressable types', () => {
    expect(listable({})).toBe(true);
    expect(listable({ isAddressable: true })).toBe(true);
    expect(listable({ inFolder: true })).toBe(false);
    expect(listable({ folderContentType: 'report' })).toBe(false);
    expect(listable({ isAddressable: false })).toBe(false);
    expect(listable(undefined)).toBe(false);
  });
});

describe('local components', () => {
  it('collects every file of a component, including its children', () => {
    const field = source('CustomField', 'Thing__c.Size__c', ['objects/Thing__c/fields/Size__c.field-meta.xml']);
    const object = source('CustomObject', 'Thing__c', ['objects/Thing__c/Thing__c.object-meta.xml'], [field]);
    const lwc = source('LightningComponentBundle', 'card', [
      'lwc/card/card.js-meta.xml',
      'lwc/card/card.js',
      'lwc/card/card.js-meta.xml',
    ]);
    expect(componentFiles(object)).toEqual(
      ['objects/Thing__c/Thing__c.object-meta.xml', 'objects/Thing__c/fields/Size__c.field-meta.xml'].map((f) =>
        resolve(f),
      ),
    );
    expect(componentFiles(lwc)).toEqual(['lwc/card/card.js-meta.xml', 'lwc/card/card.js'].map((f) => resolve(f)));
    expect(componentFiles({ ...lwc, xml: undefined })).toEqual(
      ['lwc/card/card.js', 'lwc/card/card.js-meta.xml'].map((f) => resolve(f)),
    );
  });

  it('keeps top-level components of listable types, once each', () => {
    const field = source('CustomField', 'Thing__c.Size__c', ['f.xml'], [], {});
    const object = source('CustomObject', 'Thing__c', ['o.xml']);
    const report = source('Report', 'Folder/Report', ['r.xml']);
    const out = localComponents([object, object, field, report], (t) => t !== 'Report');
    expect(out.map((c) => `${c.type}:${c.fullName}`)).toEqual(['CustomObject:Thing__c']);
  });
});

describe('components missing from the org', () => {
  it('finds local components the org list lacks, ignoring case', () => {
    const local = [
      component('LightningComponentBundle', 'card'),
      component('LightningComponentBundle', 'oldCard'),
      component('ApexClass', 'Helper'),
      component('StandardValueSet', 'Industry'),
      component('Flow', 'Gone'),
    ];
    const org = new Map<string, Set<string> | undefined>([
      ['LightningComponentBundle', new Set(['card'])],
      ['ApexClass', new Set(['helper'])],
      ['StandardValueSet', new Set()],
      ['Flow', undefined],
    ]);
    const { missing, unchecked } = missingFromOrg(local, org);
    expect(missing.map((c) => c.fullName)).toEqual(['oldCard']);
    expect(unchecked).toEqual(['Flow', 'StandardValueSet']);
  });
});

describe('git safety', () => {
  it('only allows components whose files are all committed and unchanged', () => {
    const dir = repo();
    const committed = write(dir, ['lwc/old/old.js', 'lwc/old/old.js-meta.xml']);
    const edited = write(dir, ['lwc/edited/edited.js']);
    const partly = write(dir, ['lwc/partly/partly.js']);
    const renamedFrom = write(dir, ['lwc/moved/before.js']);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'init');
    writeFileSync(edited[0], 'changed');
    const added = write(dir, ['lwc/partly/extra.js', 'lwc/brandNew/brandNew.js']);
    git(dir, 'mv', 'lwc/moved/before.js', 'lwc/moved/after.js');

    const { safe, kept } = gitSafe(
      [
        component('LightningComponentBundle', 'old', committed),
        component('LightningComponentBundle', 'edited', edited),
        component('LightningComponentBundle', 'partly', [...partly, added[0]]),
        component('LightningComponentBundle', 'brandNew', [added[1]]),
        component('LightningComponentBundle', 'moved', [join(dir, 'lwc/moved/after.js')]),
        component('LightningComponentBundle', 'empty', []),
      ],
      join(dir, 'lwc'),
    );
    expect(safe.map((c) => c.fullName)).toEqual(['old']);
    expect(Object.fromEntries(kept.map((c) => [c.fullName, c.reason]))).toEqual({
      edited: 'has uncommitted changes',
      partly: 'not committed to git (new local work?)',
      brandNew: 'not committed to git (new local work?)',
      moved: 'has uncommitted changes',
      empty: 'no files found',
    });
    expect(renamedFrom).toHaveLength(1);
  });

  it('matches files reached through a symlink or another path to the repository', () => {
    // macOS temp folders are symlinks (/var -> /private/var) and Windows ones can be 8.3 short names; git
    // reports the real path, so the component's paths must be compared by their real location.
    const dir = repo();
    write(dir, ['lwc/old/old.js']);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'init');
    const link = join(mkdtempSync(join(tmpdir(), 'scr-link-')), 'project');
    symlinkSync(dir, link, 'junction');

    const { safe, kept } = gitSafe(
      [component('LightningComponentBundle', 'old', [join(link, 'lwc', 'old', 'old.js')])],
      link,
    );
    expect(kept).toEqual([]);
    expect(safe.map((c) => c.fullName)).toEqual(['old']);
  });

  it('resolves the real path of a file that does not exist yet through its parent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scr-real-'));
    const link = join(mkdtempSync(join(tmpdir(), 'scr-link-')), 'project');
    symlinkSync(dir, link, 'junction');
    expect(realPath(join(link, 'missing', 'file.txt'))).toBe(join(realPath(dir), 'missing', 'file.txt'));
  });

  it('keeps a path as given when no part of it can be resolved', () => {
    const spy = vi.spyOn(realpathSync, 'native').mockImplementation(() => {
      throw new Error('ENOENT');
    });
    try {
      expect(realPath(join('nowhere', 'file.txt'))).toBe(resolve('nowhere', 'file.txt'));
    } finally {
      spy.mockRestore();
    }
  });

  it('throws outside a git repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scr-nogit-'));
    expect(() => gitSafe([component('ApexClass', 'A', [join(dir, 'A.cls')])], dir)).toThrow();
  });
});

describe('package directories', () => {
  it('finds the innermost package directory of a file', () => {
    const root = resolve('project');
    const dirs = [join(root, 'force-app'), join(root, 'force-app', 'nested'), join(root, 'other')];
    expect(packageDirOf(join(root, 'force-app', 'nested', 'lwc', 'a.js'), dirs)).toBe(
      join(root, 'force-app', 'nested'),
    );
    expect(packageDirOf(join(root, 'force-app', 'lwc', 'a.js'), dirs)).toBe(join(root, 'force-app'));
    expect(packageDirOf(join(root, 'elsewhere', 'a.js'), dirs)).toBeUndefined();
  });
});
