/**
 * X-c1db54d32a: an import file with many identical names freezes the tab.
 *
 * mergeLabels (src/multisig/addressBook.ts) marks a name already in use
 * "(imported)", "(imported 2)" and so on, and for every name of the file it
 * tried those marks again from the first. A file that gives the same name to
 * n addresses costs n * n / 2 tries, all in one synchronous call. Nothing
 * limited the size of the file either: the safes are cut at MAX_SAFES, but
 * only after the whole file was parsed and its names merged. (The number of
 * names is left free: BRW-04 keeps a file of 40,000 of them working, and the
 * size of the file bounds it.)
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/X-c1db54d32a.test.ts
 */
import { Address } from '@multiversx/sdk-core';
import { getLabel } from 'multisig/addressBook';
import { importSafes } from 'multisig/savedSafes';

const address = (n: number) => {
  const bytes = Buffer.alloc(32, 7);
  bytes[30] = n >> 8;
  bytes[31] = n & 0xff;
  return new Address(bytes).toBech32();
};
const fileWith = (count: number, name: (n: number) => string) =>
  JSON.stringify({
    app: 'mvxsafe',
    safes: [],
    labels: Object.fromEntries(
      Array.from({ length: count }, (_, n) => [address(n), name(n)])
    )
  });

beforeEach(() => window.localStorage.clear());

test('control: a few identical names are marked one after the other', () => {
  importSafes(fileWith(3, () => 'Same'));
  expect([0, 1, 2].map((n) => getLabel(address(n)))).toEqual([
    'Same',
    'Same (imported)',
    'Same (imported 2)'
  ]);
});

test('thousands of identical names are marked in one pass, not one pass each', () => {
  const file = fileWith(5000, () => 'Same');
  const started = performance.now();
  importSafes(file);
  const took = performance.now() - started;
  expect(getLabel(address(4999))).toBe('Same (imported 4999)');
  // Linear work takes some milliseconds here; the quadratic search took
  // seconds.
  expect(took).toBeLessThan(1000);
});

// A mark is put on the first characters of a long name: different names that
// begin alike get the same marked candidates, so they must share the count.
test('thousands of different names that begin alike are marked in one pass too', () => {
  const name = (n: number) => `Treasury reserve wallet north ${n}`;
  const count = 4000;
  const named = (from: number) =>
    JSON.stringify({
      app: 'mvxsafe',
      safes: [],
      labels: Object.fromEntries(
        Array.from({ length: count }, (_, n) => [address(from + n), name(n)])
      )
    });
  importSafes(named(0));
  const started = performance.now();
  importSafes(named(count));
  const took = performance.now() - started;
  const shown = Array.from({ length: 2 * count }, (_, n) =>
    getLabel(address(n))
  );
  expect(new Set(shown).size).toBe(2 * count);
  expect(getLabel(address(count))).toBe(
    'Treasury reserve wallet north (imported)'
  );
  expect(took).toBeLessThan(1000);
});

test('a file far larger than any list of safes is refused before it is read', () => {
  const huge = JSON.stringify({
    app: 'mvxsafe',
    safes: [],
    padding: 'x'.repeat(6_000_000)
  });
  expect(() => importSafes(huge)).toThrow(/too large/);
});
