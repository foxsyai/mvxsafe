/**
 * @jest-environment node
 */
// js-yaml, two advisories GitHub rates high: GHSA-5p4m-2wfm-xmqj (CPU use in
// !!omap, fixed in 4.3.1 and 3.15.1) and GHSA-2883-xcg3-v3hh (CPU use through
// empty merge sources, fixed in 4.3.2 and 3.15.2). Only tools use it: ESLint's
// legacy config loader, svgr's config loader (cosmiconfig) and the nyc config
// loader of Jest's coverage. None ships (checked on a build, 23 Dec 2026) and
// the repository holds no YAML file any of them reads. pnpm-workspace.yaml
// moves both lines to their latest patch, 4.3.3 and 3.15.3.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const lockfile = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');

const atLeast = (version: string, floor: string): boolean => {
  const a = version.split('.').map(Number);
  const b = floor.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) {
      return a[i] > b[i];
    }
  }
  return true;
};

// The first patch of each major line with both fixes. A line not listed here
// fails the test on purpose: check it against the advisories before adding it.
const fixed: Record<string, string> = {
  '3': '3.15.2',
  '4': '4.3.2'
};

describe('js-yaml, GHSA-5p4m-2wfm-xmqj and GHSA-2883-xcg3-v3hh', () => {
  it('every js-yaml the lockfile holds is on or past the fixed patch of its line', () => {
    const held = [
      ...new Set(
        [...lockfile.matchAll(/^ {2}js-yaml@(\d+\.\d+\.\d+)[:(]/gm)].map(
          (match) => match[1]
        )
      )
    ];
    expect(held.length).toBeGreaterThan(0);
    const unfixed = held.filter((version) => {
      const floor = fixed[version.split('.')[0]];
      return floor === undefined || !atLeast(version, floor);
    });
    expect(unfixed).toEqual([]);
  });
});
