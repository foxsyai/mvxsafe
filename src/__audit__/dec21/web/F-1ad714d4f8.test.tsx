/**
 * F-1ad714d4f8: the pause against a misplaced press does not cover a card
 * that grows.
 *
 * The cards' buttons wait SETTLE_MS when a place in the list gets another
 * card (FIN-WEB-07), but not when a card already there changes size. A card's
 * checks arrive after its sentence, each card's on its own and add lines to
 * it: every card under it moves down and its own Sign comes alive in the
 * same render. So when the card below has had its checks and can be signed
 * and the one above gets its own, a press aimed at the lower card's buttons
 * can land on the upper card's Sign, live for no time at all.
 *
 * jsdom has no layout: a card grows when its checks bring lines and a card
 * moves when one above it grows.
 *
 * Run, from the app folder: npx jest src/__audit__/dec21/web/F-1ad714d4f8.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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

/** A button of the card that holds this sentence: Sign unless named. */
const signOf = (actionId: number, name = 'Sign') => {
  const sentence = screen.getAllByText(`Proposal number ${actionId}`)[0];
  let box: HTMLElement | null = sentence;
  while (box && !box.querySelector('button')) box = box.parentElement;
  return [...box!.querySelectorAll('button')].find(
    (button) => button.textContent === name
  ) as HTMLButtonElement;
};
const discardOf = (actionId: number) => signOf(actionId, 'Discard');

const settle = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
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

const { readCardChecks: realChecks } = jest.requireActual('multisig/reads');

/** The checks of the cards named wait for the test; the others are the real ones. */
let answerSeven: () => Promise<void>;
let answerSix: () => Promise<void>;
const holdChecksOf = (...held: number[]) => {
  (readCardChecks as jest.Mock)
    .mockReset()
    .mockImplementation((safe: string, action: { actionId: number }) => {
      if (!held.includes(action.actionId)) return realChecks(safe, action);
      return new Promise((resolve) => {
        const answer = async () => {
          const found = await realChecks(safe, action);
          // Two more lines than the card had: it grows.
          resolve({
            ...found,
            checks: [
              ...found.checks,
              { tone: 'warn', text: 'A first line the checks brought.' },
              { tone: 'warn', text: 'A second line the checks brought.' }
            ]
          });
          await settle(0);
        };
        if (action.actionId === 7) answerSeven = answer;
        else answerSix = answer;
      });
    });
};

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
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValue([card(7), card(6)]);
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

test('control: the lower card growing moves nothing under the pointer and holds nothing', async () => {
  holdChecksOf(6);
  await renderPage();
  expect(signOf(7)).toBeEnabled();
  expect(signOf(6)).toBeDisabled();
  await answerSix();
  expect(signOf(6)).toBeEnabled();
  expect(signOf(7)).toBeEnabled();
});

test('the upper card growing over a card that can be signed holds the buttons a moment', async () => {
  holdChecksOf(7);
  await renderPage();
  expect(signOf(6)).toBeEnabled();
  expect(signOf(7)).toBeDisabled();
  await answerSeven();
  expect(screen.getByText('A second line the checks brought.')).toBeVisible();
  // The card below has just moved and the Sign of the one above is new.
  expect(signOf(7)).toBeDisabled();
  expect(signOf(6)).toBeDisabled();
  await settle(1600);
  expect(signOf(7)).toBeEnabled();
  expect(signOf(6)).toBeEnabled();
});

// A card whose checks are still due is not a dead card: its Discard (no
// signature on it) and its Remove my signature are live (review of #53).
test('the upper card growing over a card still being checked holds its live buttons too', async () => {
  (readPendingActions as jest.Mock).mockResolvedValue([
    card(7),
    { ...card(6), signerCount: 0, signers: [] }
  ]);
  holdChecksOf(7, 6);
  await renderPage();
  expect(signOf(7)).toBeDisabled();
  expect(signOf(6)).toBeDisabled();
  expect(discardOf(6)).toBeEnabled();
  await answerSeven();
  expect(screen.getByText('A second line the checks brought.')).toBeVisible();
  // The card below has just moved and the Sign of the one above is new.
  expect(signOf(7)).toBeDisabled();
  expect(discardOf(6)).toBeDisabled();
  await settle(1600);
  expect(signOf(7)).toBeEnabled();
  expect(discardOf(6)).toBeEnabled();
});

// A proposer has Discard too and Carry it out on a card with its quorum: the
// same misplaced press, on the role the board member's case left out (second
// review of #53).
test('for a proposer the upper card growing holds its Carry it out and the Discard below', async () => {
  (readUserRole as jest.Mock).mockResolvedValue('Proposer');
  (readPendingActions as jest.Mock).mockResolvedValue([
    {
      ...card(7),
      signerCount: 2,
      signers: [SECOND, THIRD],
      quorumReached: true
    },
    { ...card(6), signerCount: 0, signers: [] }
  ]);
  holdChecksOf(7, 6);
  await renderPage();
  expect(signOf(7, 'Carry it out')).toBeDisabled();
  expect(discardOf(6)).toBeEnabled();
  await answerSeven();
  expect(screen.getByText('A second line the checks brought.')).toBeVisible();
  // The card below has just moved and the Carry it out above is new.
  expect(signOf(7, 'Carry it out')).toBeDisabled();
  expect(discardOf(6)).toBeDisabled();
  await settle(1600);
  expect(signOf(7, 'Carry it out')).toBeEnabled();
  expect(discardOf(6)).toBeEnabled();
});
