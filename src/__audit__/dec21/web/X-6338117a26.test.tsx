/**
 * X-6338117a26: an imported name equal to a saved safe's name, or any name
 * that clashes with nothing, is shown in place of an address with nothing to
 * say it came from a file.
 *
 * mergeLabels (src/multisig/addressBook.ts) marks an imported name
 * "(imported)" only when another address already carries it. The names of
 * the saved safes are not looked at, so a stranger's address can be named
 * "Treasury" beside the visitor's safe of that name. And a name that clashes
 * with nothing goes in exactly as the file wrote it: AddressLine shows it in
 * "signed by", on the board and in the history like a name the visitor typed.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/X-6338117a26.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { AddressLine } from 'components/Address';
import { getLabel, setLabel } from 'multisig/addressBook';
import { addSafe, importSafes } from 'multisig/savedSafes';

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

const fileWith = (labels: Record<string, string>) =>
  JSON.stringify({ app: 'mvxsafe', safes: [], labels });

/** The line as a signer reads it: the name, and any mark beside it. */
const lineFor = async (address: string) => {
  let line: HTMLElement | undefined;
  await act(async () => {
    line = render(<AddressLine address={address} />).container;
  });
  return line!.textContent ?? '';
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

test('control: a name the visitor typed is shown as it is, with no mark', async () => {
  setLabel(MEMBER, 'Finance lead');
  expect(await lineFor(MEMBER)).toBe('Finance lead');
});

test("an imported name equal to a saved safe's name is marked \"(imported)\"", () => {
  addSafe({ name: 'Treasury', address: SAFE });
  importSafes(fileWith({ [STRANGER]: 'treasury' }));
  expect(getLabel(STRANGER)).toBe('treasury (imported)');
});

test('an imported name that clashes with nothing still says it came from a file', async () => {
  importSafes(fileWith({ [STRANGER]: 'Operations' }));
  expect(getLabel(STRANGER)).toBe('Operations');
  const line = await lineFor(STRANGER);
  expect(line).toContain('Operations');
  expect(line).toContain('imported');
  expect(screen.getByText('imported')).toBeInTheDocument();
});

test('once the visitor saves the name as their own, the mark goes', async () => {
  importSafes(fileWith({ [STRANGER]: 'Operations' }));
  setLabel(STRANGER, 'Operations');
  expect(await lineFor(STRANGER)).toBe('Operations');
});
