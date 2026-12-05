/**
 * FIN-WEB-02: back on the list, a contract that is not the multisig has lost
 * its red line.
 *
 * Since SGN-01 and RED-01 (1 Nov 2026) a contract running other code is held
 * on its own page and carries the same red line on its card in the list, "the
 * same line as the safe's own page, before anyone funds it". The list keeps
 * the cards of the last visit in sessionStorage, to show something at once on
 * the way back, and what it reads back from there (cachedBalances in
 * src/pages/Safes/Safes.tsx) keeps the balances, the quorum and the board
 * size, and drops `identity`. So every time the visitor comes back to the
 * list in the same tab (from a safe's page, after a reload), the contract is
 * shown as an ordinary "2 of 3" with its balance and no warning, until its
 * card has been read again: seconds on a good day, behind every safe ahead of
 * it in a long list, and for as long as the API refuses that read.
 *
 * The cached card in every case is the one the page itself wrote.
 *
 * Run, from the app folder: npx jest src/__audit__/dec05/web/FIN-WEB-02.test.tsx
 */
import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  IDENTITY_LINE,
  readCard,
  readUserRole,
  SafeCard
} from 'multisig/reads';
import { Safes } from 'pages/Safes/Safes';

const SAFE = 'erd1qqqqqqqqqqqqqpgq4a8ursp5sf376rpqecz89p56pzjh9cv76qlsljglrq';

jest.mock('lib', () => ({
  useGetIsLoggedIn: () => false,
  useGetAccount: () => ({ address: '', nonce: 0 })
}));
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readCard: jest.fn(),
  readUserRole: jest.fn()
}));

/** A contract whose views answer like a 2 of 3 multisig. */
const cardOf = (identity: SafeCard['identity']): SafeCard => ({
  address: SAFE,
  tokens: [],
  egld: 12.5,
  quorum: 2,
  worthUsd: 0,
  boardSize: 3,
  pendingCount: 0,
  actionCount: 4,
  viewer: '',
  needsViewer: 0,
  readyCount: 0,
  identity
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(
    'mvxsafe.savedSafes',
    JSON.stringify([{ name: 'Treasury', address: SAFE }])
  );
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('None');
  (readCard as jest.Mock).mockReset();
});

const open = () =>
  render(
    <MemoryRouter>
      <Safes />
    </MemoryRouter>
  );

/** The list is opened, the card is read and shown, and the visitor leaves. */
const firstVisit = async (identity: SafeCard['identity']) => {
  (readCard as jest.Mock).mockResolvedValue(cardOf(identity));
  const list = open();
  await screen.findByText('2 of 3');
  if (identity === 'other') {
    expect(screen.getByText(IDENTITY_LINE.other)).toBeInTheDocument();
  }
  // What the page keeps for the way back.
  expect(window.sessionStorage.getItem('mvxsafe.cards')).toContain(SAFE);
  list.unmount();
};

/** What the card says right now. */
const card = () => ({
  signaturesNeeded: screen.queryByText('2 of 3') ? '2 of 3' : 'waiting',
  redLine: screen.queryByText(IDENTITY_LINE.other) !== null
});
/** A multisig in good standing: its numbers, and no red line. */
const GENUINE = { signaturesNeeded: '2 of 3', redLine: false };

test('control: read fresh, a contract running other code carries the red line', async () => {
  (readCard as jest.Mock).mockResolvedValue(cardOf('other'));
  open();
  expect(await screen.findByText(IDENTITY_LINE.other)).toBeInTheDocument();
  expect(screen.getByText('2 of 3')).toBeInTheDocument();
});

test('control: the multisig mvxsafe knows comes back from the cache at once, with no line', async () => {
  await firstVisit('known');
  (readCard as jest.Mock).mockReturnValue(new Promise(() => undefined));
  open();
  expect(screen.getByText('2 of 3')).toBeInTheDocument();
  expect(screen.getByText('12.50')).toBeInTheDocument();
  expect(screen.queryByText(IDENTITY_LINE.other)).toBeNull();
});

test('back on the list while its card is being read again, the contract is not shown as a multisig in good standing', async () => {
  await firstVisit('other');
  // The read is under way: behind the other safes, or simply slow.
  (readCard as jest.Mock).mockReturnValue(new Promise(() => undefined));
  open();
  // Either the red line is back with the numbers, or the numbers wait.
  expect(card()).not.toEqual(GENUINE);
});

test('nor for as long as the API refuses that read', async () => {
  await firstVisit('other');
  (readCard as jest.Mock).mockRejectedValue(new Error('429'));
  open();
  expect(
    await screen.findByText('Not read yet, trying again...')
  ).toBeInTheDocument();
  expect(card()).not.toEqual(GENUINE);
});
