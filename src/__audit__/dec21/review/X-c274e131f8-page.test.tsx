/**
 * X-c274e131f8, every account a card reads, on the page (review of the merged
 * fixes, 21 Dec 2026).
 *
 * A transaction of this tab, and "Check again", let go of the cached reads of
 * the safe and of an upgrade's target and source only. A deploy's source and
 * the contract a call goes to stayed cached for two minutes, so the card read
 * again said what it had said before.
 *
 * Expected: the page lets go of every account a card's checks name as read,
 * and never of '' (which every cached read would match).
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { forget } from 'multisig/network';
import {
  readCardChecks,
  readContractInfo,
  readHistory,
  readOverview,
  readPendingActions,
  readUserRole
} from 'multisig/reads';
import { Safe } from 'pages/Safe/Safe';

const SAFE = 'erd1qqqqqqqqqqqqqpgq4a8ursp5sf376rpqecz89p56pzjh9cv76qlsljglrq';
const ME = 'erd1u05m7s9u4dthgzzgxd0795kaxpadhj93yv24nydjczw832a66qlsgw5esx';
const SECOND = 'erd1q83m7yeunpjctjzyk6u30qfwphwvrg6ez0glcnar50s55dykcnqqr3s7j4';
const THIRD = 'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';
const CLERK = 'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => true,
  useGetAccount: () => ({
    address: 'erd1u05m7s9u4dthgzzgxd0795kaxpadhj93yv24nydjczw832a66qlsgw5esx',
    nonce: 1
  })
}));
jest.mock('multisig/actions', () => ({
  signAction: jest.fn(() => new Promise(() => undefined)),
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
  readContractInfo: jest.fn(),
  readCardChecks: jest.fn()
}));
// Which cached reads the page lets go of.
jest.mock('multisig/network', () => ({
  ...jest.requireActual('multisig/network'),
  forget: jest.fn()
}));

const overview = {
  address: SAFE,
  egld: 1,
  egldRaw: '1000000000000000000',
  egldPrice: 4,
  worthUsd: 4,
  tokens: [],
  nftCount: 0,
  quorum: 2,
  boardMembers: [ME, SECOND, THIRD],
  proposers: [],
  proposerCount: 0,
  actionCount: 9,
  pendingCount: 2
};

const card = (actionId: number) => ({
  actionId,
  name: 'AddProposer',
  description: `Proposal number ${actionId}`,
  checksDue: true,
  data: { name: 'AddProposer', fields: [CLERK] },
  signerCount: 1,
  signers: [SECOND],
  formerSigners: [],
  quorumReached: false
});

const settle = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
/** The page reads again, as after a transaction of this tab. */
const reread = async () => {
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('mvxsafe:settled', { detail: { addresses: [SAFE] } })
    );
  });
  await settle(0);
};

const renderPage = async () => {
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByText('Proposal number 7');
  await settle(100);
};

const SOURCE = 'erd1qqqqqqqqqqqqqpgqeel2kumf0r8ffyhth7pqdujjat9nx0862jpsg2pqaq';

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  (readOverview as jest.Mock).mockReset().mockResolvedValue(overview);
  (readHistory as jest.Mock).mockReset().mockResolvedValue([]);
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('BoardMember');
  (readContractInfo as jest.Mock).mockReset().mockResolvedValue({
    ownerAddress: SAFE,
    codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
    exists: true
  });
  (readPendingActions as jest.Mock).mockReset().mockResolvedValue([card(7)]);
  // A deploy card: no upgrade, a source read.
  (readCardChecks as jest.Mock).mockReset().mockResolvedValue({
    checks: [],
    perform: { simulate: true },
    accountsRead: [SOURCE, '']
  });
  (forget as jest.Mock).mockClear();
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

const forgotten = () => (forget as jest.Mock).mock.calls.map((call) => call[0]);

test('control: a transaction of this tab lets go of what was read about the safe', async () => {
  await renderPage();
  await reread();
  expect(forgotten()).toContain(SAFE);
});

test('and of every account a card on the page read, never of an empty one', async () => {
  await renderPage();
  await reread();
  expect(forgotten()).toContain(SOURCE);
  expect(forgotten()).not.toContain('');
});
