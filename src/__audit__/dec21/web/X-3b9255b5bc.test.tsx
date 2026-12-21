/**
 * X-3b9255b5bc: a name the visitor types is saved with no look at the names
 * already in use.
 *
 * mergeLabels marks an imported name "(imported)" when another address
 * already has it (FIN-WEB-03). setLabel, behind the pencil, did not compare
 * at all, so the same state came the other way round: a file names a
 * stranger "Finance lead", and when the visitor later gives that name to the
 * real member, both addresses read "Finance lead" in "signed by" and on the
 * board.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/X-3b9255b5bc.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AddressLine } from 'components/Address';
import { getLabel, setLabel } from 'multisig/addressBook';
import { importSafes } from 'multisig/savedSafes';

// No herotag is read here: every request is refused.
jest.mock('multisig/network', () => ({
  ...jest.requireActual('multisig/network'),
  api: jest.fn(async () => {
    throw new Error('offline');
  })
}));

const MEMBER = 'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';
const STRANGER =
  'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';
const THIRD = 'erd1ydw9sph9z0cxggqtvwr59y27g5uw7atvdg03pec3tyyj9uafaujqsx035a';

const fileWith = (labels: Record<string, string>) =>
  JSON.stringify({ app: 'mvxsafe', safes: [], labels });

beforeEach(() => window.localStorage.clear());

test('control: a name typed again for the same address is kept', () => {
  expect(setLabel(MEMBER, 'Finance lead')).toBe('Finance lead');
  expect(setLabel(MEMBER, 'Finance lead')).toBe('Finance lead');
  expect(getLabel(MEMBER)).toBe('Finance lead');
});

test('a name typed for the real member marks the same name imported earlier', () => {
  importSafes(fileWith({ [STRANGER]: 'Finance lead' }));
  expect(setLabel(MEMBER, 'Finance lead')).toBe('Finance lead');
  expect(getLabel(MEMBER)).toBe('Finance lead');
  expect(getLabel(STRANGER)).toBe('Finance lead (imported)');
});

test('a name the visitor already gave another address is refused', () => {
  setLabel(MEMBER, 'Finance lead');
  expect(setLabel(THIRD, 'finance  LEAD')).toBe('');
  expect(getLabel(THIRD)).toBe('');
  expect(getLabel(MEMBER)).toBe('Finance lead');
});

test('the pencil says why such a name was not saved', async () => {
  setLabel(MEMBER, 'Finance lead');
  await act(async () => {
    render(<AddressLine address={THIRD} nameable />);
  });
  fireEvent.click(screen.getByLabelText('Give this address a name'));
  fireEvent.change(screen.getByPlaceholderText('A name for this address'), {
    target: { value: 'Finance lead' }
  });
  fireEvent.click(screen.getByText('save'));
  expect(screen.getByRole('alert').textContent).toMatch(
    /another address already has this name/
  );
});
