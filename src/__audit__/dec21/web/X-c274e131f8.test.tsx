/**
 * X-c274e131f8: after an upgrade is carried out, the cached account of the
 * contract it upgraded is not let go of.
 *
 * The checks of an upgrade card read the target contract's code through the
 * cached queue (two minutes). When a transaction of this tab lands, the page
 * forgets what it read about the safe and reads again, but the target is
 * another address: its old code came back from the cache. A second upgrade
 * back to that old code then read as one that "changes no code", on a card
 * the page had just refreshed by itself.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/X-c274e131f8.test.tsx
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

const TARGET = 'erd1qqqqqqqqqqqqqpgqhe8t5jewej70zupmh44jurgn29psua5l2jps3ntjj3';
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
  // The card's checks name the contract it upgrades and where its code is.
  (readCardChecks as jest.Mock).mockReset().mockResolvedValue({
    checks: [],
    perform: { simulate: true },
    upgrade: {
      target: TARGET,
      source: SOURCE,
      sourceHash: 'aa',
      targetHash: 'bb',
      sourceShard: 1,
      safeShard: 1
    }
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

test('and of the contracts an upgrade card on the page reads', async () => {
  await renderPage();
  await reread();
  expect(forgotten()).toEqual(expect.arrayContaining([TARGET, SOURCE]));
  expect(screen.getByText('Proposal number 7')).toBeInTheDocument();
});
