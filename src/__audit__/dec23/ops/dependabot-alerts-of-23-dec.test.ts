/**
 * @jest-environment node
 */
// The five packages Dependabot opened pull requests for on 23 Dec 2026 (#61,
// #62, #63, #65 and #67), moved here in one change made with the repository's
// own pnpm instead (their lockfiles also re-recorded about 300 unrelated peer
// links each):
// - protobufjs, GHSA-85hq-9rm8-3w8q and GHSA-vr58-973w-rrxh, fixed in 7.6.6. It
//   ships: sdk-core encodes each transaction with it for the hash;
// - cross-spawn, GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh and
//   GHSA-w3gc-668g-rf8f (Windows only), fixed in 7.1.1;
// - brace-expansion 1.x, GHSA-q2hr-2g5m-vwhr, fixed in 1.1.21;
// - browserslist, GHSA-73wf-gq98-2v4g, fixed in 4.28.7;
// - baseline-browser-mapping, GHSA-w5vr-8v7q-w6rv, fixed in 2.11.0.
// The last four are build tools: none of their code is in the bundle.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const lockfile = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// Every version of the package the lockfile resolves.
const resolved = (name: string): string[] => {
  const found = new Set<string>();
  const key = new RegExp(`^ {2}${name}@(\\d+\\.\\d+\\.\\d+)[:(]`, 'gm');
  for (const match of lockfile.matchAll(key)) {
    found.add(match[1]);
  }
  return [...found];
};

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

describe('the Dependabot alerts of 23 Dec 2026', () => {
  it.each([
    ['protobufjs', '7.6.6'],
    ['cross-spawn', '7.1.1'],
    ['brace-expansion', '1.1.21'],
    ['browserslist', '4.28.7'],
    ['baseline-browser-mapping', '2.11.0']
  ])('every %s the lockfile holds is %s or later', (name, floor) => {
    const versions = resolved(name);
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.filter((version) => !atLeast(version, floor))).toEqual([]);
  });

  it('package.json asks for a fixed protobufjs, so a fresh install cannot take 7.6.5', () => {
    const range = manifest.dependencies.protobufjs as string;
    const floor = range.match(/^\^(\d+\.\d+\.\d+)$/)?.[1];
    expect(floor).toBeDefined();
    expect(atLeast(floor as string, '7.6.6')).toBe(true);
  });
});
