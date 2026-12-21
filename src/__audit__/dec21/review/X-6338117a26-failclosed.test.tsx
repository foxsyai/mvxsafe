/**
 * X-6338117a26, a mark that is lost (review of the merged fixes, 21 Dec 2026).
 *
 * An imported name is marked "imported" wherever it is shown, and labelInUse
 * does not count it as the visitor's own. The mark was a second write after
 * the names, its failure swallowed: a file large enough to fill the storage
 * kept the names and lost the marks, so every name in it read as the
 * visitor's own. Storing both or neither cannot be done either: a 40,000-name
 * file fits the storage, its marks beside it do not (BRW-04).
 *
 * Expected: the mark fails closed. The addresses whose name the visitor saved
 * are kept instead, a short list, and every other name reads as imported, so
 * a write that is lost shows "imported", the safe side. Names stored before
 * this change are the visitor's own unless the old marks list them.
 */
import {
  getLabel,
  isImported,
  labelInUse,
  setLabel
} from 'multisig/addressBook';
import { importSafes } from 'multisig/savedSafes';

const MEMBER = 'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';
const STRANGER =
  'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';
const VAULT = 'erd1qqqqqqqqqqqqqpgq4a8ursp5sf376rpqecz89p56pzjh9cv76qlsljglrq';

const NAMES_KEY = 'mvxsafe.labels';
const OLD_MARKS_KEY = 'mvxsafe.importedLabels';
const OWN_KEY = 'mvxsafe.ownLabels';

// After a write of `refuseAfter` every write is refused, and a write of
// `refusedKey` always is: a storage that fills up.
let failing = false;
let refuseAfter = '';
let refusedKey = '';
const realSetItem = Storage.prototype.setItem;
function guardedSetItem(this: Storage, key: string, value: string) {
  if (failing || key === refusedKey) {
    throw new DOMException('full', 'QuotaExceededError');
  }
  realSetItem.call(this, key, value);
  if (key === refuseAfter) failing = true;
}

beforeEach(() => {
  window.localStorage.clear();
  failing = false;
  refuseAfter = '';
  refusedKey = '';
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(guardedSetItem);
});
afterEach(() => jest.restoreAllMocks());

const fileWith = (labels: Record<string, string>) =>
  JSON.stringify({ app: 'mvxsafe', safes: [], labels });

test('control: a name the visitor saves is theirs, with no mark', () => {
  setLabel(MEMBER, 'Finance lead');
  expect(isImported(MEMBER)).toBe(false);
  expect(labelInUse(STRANGER, 'Finance lead')).toBe(true);
});

test('names stored and every write after them refused: still imported', () => {
  refuseAfter = NAMES_KEY;
  importSafes(fileWith({ [STRANGER]: 'Operations' }));
  expect(getLabel(STRANGER)).toBe('Operations');
  expect(isImported(STRANGER)).toBe(true);
  expect(labelInUse(MEMBER, 'Operations')).toBe(false);
});

test("a visitor's name whose own record is refused shows imported, the safe side", () => {
  // The record is there, as after any earlier visit; then it is refused.
  realSetItem.call(window.localStorage, OWN_KEY, '[]');
  refusedKey = OWN_KEY;
  setLabel(MEMBER, 'Finance lead');
  expect(getLabel(MEMBER)).toBe('Finance lead');
  expect(isImported(MEMBER)).toBe(true);
});

test('names stored before: the old marks say which came from a file, then go', () => {
  realSetItem.call(
    window.localStorage,
    NAMES_KEY,
    JSON.stringify({ [MEMBER]: 'Finance lead', [STRANGER]: 'Operations' })
  );
  realSetItem.call(
    window.localStorage,
    OLD_MARKS_KEY,
    JSON.stringify([STRANGER])
  );
  expect(isImported(MEMBER)).toBe(false);
  expect(isImported(STRANGER)).toBe(true);
  expect(window.localStorage.getItem(OLD_MARKS_KEY)).toBeNull();
  // And a file imported afterwards is still marked.
  importSafes(fileWith({ [VAULT]: 'Vault' }));
  expect(isImported(VAULT)).toBe(true);
});

test("names stored before there were marks at all are the visitor's own", () => {
  realSetItem.call(
    window.localStorage,
    NAMES_KEY,
    JSON.stringify({ [MEMBER]: 'Finance lead' })
  );
  expect(isImported(MEMBER)).toBe(false);
});
