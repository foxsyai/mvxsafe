// When the cards change places, a press aimed at one card must not land on the
// one that took its place (audit FIN-WEB-07, 5 Dec 2026): the cards' buttons
// wait a moment-and-a-half. A second change during that moment starts it
// again, and the card asked for by its number is one of the places.
import '../../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  readActionByNumber,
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
  readActionByNumber: jest.fn()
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

/** The Sign button of the card that holds this sentence. */
const signOf = (actionId: number) => {
  const sentence = screen.getAllByText(`Proposal number ${actionId}`)[0];
  let box: HTMLElement | null = sentence;
  while (box && !box.querySelector('button')) box = box.parentElement;
  return [...box!.querySelectorAll('button')].find(
    (button) => button.textContent === 'Sign'
  ) as HTMLButtonElement;
};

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
  (readActionByNumber as jest.Mock).mockReset();
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

test('the buttons wait a moment after a new card takes a place, then come back', async () => {
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValueOnce([card(7), card(6)])
    .mockResolvedValue([card(8), card(7), card(6)]);
  await renderPage();
  expect(signOf(7)).toBeEnabled();

  await reread();
  expect(signOf(8)).toBeDisabled();
  expect(signOf(7)).toBeDisabled();
  await settle(1400);
  expect(signOf(8)).toBeDisabled();
  await settle(200);
  expect(signOf(8)).toBeEnabled();
  expect(signOf(7)).toBeEnabled();
});

test('a read that changes no place holds nothing', async () => {
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValue([card(7), card(6)]);
  await renderPage();
  await reread();
  expect(signOf(7)).toBeEnabled();
  expect(signOf(6)).toBeEnabled();
});

test('a second change during the wait starts it again: the first one does not end it', async () => {
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValueOnce([card(7), card(6)])
    .mockResolvedValueOnce([card(8), card(7), card(6)])
    .mockResolvedValue([card(9), card(8), card(7), card(6)]);
  await renderPage();

  await reread();
  expect(signOf(8)).toBeDisabled();
  await settle(1000);
  await reread();
  expect(signOf(9)).toBeDisabled();
  // The first wait would have ended here.
  await settle(600);
  expect(signOf(9)).toBeDisabled();
  await settle(1000);
  expect(signOf(9)).toBeEnabled();
});

test('the card asked for by its number going away moves the list up: the buttons wait', async () => {
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValue([card(7), card(6)]);
  (readActionByNumber as jest.Mock)
    .mockResolvedValueOnce({ status: 'card', card: card(5) })
    .mockResolvedValue({ status: 'finished' });
  await renderPage();

  fireEvent.change(screen.getByLabelText('Go to action number'), {
    target: { value: '5' }
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
  });
  await settle(0);
  expect(screen.getByText('The action you asked for:')).toBeInTheDocument();
  await settle(2000);
  expect(signOf(7)).toBeEnabled();

  // Carried out meanwhile: the next read finds nothing under #5.
  await reread();
  expect(screen.queryByText('The action you asked for:')).toBeNull();
  expect(signOf(7)).toBeDisabled();
  await settle(1600);
  expect(signOf(7)).toBeEnabled();
});
