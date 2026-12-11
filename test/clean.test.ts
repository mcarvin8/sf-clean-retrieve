import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bundlesOf,
  displayPath,
  filesUnder,
  isFolderType,
  pathKey,
  removeFiles,
  staleAgainstCopy,
  staleFiles,
} from '../src/core/clean.js';

function makeBundle(root: string, files: string[]): string {
  for (const f of files) {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), f);
  }
  return root;
}

describe('stale files in a bundle', () => {
  it('finds local files the retrieve did not return, keeping ignored files', () => {
    const project = mkdtempSync(join(tmpdir(), 'scr-'));
    const dir = makeBundle(join(project, 'experiences', 'Portal1'), [
      'config/portal.json',
      'views/home.json',
      'views/oldPage.json', // renamed in the org
      'routes/oldPage.json', // removed in the org
      'views/actionPlan.json', // ignored locally
    ]);
    const returned = new Set(['config/portal.json', 'views/home.json'].map((f) => pathKey(join(dir, f))));
    const ignored = (p: string): boolean => p.endsWith('actionPlan.json');
    const stale = staleFiles(dir, returned, ignored)
      .map((f) => displayPath(f, project))
      .sort();
    expect(stale).toEqual(['experiences/Portal1/routes/oldPage.json', 'experiences/Portal1/views/oldPage.json']);

    // Never empties a bundle the retrieve returned nothing for.
    expect(staleFiles(dir, new Set(), () => false)).toEqual([]);
  });

  it('removes stale files and the folders they leave empty, never the bundle folder', () => {
    const project = mkdtempSync(join(tmpdir(), 'scr-'));
    const dir = makeBundle(join(project, 'lwc', 'card'), ['card.js', 'old/helper.js', 'old/deeper/util.js']);
    removeFiles(dir, [join(dir, 'old', 'helper.js'), join(dir, 'old', 'deeper', 'util.js')]);
    expect(existsSync(join(dir, 'old'))).toBe(false);
    expect(existsSync(join(dir, 'card.js'))).toBe(true);
    removeFiles(dir, [join(dir, 'card.js')]);
    expect(existsSync(dir)).toBe(true);
  });

  it('recognizes folder-based metadata types', () => {
    expect(isFolderType({ strategies: { adapter: 'mixedContent' } })).toBe(true);
    expect(isFolderType({ strategies: { adapter: 'bundle' } })).toBe(true);
    expect(isFolderType({ strategies: { adapter: 'digitalExperience' } })).toBe(true);
    expect(isFolderType({ strategies: { adapter: 'decomposed' } })).toBe(false);
    expect(isFolderType({})).toBe(false);
  });

  it('only treats components with a content folder as bundles', () => {
    const project = mkdtempSync(join(tmpdir(), 'scr-'));
    const dir = makeBundle(join(project, 'lwc', 'card'), ['card.js']);
    writeFileSync(join(project, 'Account.cls'), 'x');
    const bundles = bundlesOf([
      { type: { name: 'LightningComponentBundle' }, fullName: 'card', content: dir },
      { type: { name: 'ApexClass' }, fullName: 'Account', content: join(project, 'Account.cls') },
      { type: { name: 'CustomObject' }, fullName: 'Account__c' },
    ]);
    expect(bundles.map((b) => b.fullName)).toEqual(['card']);
  });

  it('dry run: compares a retrieved copy with the local bundle by path inside the bundle', () => {
    const project = mkdtempSync(join(tmpdir(), 'scr-'));
    const copy = mkdtempSync(join(tmpdir(), 'scr-copy-'));
    const local = makeBundle(join(project, 'experiences', 'Portal1'), ['views/home.json', 'views/old.json']);
    const retrieved = makeBundle(join(copy, 'main', 'default', 'experiences', 'Portal1'), [
      'views/home.json',
      'views/new.json',
    ]);
    const plan = staleAgainstCopy(
      [{ type: 'ExperienceBundle', fullName: 'Portal1', dir: local }],
      [{ type: 'ExperienceBundle', fullName: 'Portal1', dir: retrieved }],
      () => false,
    );
    expect(plan.map((p) => p.stale.map((f) => displayPath(f, project)))).toEqual([
      ['experiences/Portal1/views/old.json'],
    ]);
  });

  it('dry run: skips bundles with no local match, an empty copy, or nothing stale, and keeps ignored files', () => {
    const project = mkdtempSync(join(tmpdir(), 'scr-'));
    const copy = mkdtempSync(join(tmpdir(), 'scr-copy-'));
    const same = makeBundle(join(project, 'lwc', 'same'), ['same.js']);
    const ignored = makeBundle(join(project, 'lwc', 'ignored'), ['ignored.js', '__tests__/ignored.test.js']);
    const emptied = makeBundle(join(project, 'lwc', 'emptied'), ['emptied.js']);
    const emptyCopy = join(copy, 'lwc', 'emptied');
    mkdirSync(emptyCopy, { recursive: true });
    const plan = staleAgainstCopy(
      [
        { type: 'LightningComponentBundle', fullName: 'same', dir: same },
        { type: 'LightningComponentBundle', fullName: 'ignored', dir: ignored },
        { type: 'LightningComponentBundle', fullName: 'emptied', dir: emptied },
      ],
      [
        { type: 'LightningComponentBundle', fullName: 'same', dir: makeBundle(join(copy, 'lwc', 'same'), ['same.js']) },
        {
          type: 'LightningComponentBundle',
          fullName: 'ignored',
          dir: makeBundle(join(copy, 'lwc', 'ignored'), ['ignored.js']),
        },
        { type: 'LightningComponentBundle', fullName: 'emptied', dir: emptyCopy },
        {
          type: 'LightningComponentBundle',
          fullName: 'notLocal',
          dir: makeBundle(join(copy, 'lwc', 'notLocal'), ['a.js']),
        },
      ],
      (p) => p.includes('__tests__'),
    );
    expect(plan).toEqual([]);
  });

  it('lists bundles once and finds no files in a missing folder', () => {
    const project = mkdtempSync(join(tmpdir(), 'scr-'));
    const dir = makeBundle(join(project, 'lwc', 'card'), ['card.js']);
    const card = { type: { name: 'LightningComponentBundle' }, fullName: 'card', content: dir };
    expect(bundlesOf([card, card])).toHaveLength(1);
    expect(filesUnder(join(project, 'nowhere'))).toEqual([]);
    expect(filesUnder(join(dir, 'card.js'))).toEqual([]);
  });
});
