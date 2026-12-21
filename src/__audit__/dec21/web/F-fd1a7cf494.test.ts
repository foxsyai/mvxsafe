/**
 * F-fd1a7cf494: the name filter lets invisible combining marks through.
 *
 * safeLabel (src/multisig/addressBook.ts) strips controls, format characters
 * and the blank letters, but not the other default-ignorable code points of
 * category Mn: the variation selectors (U+FE00-FE0F, U+E0100-E01EF) and the
 * combining grapheme joiner (U+034F). None of them takes any space. So
 * "Alice" followed by U+FE0F looks exactly like "Alice", and the check that
 * marks an imported name already in use for another address "(imported)"
 * compares the two as different names. The same mark slipped between the
 * letters of "erd1" let a name pass for an address.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/F-fd1a7cf494.test.ts
 */
import { Address } from '@multiversx/sdk-core';
import { getLabel, mergeLabels, safeLabel } from 'multisig/addressBook';
import { addSafe, getAllSafes, importSafes } from 'multisig/savedSafes';

const address = (n: number) => {
  const bytes = Buffer.alloc(32, 7);
  bytes[31] = n;
  return new Address(bytes).toBech32();
};
const contract = (n: number) => {
  const bytes = Buffer.alloc(32, 0);
  bytes[30] = 5;
  bytes[31] = n;
  return new Address(bytes).toBech32();
};

// Each of these takes no space on the page.
const MARKS = [0xfe0f, 0xfe00, 0x034f, 0xe0100, 0xe01ef];

beforeEach(() => window.localStorage.clear());

test('control: an ordinary name passes unchanged', () => {
  expect(safeLabel('Alice')).toBe('Alice');
});

test.each(MARKS)('a name loses the invisible mark %i', (code) => {
  const mark = String.fromCodePoint(code);
  expect(safeLabel(`Ali${mark}ce${mark}`)).toBe('Alice');
});

test('an imported name that differs only by an invisible mark is marked "(imported)"', () => {
  mergeLabels({ [address(1)]: 'Alice' });
  mergeLabels({
    [address(2)]: 'Alice\uFE0F',
    [address(3)]: 'Al\u034Fice'
  });
  expect(getLabel(address(1))).toBe('Alice');
  expect(getLabel(address(2))).toBe('Alice (imported)');
  expect(getLabel(address(3))).toBe('Alice (imported 2)');
});

test('a name with an invisible mark inside "erd1" is still taken for an address', () => {
  expect(safeLabel('e\u034Frd1qqqqqq')).toBe('');
  expect(safeLabel('erd\uFE0F1qqqqqq')).toBe('');
});

test("a safe's imported name that differs only by an invisible mark is marked too", () => {
  addSafe({ name: 'Treasury', address: contract(1) });
  importSafes(
    JSON.stringify({
      app: 'mvxsafe',
      safes: [{ name: 'Treasury\u{E0100}', address: contract(2) }]
    })
  );
  expect(getAllSafes().map((safe) => safe.name)).toEqual([
    'Treasury',
    'Treasury (imported)'
  ]);
});
