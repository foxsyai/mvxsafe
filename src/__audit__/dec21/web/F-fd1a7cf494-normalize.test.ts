/**
 * F-fd1a7cf494, review of the fix: the name is normalized before the
 * invisible characters are taken out, and not after.
 *
 * "Jose" + U+034F (or U+200D) + U+0301: the invisible character keeps the
 * accent from joining the "e" while NFKC runs; once it is taken out, what is
 * left is "Jose" + U+0301, which looks like "Jos\u00E9" and is not in NFKC
 * form, so the check that marks an imported name already in use for another
 * address "(imported)" compared two different strings.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/F-fd1a7cf494-normalize.test.ts
 */
import { Address } from '@multiversx/sdk-core';
import { getLabel, mergeLabels, safeLabel } from 'multisig/addressBook';

const address = (n: number) => {
  const bytes = Buffer.alloc(32, 7);
  bytes[31] = n;
  return new Address(bytes).toBech32();
};

const SPLIT = ['Jose\u034F\u0301', 'Jose\u200D\u0301', 'Jose\uFE0F\u0301'];

beforeEach(() => window.localStorage.clear());

test('control: a name written with the accent apart is folded into one letter', () => {
  expect(safeLabel('Jose\u0301')).toBe('Jos\u00E9');
});

test.each(SPLIT.map((name, at) => [at, name]))(
  'an accent kept apart by an invisible character is folded too (%i)',
  (_, name) => {
    expect(safeLabel(name)).toBe('Jos\u00E9');
    expect(safeLabel(safeLabel(name))).toBe(safeLabel(name));
  }
);

test('such a name imported beside the one-letter spelling is marked "(imported)"', () => {
  mergeLabels({ [address(1)]: 'Jos\u00E9' });
  mergeLabels({ [address(2)]: SPLIT[0], [address(3)]: SPLIT[1] });
  expect(getLabel(address(1))).toBe('Jos\u00E9');
  expect(getLabel(address(2))).toBe('Jos\u00E9 (imported)');
  expect(getLabel(address(3))).toBe('Jos\u00E9 (imported 2)');
});
