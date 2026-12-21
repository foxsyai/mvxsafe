/**
 * X-67e7fcbcf1: an imported name for an address outside the board and the
 * proposers cannot be changed or removed.
 *
 * A file can name any address: a safe, the owner of a contract, a former
 * signer, a sender in the history. AddressLine shows the name in place of
 * the address there, but the pencil that changes or removes it is offered
 * only on the board and proposer lists. A name found to be false stayed,
 * and went on into every file exported later; only clearing the site's data,
 * which loses the list of safes too, took it away.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/X-67e7fcbcf1.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AddressLine } from 'components/Address';
import { getLabel } from 'multisig/addressBook';
import { importSafes } from 'multisig/savedSafes';

// No herotag is read here: every request is refused.
jest.mock('multisig/network', () => ({
  ...jest.requireActual('multisig/network'),
  api: jest.fn(async () => {
    throw new Error('offline');
  })
}));

const OWNER = 'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';

const fileWith = (labels: Record<string, string>) =>
  JSON.stringify({ app: 'mvxsafe', safes: [], labels });

beforeEach(() => window.localStorage.clear());

test('control: an address with no name offers no pencil where naming is off', async () => {
  await act(async () => {
    render(<AddressLine address={OWNER} />);
  });
  expect(screen.queryByLabelText('Change this name')).toBeNull();
  expect(screen.queryByLabelText('Give this address a name')).toBeNull();
});

test('a name shown anywhere can be removed where it is shown', async () => {
  importSafes(fileWith({ [OWNER]: 'Operations' }));
  await act(async () => {
    render(<AddressLine address={OWNER} />);
  });
  fireEvent.click(screen.getByLabelText('Change this name'));
  fireEvent.change(screen.getByPlaceholderText('A name for this address'), {
    target: { value: '' }
  });
  fireEvent.click(screen.getByText('save'));
  expect(getLabel(OWNER)).toBe('');
  expect(screen.getByRole('link').textContent).not.toMatch(/Operations/);
});

test('typing a name inside a card that opens on Enter or Space does not open it', async () => {
  importSafes(fileWith({ [OWNER]: 'Operations' }));
  const opened = jest.fn();
  await act(async () => {
    render(
      <div role='link' tabIndex={0} onKeyDown={opened}>
        <AddressLine address={OWNER} />
      </div>
    );
  });
  fireEvent.click(screen.getByLabelText('Change this name'));
  const box = screen.getByPlaceholderText('A name for this address');
  fireEvent.keyDown(box, { key: ' ' });
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(opened).not.toHaveBeenCalled();
});
