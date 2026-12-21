/**
 * X-6338117a26, the header's mark (re-review of the merged fixes, 21 Dec
 * 2026).
 *
 * The header's AccountName says "imported" beside a name from a file. The
 * mark came after the name inside the button that cuts a long text short at
 * its end, so a long name hid the mark first.
 *
 * Expected: the mark comes before the name.
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { AccountName } from 'components/ConnectButton/AccountName';
import { importSafes } from 'multisig/savedSafes';

// No herotag is read here: every request is refused.
jest.mock('multisig/network', () => ({
  ...jest.requireActual('multisig/network'),
  api: jest.fn(async () => {
    throw new Error('offline');
  })
}));

const STRANGER =
  'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';
const LONG = 'Operations and treasury of the north desk';

beforeEach(() => {
  window.localStorage.clear();
});

test('the mark comes before a long imported name, where cutting it short cannot hide it', async () => {
  const labels = { [STRANGER]: LONG };
  importSafes(JSON.stringify({ app: 'mvxsafe', safes: [], labels }));
  await act(async () => {
    render(<AccountName address={STRANGER} />);
  });
  const button = screen.getByRole('button');
  expect(button).toHaveTextContent('imported');
  expect(button.childNodes[0].textContent).toBe('imported');
});
