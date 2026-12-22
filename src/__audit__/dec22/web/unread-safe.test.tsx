/**
 * A safe whose views never answer still says whose code it runs (audit
 * follow-up, 22 Dec 2026).
 *
 * The list drew the red lines on unknown code and on a foreign owner from a
 * card that was read whole. A contract that keeps its views from answering, by
 * running out of time for example, was "Not read yet, trying again..." and
 * nothing else, although the API had already said what code it runs and who
 * owns it.
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { IDENTITY_LINE, readCard } from 'multisig/reads';
import { Safes } from 'pages/Safes/Safes';

const SAFE = 'erd1qqqqqqqqqqqqqpgq4a8ursp5sf376rpqecz89p56pzjh9cv76qlsljglrq';
const STRANGER =
  'erd1qyu5wthldzr8wx5c9ucg8kjagg0jfs53s8nr3zpz3hypefsdd8ssycr6th';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => false,
  useGetAccount: () => ({ address: '', nonce: 0 })
}));
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readCard: jest.fn(),
  readUserRole: jest.fn(() => new Promise(() => undefined))
}));

const openUnread = async (seen: object) => {
  (readCard as jest.Mock).mockRejectedValue(
    Object.assign(new Error('timed out'), { seen })
  );
  window.localStorage.setItem(
    'mvxsafe.savedSafes',
    JSON.stringify([{ name: 'Watched', address: SAFE }])
  );
  render(
    <MemoryRouter>
      <Safes />
    </MemoryRouter>
  );
  await screen.findByText(/Not read yet, trying again/);
};

afterEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

test('unknown code is said while the safe is not read', async () => {
  await openUnread({ identity: 'other', ownerAddress: SAFE });
  expect(screen.getByText(IDENTITY_LINE.other)).toBeInTheDocument();
  expect(screen.queryByText(/not in its own hands/)).toBeNull();
});

test('a foreign owner is said while the safe is not read', async () => {
  await openUnread({ identity: 'known', ownerAddress: STRANGER });
  expect(screen.getByText(/not in its own hands/)).toBeInTheDocument();
  expect(screen.getByText(STRANGER)).toBeInTheDocument();
});

test('control: a sound safe not read yet gets no red line', async () => {
  await openUnread({ identity: 'known', ownerAddress: SAFE });
  expect(screen.queryByText(IDENTITY_LINE.other)).toBeNull();
  expect(screen.queryByText(/not in its own hands/)).toBeNull();
});

test('an owner that has changed since is not said from an older failure', async () => {
  await openUnread({ identity: 'known', ownerAddress: STRANGER });
  expect(screen.getByText(/not in its own hands/)).toBeInTheDocument();
  (readCard as jest.Mock).mockResolvedValue({
    address: SAFE,
    tokens: [],
    egld: 3.5,
    quorum: 2,
    worthUsd: 0,
    identity: 'known',
    ownerAddress: SAFE
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(screen.queryByText(/Not read yet/)).toBeNull());
  (readCard as jest.Mock).mockRejectedValue(new Error('/accounts timed out'));
  fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
  await screen.findByText(/Not read yet, trying again/);
  expect(screen.queryByText(/not in its own hands/)).toBeNull();
});

// Review of PR #57: back on the list, the card kept for the session shows its
// lines at once. The API can answer the account without its code hash or owner
// just as a view times out; what it did not say must not take those lines away.
test('a code hash or owner the API left out keeps the lines the card showed', async () => {
  window.sessionStorage.setItem(
    'mvxsafe.cards',
    JSON.stringify({
      [SAFE]: {
        address: SAFE,
        tokens: [],
        egld: 3.5,
        quorum: 2,
        worthUsd: 0,
        identity: 'other',
        ownerAddress: STRANGER
      }
    })
  );
  await openUnread({ identity: 'unverified', ownerAddress: '' });
  expect(screen.getByText(IDENTITY_LINE.other)).toBeInTheDocument();
  expect(screen.getByText(/not in its own hands/)).toBeInTheDocument();
  expect(screen.getByText(STRANGER)).toBeInTheDocument();
});

// Second review of PR #57: a kept card that could not be verified, then a read
// that fails after the API did give the code hash. The amber line says the API
// gave none just now; it must go, not stand beside what the API did say.
const keptUnverified = () =>
  window.sessionStorage.setItem(
    'mvxsafe.cards',
    JSON.stringify({
      [SAFE]: {
        address: SAFE,
        tokens: [],
        egld: 3.5,
        quorum: 2,
        worthUsd: 0,
        identity: 'unverified',
        ownerAddress: SAFE
      }
    })
  );

test('a code hash the API gave since takes the amber line away: unknown code', async () => {
  keptUnverified();
  await openUnread({ identity: 'other', ownerAddress: SAFE });
  expect(screen.getByText(IDENTITY_LINE.other)).toBeInTheDocument();
  expect(screen.queryByText(IDENTITY_LINE.unverified)).toBeNull();
});

test('a code hash the API gave since takes the amber line away: known code', async () => {
  keptUnverified();
  await openUnread({ identity: 'known', ownerAddress: SAFE });
  expect(screen.queryByText(IDENTITY_LINE.unverified)).toBeNull();
  expect(screen.queryByText(IDENTITY_LINE.other)).toBeNull();
});

test('control: a kept card that could not be verified keeps its amber line', async () => {
  keptUnverified();
  await openUnread({ identity: 'unverified', ownerAddress: '' });
  expect(screen.getByText(IDENTITY_LINE.unverified)).toBeInTheDocument();
});
