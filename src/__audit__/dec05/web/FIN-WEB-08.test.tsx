/**
 * FIN-WEB-08: the wait after a send is ended by the signals of an older send.
 *
 * After a transaction is sent, the safe page holds every button until the
 * network has processed it: "The buttons wait for the processed signal, so the
 * same action is not sent twice meanwhile" (BRW-07, 21 Oct 2026). The signal
 * is a window event that names the safe and nothing else, and every send fires
 * it several times: when sdk-dapp reports the transaction, and on a clock 7 s
 * and 16 s after it (trackSent in src/helpers/signAndSendTransactions.ts).
 * Should no signal come, a timer of the page lets go after half a minute; it
 * is armed once per send and never cancelled (awaitNetwork in
 * src/pages/Safe/Safe.tsx).
 *
 * None of these is told apart by send. So the 16 s signal of a FIRST send, or
 * its half minute, ends the wait of a SECOND send made since, seconds after
 * that one went out and before the network has processed it. The card just
 * signed offers Sign again, an action just carried out offers Carry it out
 * again, and the propose form is free. The 1 Nov audit suspected the timer and
 * left it unproven.
 *
 * The page and trackSent are the real ones; the wallet and the network are
 * stood in for.
 *
 * Run, from the app folder: npx jest src/__audit__/dec05/web/FIN-WEB-08.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { Address, Transaction } from '@multiversx/sdk-core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { trackSent } from 'helpers/signAndSendTransactions';
import { signAction } from 'multisig/actions';
import {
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

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => true,
  useGetAccount: () => ({
    address: 'erd1u05m7s9u4dthgzzgxd0795kaxpadhj93yv24nydjczw832a66qlsgw5esx',
    nonce: 1
  }),
  // sdk-dapp's tracker. It never reports here: its socket is down, say, and
  // trackSent's own clock is what tells the page.
  TransactionManager: {
    getInstance: () => ({ track: async () => 'session' })
  },
  // trackSent follows what was signed, under the hash of its bytes (FIN-TXB-02).
  TransactionComputer: jest.requireActual('@multiversx/sdk-core')
    .TransactionComputer
}));
// trackSent opens its toast's session itself now: stubbed, as track was
// (FIN-TXB-01, 5 Dec 2026).
jest.mock('helpers/settleTrackedTransactions', () => ({
  ...jest.requireActual('helpers/settleTrackedTransactions'),
  openSettledSession: () => 'session'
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

const overview = {
  address: SAFE,
  egld: 1,
  egldRaw: '1000000000000000000',
  egldPrice: 4,
  worthUsd: 4,
  tokens: [],
  nftCount: 0,
  quorum: 3,
  boardMembers: [ME, SECOND, THIRD],
  proposers: [],
  proposerCount: 0,
  actionCount: 7,
  pendingCount: 2
};
const card = (actionId: number, signers: string[]) => ({
  actionId,
  description: `Send ${actionId} EGLD to a supplier`,
  signerCount: signers.length,
  signers,
  formerSigners: [],
  quorumReached: false
});

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  (readOverview as jest.Mock).mockReset().mockResolvedValue(overview);
  (readPendingActions as jest.Mock)
    .mockReset()
    // As the page opens: nothing signed by the visitor.
    .mockResolvedValueOnce([card(7, []), card(6, [])])
    // Every read after that: the first signature is in, the second not yet.
    .mockResolvedValue([card(7, []), card(6, [ME])]);
  (readHistory as jest.Mock).mockReset().mockResolvedValue([]);
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('BoardMember');
  (readContractInfo as jest.Mock).mockReset().mockResolvedValue({
    ownerAddress: SAFE,
    codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
    exists: true
  });
  // The wallet signs and the network accepts, every time; what follows a send
  // is the app's own: trackSent, for a transaction whose receiver is the safe.
  (signAction as jest.Mock).mockReset().mockImplementation(() =>
    trackSent(
      [
        new Transaction({
          sender: Address.newFromBech32(ME),
          receiver: Address.newFromBech32(SAFE),
          gasLimit: 10_000_000n,
          chainID: 'D',
          nonce: 1n
        })
      ],
      [] as any
    )
  );
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

const seconds = (count: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(count * 1000);
  });
const press = (button: HTMLElement) =>
  act(async () => {
    fireEvent.click(button);
  });
const signButtons = () => screen.getAllByRole('button', { name: 'Sign' });
/** The numbers of the actions the wallet was asked to sign, in order. */
const askedToSign = () =>
  (signAction as jest.Mock).mock.calls.map((call) => call[2]);

const open = async () => {
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByText(/Send 7 EGLD to a supplier/);
  expect(signButtons()).toHaveLength(2);
};

test('control: after a send the buttons wait for its signal, 7 s later on the clock', async () => {
  await open();
  await press(signButtons()[1]);
  expect(askedToSign()).toEqual([6]);

  await seconds(6);
  expect(signButtons()[0]).toBeDisabled();
  await seconds(2);
  // #6 is signed now; #7 can be.
  expect(signButtons()).toHaveLength(1);
  expect(signButtons()[0]).toBeEnabled();
});

test('the 16 s signal of an earlier send does not end the wait of a later one', async () => {
  await open();
  // 0 s: the visitor signs #6. 8 s: its signal has come, #7 can be signed.
  await press(signButtons()[1]);
  await seconds(8);
  expect(signButtons()[0]).toBeEnabled();

  // 12 s: the visitor signs #7, and everything waits for the network again.
  await seconds(4);
  await press(signButtons()[0]);
  expect(askedToSign()).toEqual([6, 7]);
  await seconds(3);
  expect(signButtons()[0]).toBeDisabled();

  // 17 s: the second transaction is 5 s old and no signal of its own is due
  // before 19 s. A press on its card must not reach the wallet again.
  await seconds(2);
  await press(signButtons()[0]);
  expect(askedToSign()).toEqual([6, 7]);
});

test('nor does the half minute of an earlier send', async () => {
  await open();
  // 0 s: the visitor signs #6. 20 s: all its signals have come.
  await press(signButtons()[1]);
  await seconds(20);
  expect(signButtons()[0]).toBeEnabled();

  // 26 s: the visitor signs #7.
  await seconds(6);
  await press(signButtons()[0]);
  expect(askedToSign()).toEqual([6, 7]);
  await seconds(3);
  expect(signButtons()[0]).toBeDisabled();

  // 31 s: the second transaction is 5 s old; its first signal is due at 33 s.
  await seconds(2);
  await press(signButtons()[0]);
  expect(askedToSign()).toEqual([6, 7]);
});
