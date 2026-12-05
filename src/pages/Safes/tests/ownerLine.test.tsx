// A safe a wallet owns can have its code replaced by that wallet alone. The
// list says so, as the safe's own page does (audit FIN-CON-02, 5 Dec 2026).
import '../../../__audit__/web/fixSetImmediate';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readCard, readUserRole } from 'multisig/reads';
import { Safes } from 'pages/Safes/Safes';

const ME = 'erd1u05m7s9u4dthgzzgxd0795kaxpadhj93yv24nydjczw832a66qlsgw5esx';
const SAFE = 'erd1qqqqqqqqqqqqqpgq4a8ursp5sf376rpqecz89p56pzjh9cv76qlsljglrq';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => true,
  useGetAccount: () => ({
    address: 'erd1u05m7s9u4dthgzzgxd0795kaxpadhj93yv24nydjczw832a66qlsgw5esx',
    nonce: 1
  })
}));
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readCard: jest.fn(),
  readUserRole: jest.fn()
}));

const cardOwnedBy = (ownerAddress: string) => ({
  address: SAFE,
  tokens: [],
  egld: 1,
  quorum: 2,
  worthUsd: 0,
  boardSize: 3,
  pendingCount: 0,
  actionCount: 9,
  viewer: ME,
  needsViewer: 0,
  readyCount: 0,
  identity: 'known',
  ownerAddress
});

const renderList = () =>
  render(
    <MemoryRouter>
      <Safes />
    </MemoryRouter>
  );

beforeEach(() => {
  window.localStorage.setItem(
    'mvxsafe.savedSafes',
    JSON.stringify([{ name: 'MVXSAFE', address: SAFE }])
  );
  window.sessionStorage.clear();
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('BoardMember');
});

test('a safe owned by a wallet is said to be out of its own hands, naming the owner', async () => {
  (readCard as jest.Mock).mockReset().mockResolvedValue(cardOwnedBy(ME));
  renderList();
  const line = await screen.findByText(/This safe is not in its own hands/);
  expect(line.textContent).toBe(
    `This safe is not in its own hands. Its owner can replace the contract's code alone, without the board: ${ME}`
  );
});

test('a safe that owns itself, or whose owner is not known, says nothing of it', async () => {
  for (const owner of [SAFE, '']) {
    (readCard as jest.Mock).mockReset().mockResolvedValue(cardOwnedBy(owner));
    const { unmount } = renderList();
    expect(await screen.findByText('2 of 3')).toBeInTheDocument();
    expect(screen.queryByText(/not in its own hands/)).toBeNull();
    unmount();
  }
});

test('a card kept from the last visit says it too, while the safe is read again', async () => {
  window.sessionStorage.setItem(
    'mvxsafe.cards',
    JSON.stringify({ [SAFE]: cardOwnedBy(ME) })
  );
  // The fresh read never lands.
  (readCard as jest.Mock)
    .mockReset()
    .mockImplementation(() => new Promise(() => undefined));
  renderList();
  expect(
    await screen.findByText(/This safe is not in its own hands/)
  ).toBeInTheDocument();
});
