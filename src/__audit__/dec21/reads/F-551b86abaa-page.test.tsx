// F-551b86abaa (audit of 21 Dec 2026), on the page: a failed carry-out that
// was not looked up says so, the page hands the board and the proposers to
// readHistory so theirs are looked up first, and the History says it holds
// the last 25 transactions only.
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  readContractInfo,
  readHistory,
  readOverview,
  readPendingActions,
  readUserRole
} from 'multisig/reads';
import { Safe } from 'pages/Safe/Safe';

// Neutral addresses, made of one repeated byte each: a contract's (eight zero
// bytes, the VM's two, then 0x22) and two wallets' (0x11 and 0x33). Written out
// because jest lifts the mocks above any constant.
const SAFE = 'erd1qqqqqqqqqqqqqpgqyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3qeqczk8';
const ME = 'erd1zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspavcaj';
const OTHER = 'erd1xvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvesfu7qws';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => true,
  useGetAccount: () => ({
    address: 'erd1zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspavcaj',
    nonce: 1
  })
}));
jest.mock('multisig/actions', () => ({
  signAction: jest.fn(),
  unsignAction: jest.fn(),
  performAction: jest.fn(),
  discardAction: jest.fn(),
  proposeSendEgld: jest.fn(),
  proposeSendToken: jest.fn(),
  proposeAddBoardMember: jest.fn(),
  proposeAddProposer: jest.fn(),
  proposeRemoveUser: jest.fn(),
  proposeChangeQuorum: jest.fn(),
  handOverSafe: jest.fn()
}));
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readOverview: jest.fn(),
  readPendingActions: jest.fn(),
  readHistory: jest.fn(),
  readUserRole: jest.fn(),
  readContractInfo: jest.fn()
}));

const SKIPPED = 'fd'.repeat(32);

const row = (txHash: string, more: object = {}) => ({
  txHash,
  timestamp: 1764892800,
  sender: OTHER,
  functionName: 'performAction',
  status: 'fail',
  ...more
});
const history = [row(SKIPPED, { notLookedUp: true })];

let quiet: jest.SpyInstance;
beforeEach(() => {
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  (readOverview as jest.Mock).mockReset().mockResolvedValue({
    address: SAFE,
    egld: 1,
    egldRaw: '1000000000000000000',
    egldPrice: 4,
    worthUsd: 4,
    tokens: [],
    nftCount: 0,
    quorum: 2,
    boardMembers: [ME, OTHER],
    proposers: [],
    proposerCount: 0,
    actionCount: 12,
    pendingCount: 0
  });
  // Both actions are gone from the list: one was carried out, one was used up.
  (readPendingActions as jest.Mock).mockReset().mockResolvedValue([]);
  (readHistory as jest.Mock).mockReset().mockResolvedValue(history);
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('BoardMember');
  (readContractInfo as jest.Mock).mockReset().mockResolvedValue({
    ownerAddress: SAFE,
    codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
    exists: true
  });
});
afterEach(() => quiet.mockRestore());

const open = () =>
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );

const rowOf = async (hash: string) => {
  const link = await screen.findByText(`${hash.slice(0, 10)}...`);
  return link.closest('tr') as HTMLElement;
};

test('a failed carry-out that was not looked up says so, and what to check', async () => {
  open();
  const skipped = await rowOf(SKIPPED);
  expect(skipped).toHaveTextContent(/not looked up/);
  expect(skipped.querySelector('[title]')?.getAttribute('title')).toMatch(
    /Check the balances/
  );
});

test('the page gives readHistory the board and the proposers', async () => {
  open();
  await rowOf(SKIPPED);
  const roles = await (readHistory as jest.Mock).mock.calls[0][1];
  expect(roles?.boardMembers).toEqual([ME, OTHER]);
});

test('the History says it holds the last 25 transactions', async () => {
  open();
  await rowOf(SKIPPED);
  expect(screen.getByText(/last 25 transactions/)).toBeInTheDocument();
});
