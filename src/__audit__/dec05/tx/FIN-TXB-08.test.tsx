// FIN-TXB-08: the History of a safe lists a carry-out that failed exactly like
// one that worked.
//
// A failed carry-out is announced once, by a toast, in the tab of the board
// member who pressed "Carry it out". The toast closes itself after a few
// seconds. What stays is the History of the safe page, which is also all the
// OTHER board members ever see of it. The page reads each transaction's status
// (readHistory asks the API for txHash, timestamp, sender, function and status)
// and then shows four columns: When, Action, By, Transaction. The status is
// dropped. So a perform that ran out of gas, was refused by the contract it
// called, or sent tokens that came back, is a row that says "performAction",
// like every perform that worked; and where the action was used up, its card
// is gone from the pending list as well. A board that looks at the page
// believes the payment was made.
//
// Correct behaviour: a transaction the network reports as failed says so in
// the History (a word, a title or a label a person can read), and one that
// succeeded does not.
//
// The page is the real one; the reads of the network are stood in for.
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

const FAILED = 'fa'.repeat(32);
const WORKED = 'ac'.repeat(32);
const SIGNED = 'b5'.repeat(32);

/** What the API lists for the safe: two carry-outs by the same person, one failed. */
const history = [
  {
    txHash: FAILED,
    timestamp: 1764892800,
    sender: OTHER,
    functionName: 'performAction',
    status: 'fail'
  },
  {
    txHash: WORKED,
    timestamp: 1764892800,
    sender: OTHER,
    functionName: 'performAction',
    status: 'success'
  },
  {
    txHash: SIGNED,
    timestamp: 1764892800,
    sender: ME,
    functionName: 'sign',
    status: 'success'
  }
];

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

/** The History row of a transaction, found by its link. */
const rowOf = async (hash: string) => {
  const link = await screen.findByText(`${hash.slice(0, 10)}...`);
  const row = link.closest('tr');
  if (!row) throw new Error('the transaction is not in a row of the History');
  return row as HTMLElement;
};

/** All a person can read on a row: its text, and any title or label on it. */
const says = (row: HTMLElement) =>
  [
    row.textContent ?? '',
    ...Array.from(row.querySelectorAll('[title], [aria-label]')).map(
      (part) =>
        `${part.getAttribute('title') ?? ''} ${part.getAttribute('aria-label') ?? ''}`
    )
  ].join(' ');

/** Any of the words a page could use for it. */
const FAILURE =
  /fail|did not|not carried out|unsuccessful|invalid|error|reverted|refused|rejected/i;

test('control: the History lists the carry-outs, and one that worked is not called failed', async () => {
  open();
  const worked = await rowOf(WORKED);
  expect(worked).toHaveTextContent('performAction');
  expect(says(worked)).not.toMatch(FAILURE);
  expect(says(await rowOf(SIGNED))).not.toMatch(FAILURE);
});

test('a carry-out the network reports as failed says so in the History', async () => {
  open();
  const failed = await rowOf(FAILED);
  expect(failed).toHaveTextContent('performAction');
  expect(says(failed)).toMatch(FAILURE);
});
