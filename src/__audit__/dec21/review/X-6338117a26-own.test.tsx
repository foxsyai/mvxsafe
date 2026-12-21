/**
 * X-6338117a26, the visitor's own names (re-review of the merged fixes,
 * 21 Dec 2026).
 *
 * Every name not on the visitor's own list reads as imported. Three gaps:
 *
 * - setLabel put an address on the own list even when the browser refused
 *   to store its new name: the name from the file stayed, without its mark.
 * - An own list that cannot be stored, beside a large book of names from
 *   before the list, was worked out and written again on every lookup.
 * - An import then stored no names, and the page said nothing about them.
 *
 * Expected: an address goes on the own list only once its name is stored;
 * the list is worked out once per stored names; the page says the names were
 * not imported.
 */
import '../../web/fixSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  getLabel,
  isImported,
  labelInUse,
  setLabel
} from 'multisig/addressBook';
import { importSafes } from 'multisig/savedSafes';
import { Safes } from 'pages/Safes/Safes';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => false,
  useGetAccount: () => ({ address: '', nonce: 0 })
}));
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readCard: jest.fn(async () => {
    throw new Error('not read in this test');
  }),
  readUserRole: jest.fn(async () => 'None')
}));

const MEMBER = 'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';
const STRANGER =
  'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';

const NAMES_KEY = 'mvxsafe.labels';
const OWN_KEY = 'mvxsafe.ownLabels';

// Writes of these keys are refused, as by a storage that is full.
const refused = new Set<string>();
const writes: string[] = [];
const realSetItem = Storage.prototype.setItem;
function guardedSetItem(this: Storage, key: string, value: string) {
  writes.push(key);
  if (refused.has(key)) throw new DOMException('full', 'QuotaExceededError');
  realSetItem.call(this, key, value);
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  refused.clear();
  writes.length = 0;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(guardedSetItem);
});
afterEach(() => jest.restoreAllMocks());

const fileWith = (labels: Record<string, string>) =>
  JSON.stringify({ app: 'mvxsafe', safes: [], labels });

/** A book of names stored before the own list existed. */
const oldBook = () =>
  realSetItem.call(
    window.localStorage,
    NAMES_KEY,
    JSON.stringify({ [MEMBER]: 'Finance lead' })
  );

test('control: a name the visitor saves over an imported one is theirs', () => {
  importSafes(fileWith({ [STRANGER]: 'Operations' }));
  expect(isImported(STRANGER)).toBe(true);
  setLabel(STRANGER, 'Ops desk');
  expect(getLabel(STRANGER)).toBe('Ops desk');
  expect(isImported(STRANGER)).toBe(false);
});

test('a name the browser refused to store leaves the imported one marked', () => {
  importSafes(fileWith({ [STRANGER]: 'Operations' }));
  refused.add(NAMES_KEY);
  setLabel(STRANGER, 'Ops desk');
  expect(getLabel(STRANGER)).toBe('Operations');
  expect(isImported(STRANGER)).toBe(true);
});

test('an own list that cannot be stored is worked out once, not on every lookup', () => {
  oldBook();
  refused.add(OWN_KEY);
  for (let round = 0; round < 5; round++) {
    expect(isImported(MEMBER)).toBe(false);
    labelInUse(STRANGER, 'Finance lead');
  }
  const ownWrites = writes.filter((key) => key === OWN_KEY);
  expect(ownWrites.length).toBeLessThanOrEqual(1);
});

test('an import whose names cannot be stored says so', async () => {
  oldBook();
  refused.add(OWN_KEY);
  render(
    <MemoryRouter>
      <Safes />
    </MemoryRouter>
  );
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  const text = fileWith({ [STRANGER]: 'Operations' });
  const file = new File([text], 'safes.json');
  (file as any).text = async () => text;
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
  expect(getLabel(STRANGER)).toBe('');
  expect(screen.getByText(/could not be stored/i)).toBeInTheDocument();
});
