// A failed carry-out in the History says which kind it was (FIN-TXB-08,
// 5 Dec 2026): the board members who did not press "Carry it out" see only this.
import '../../../__audit__/display/restoreSetImmediate';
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

const PAID = 'fa'.repeat(32);
const REFUSED = 'fb'.repeat(32);
const UNREAD = 'fc'.repeat(32);

const row = (txHash: string, failedAs?: string) => ({
  txHash,
  timestamp: 1764892800,
  sender: OTHER,
  functionName: 'performAction',
  status: 'fail',
  ...(failedAs ? { failedAs } : {})
});
const history = [row(PAID, 'delivered'), row(REFUSED, 'whole'), row(UNREAD)];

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

test('a failed carry-out says which kind it was, with the whole sentence on hover', async () => {
  open();
  const paid = await rowOf(PAID);
  expect(paid).toHaveTextContent(
    'failed after the call went through: what it sent is gone'
  );
  expect(paid.querySelector('[title]')?.getAttribute('title')).toMatch(
    /Check the balances before proposing it again/
  );
  expect(await rowOf(REFUSED)).toHaveTextContent('failed: nothing changed');
});

test('one whose record could not be read is still shown as failed', async () => {
  open();
  const unread = await rowOf(UNREAD);
  // The Action cell: the function and the word, nothing more.
  expect(unread.querySelectorAll('td')[1].textContent).toMatch(
    /^performAction\s*failed$/
  );
  expect(unread.querySelector('[title]')?.getAttribute('title')).toBe(
    'The network reports this transaction as failed.'
  );
});
