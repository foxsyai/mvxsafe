/**
 * FIN-WEB-07: a read the visitor did not ask for moves the cards under live
 * buttons, so a press aimed at one action signs another.
 *
 * The pending list is ordered newest first (and, when the contract returns it
 * whole, signed first): since the 1 Nov audit a new action goes to the TOP.
 * The page reads the list again by itself: when sdk-dapp reports a transaction
 * of this tab processed, 7 s and 16 s after it on a clock, 30 s after it in
 * any case, and right after a wallet prompt that was refused. Only the first
 * of these is sure to find the buttons held. For the others the buttons are
 * live, the new list replaces the old one in one render, and every card under
 * a newcomer moves down one place.
 *
 * A card's own checks hold its Sign until they have been read. A change of the
 * quorum or of the board has none that needs the network, so such a newcomer
 * is live in the same instant.
 *
 * So: a signer has signed one action and goes on to the next, the first card.
 * Another board member has meanwhile proposed "Change the quorum to 1" (which
 * carries the proposer's own signature). The page's own re-read lands, and the
 * place under the pointer is now the newcomer's Sign. The press goes straight
 * to the wallet, which shows "sign@08": no sentence, a number in hex. On a
 * 2-of-3 board that is the quorum, and after it one member alone can empty
 * the safe.
 *
 * jsdom has no layout: "the same place" is the same position in the list (the
 * cards are one column, `space-y-3`, and one-line actions are equally tall).
 *
 * Run, from the app folder: npx jest src/__audit__/dec05/web/FIN-WEB-07.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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
const CLERK = 'erd1cus9zpgyg8ztpvr48j8w8lqack3u7gtlnxlum22cdl0k0vfwm3eq54npug';
const AUDITOR =
  'erd1ydw9sph9z0cxggqtvwr59y27g5uw7atvdg03pec3tyyj9uafaujqsx035a';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => true,
  useGetAccount: () => ({
    address: 'erd1u05m7s9u4dthgzzgxd0795kaxpadhj93yv24nydjczw832a66qlsgw5esx',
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
// The cards' checks are the real ones (readCardChecks): for these kinds of
// action they ask the network nothing.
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
  egld: 9000,
  egldRaw: '9000000000000000000000',
  egldPrice: 4,
  worthUsd: 36000,
  tokens: [],
  nftCount: 0,
  quorum: 2,
  boardMembers: [ME, SECOND, THIRD],
  proposers: [],
  proposerCount: 0,
  actionCount: 8,
  pendingCount: 2
};

/** A card as the page's read lists it: its checks still due. */
const listed = (
  actionId: number,
  description: string,
  data: { name: string; fields: unknown[] },
  signers: string[]
) => ({
  actionId,
  name: data.name,
  description,
  checksDue: true,
  data,
  signerCount: signers.length,
  signers,
  formerSigners: [],
  quorumReached: signers.length >= 2
});

/** Two actions the board agreed on, each proposed and signed by the second member. */
const first = (signers = [SECOND]) =>
  listed(
    6,
    'Add the auditor as a proposer',
    { name: 'AddProposer', fields: [AUDITOR] },
    signers
  );
const next = listed(
  7,
  'Add the clerk as a proposer',
  { name: 'AddProposer', fields: [CLERK] },
  [SECOND]
);
/** Proposed a moment ago by the third member, who signed it by proposing. */
const newcomer = listed(
  8,
  'Change the quorum to 1',
  { name: 'ChangeQuorum', fields: [1] },
  [THIRD]
);

/** The network's answer to the page's own re-read, given when the test says. */
let answerReread: (list: unknown[]) => void;

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  (readOverview as jest.Mock).mockReset().mockResolvedValue(overview);
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValueOnce([next, first()])
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerReread = resolve;
        })
    );
  (readHistory as jest.Mock).mockReset().mockResolvedValue([]);
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('BoardMember');
  (readContractInfo as jest.Mock).mockReset().mockResolvedValue({
    ownerAddress: SAFE,
    codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
    exists: true
  });
  // The first signature is signed and sent; later prompts stay open.
  (signAction as jest.Mock)
    .mockReset()
    .mockResolvedValueOnce('session')
    .mockImplementation(() => new Promise(() => undefined));
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

const signButtons = () => screen.getAllByRole('button', { name: 'Sign' });
/** The numbers of the actions the wallet was asked to sign, in order. */
const askedToSign = () =>
  (signAction as jest.Mock).mock.calls.map((call) => call[2]);

/**
 * The visitor signs #6, the lower card. Half a minute later the page lets the
 * buttons go and reads everything again, as it does after every transaction.
 * The visitor goes on to the first card, #7; the read lands with `answer`, and
 * the press comes where the pointer already was.
 */
const signOneThenPressTheFirst = async (answer: unknown[]) => {
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByText(/Add the clerk as a proposer/);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(signButtons()).toHaveLength(2);
  await act(async () => {
    fireEvent.click(signButtons()[1]);
  });
  expect(askedToSign()).toEqual([6]);
  // Sent: everything waits for the network.
  expect(signButtons()[0]).toBeDisabled();

  await act(async () => {
    await jest.advanceTimersByTimeAsync(30_000);
  });
  // The page's own re-read is on its way; the list is the one from before,
  // and its first card, #7, can be signed.
  expect(readPendingActions).toHaveBeenCalledTimes(2);
  expect(signButtons()[0]).toBeEnabled();

  await act(async () => {
    answerReread(answer);
  });
  await act(async () => {
    fireEvent.click(signButtons()[0]);
  });
};

test("control: a re-read that brings only the visitor's own signature leaves the press on #7", async () => {
  await signOneThenPressTheFirst([next, first([SECOND, ME])]);
  expect(askedToSign()).toEqual([6, 7]);
});

test('a re-read that puts a new action in that place does not turn the press into its signature', async () => {
  await signOneThenPressTheFirst([newcomer, next, first([SECOND, ME])]);
  expect(screen.getByText(/Change the quorum to 1/)).toBeVisible();
  // Held for a moment, or #7 still: never the newcomer, which had been on the
  // page for no time at all when the press came.
  expect(askedToSign()).not.toContain(8);
});
