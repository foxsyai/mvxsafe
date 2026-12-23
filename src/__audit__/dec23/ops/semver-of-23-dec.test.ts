/**
 * @jest-environment node
 */
// semver, GHSA-rfgr-cjwv-66j6 (medium, published 15 Dec 2026): CPU use when a
// long crafted version range is parsed. Fixed in 5.7.3, 6.3.2 and 7.8.6.
// One copy ships: @ledgerhq/devices pins semver 7.7.3 exactly and comes into
// the bundle through sdk-dapp's Ledger provider. It only compares the device's
// firmware version with "2.0.0" (lt and coerce) and never parses a range, so
// the bug cannot be reached; Ledger's own latest devices package pins 7.8.6.
// The other copies (6.3.1 and 7.8.5) belong to Babel, the ESLint plugins and
// Jest. pnpm-workspace.yaml moves every line to its fixed patch.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const lockfile = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');

const versions = (pattern: RegExp): string[] => [
  ...new Set([...lockfile.matchAll(pattern)].map((match) => match[1]))
];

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

// The first fixed patch of each major line. A line not listed here fails the
// test on purpose: check it against the advisory before adding it.
const fixed: Record<string, string> = {
  '5': '5.7.3',
  '6': '6.3.2',
  '7': '7.8.6'
};

describe('semver, GHSA-rfgr-cjwv-66j6', () => {
  it('every semver the lockfile holds is on or past the fixed patch of its line', () => {
    const held = versions(/^ {2}semver@(\d+\.\d+\.\d+)[:(]/gm);
    expect(held.length).toBeGreaterThan(0);
    const unfixed = held.filter((version) => {
      const floor = fixed[version.split('.')[0]];
      return floor === undefined || !atLeast(version, floor);
    });
    expect(unfixed).toEqual([]);
  });

  it('the copy that ships, the one Ledger pins, is 7.8.6 or later', () => {
    const pinned = versions(
      /^ {2}'@ledgerhq\/devices@[^']+':\n {4}dependencies:\n(?: {6}.+\n)*? {6}semver: (\d+\.\d+\.\d+)$/gm
    );
    expect(pinned.length).toBeGreaterThan(0);
    expect(pinned.filter((version) => !atLeast(version, '7.8.6'))).toEqual([]);
  });
});
