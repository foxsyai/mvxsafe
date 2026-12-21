/**
 * X-6338117a26, the import marks (review of the merged fixes, 21 Dec 2026).
 *
 * A name that came from an import file is marked "imported" wherever it is
 * shown, and labelInUse does not count it as the visitor's own. Three gaps:
 *
 * - mergeLabels stored the names and the marks in two writes, each one
 *   swallowing a failure: a file large enough to fill the storage kept the
 *   names and lost the marks, so they read as the visitor's own.
 * - importSafes merged the names before the file's own safes were added, so a
 *   name equal to a safe's name in the same file went in unmarked.
 * - The header's AccountName showed an imported name with no mark.
 *
 * Expected: no name is stored without its mark, and the import says so; a
 * name equal to a safe of the same file is marked "(imported)"; the header
 * says "imported" beside an imported name.
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, render } from '@testing-library/react';
import { AccountName } from 'components/ConnectButton/AccountName';
import { getLabel, isImported, labelInUse } from 'multisig/addressBook';
import { importSafes } from 'multisig/savedSafes';

// No herotag is read here: every request is refused.
jest.mock('multisig/network', () => ({
  ...jest.requireActual('multisig/network'),
  api: jest.fn(async () => {
    throw new Error('offline');
  })
}));

const SAFE = 'erd1qqqqqqqqqqqqqpgq4a8ursp5sf376rpqecz89p56pzjh9cv76qlsljglrq';
const MEMBER = 'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';
const STRANGER =
  'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';

const MARKS_KEY = 'mvxsafe.importedLabels';

let refuse: string | null = null;
const setItem = Storage.prototype.setItem;
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  refuse = null;
  jest
    .spyOn(Storage.prototype, 'setItem')
    .mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === refuse) throw new DOMException('full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    });
});
afterEach(() => jest.restoreAllMocks());

const fileWith = (
  safes: { name: string; address: string }[],
  labels: Record<string, string>
) => JSON.stringify({ app: 'mvxsafe', safes, labels });

test('control: an imported name is stored with its mark', () => {
  importSafes(fileWith([], { [STRANGER]: 'Operations' }));
  expect(getLabel(STRANGER)).toBe('Operations');
  expect(isImported(STRANGER)).toBe(true);
});

test('when the marks cannot be stored, the names are not stored either, and the import says so', () => {
  refuse = MARKS_KEY;
  expect(() =>
    importSafes(fileWith([], { [STRANGER]: 'Operations' }))
  ).toThrow(/could not be stored/i);
  expect(getLabel(STRANGER)).toBe('');
  expect(labelInUse(MEMBER, 'Operations')).toBe(false);
});

test("a name equal to the name of a safe in the same file is marked \"(imported)\"", () => {
  importSafes(
    fileWith([{ name: 'Treasury', address: SAFE }], { [STRANGER]: 'treasury' })
  );
  expect(getLabel(STRANGER)).toBe('treasury (imported)');
});

test('the header says "imported" beside an imported name', async () => {
  importSafes(fileWith([], { [STRANGER]: 'Operations' }));
  let line: HTMLElement | undefined;
  await act(async () => {
    line = render(<AccountName address={STRANGER} />).container;
  });
  const text = line?.textContent ?? '';
  expect(text).toContain('Operations');
  expect(text).toContain('imported');
});
