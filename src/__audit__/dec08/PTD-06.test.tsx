// PTD-06: the tick for tranches in the past is offered, and taken, before the
// form has shown what it stands for. While mvxvest and the safe are still being
// read, or could not be read, the form shows no vesting and no amount, only
// the box: "Some tranches are in the past. They can be claimed as soon as the
// vesting is created." A tick given then stands once the amounts appear, and
// Propose is live at that same moment (review of PR #47, past tranche dates,
// 8 Dec 2026).
//
// The list with "Claimable as soon as it is created: X (n tranches)" is drawn
// only when the facts have been read (VestingForm.tsx: `entries.length > 0 &&
// facts && payment`); the box is drawn whenever a tranche is in the past
// (`pastKey !== ''`). The change set out to show the amounts and ask for the
// tick on them: the tick is the proposer's word that these amounts leave at
// once.
//
// Expected: a tick can only be given for amounts the form is showing. Either
// the box is not offered before them, or a tick given before them does not
// stand.
//
// The fix it calls for: draw the box only together with the list (the same
// condition), or tie the tick to the list having been shown.
jest.mock(
  'multisig/network',
  () => require('../../multisig/tests/contractsMock').contractsNetworkMock
);
jest.mock('multisig/actions', () => ({
  proposeVestings: jest.fn(async () => 'session'),
  proposeCancelVesting: jest.fn(async () => 'session')
}));
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(() => mockRead.answer()),
  readHeldCancelKeys: jest.fn(async () => [])
}));

import '../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { VestingForm } from 'components/Propose/VestingForm';
import { proposeVestings } from 'multisig/actions';
import { VestingFacts } from 'multisig/vesting';
import { ALICE, SAFE } from '../display/fixtures';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'TSAFED-e52b18';
const tokens = [
  {
    identifier: TOKEN,
    ticker: 'TSAFED',
    name: 'TSAFED',
    balance: (1000n * UNIT).toString(),
    decimals: 18,
    amount: 1000
  }
];
const facts: VestingFacts = {
  codeHash: V4,
  creationPaused: false,
  claimKeyIssued: true,
  cancelKeyIssued: true,
  fee: 0n,
  tokenFeeBps: 0,
  safePayableBySc: true,
  safeBalance: 1000n * UNIT,
  safeEgld: UNIT
};
const mockRead: { answer: () => Promise<VestingFacts> } = {
  answer: async () => facts
};

const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
const day = (offset: number) =>
  new Date((today + offset * DAY) * 1000).toISOString().slice(0, 10);
const pastRows = [`${ALICE}, ${day(-30)}, 4`, `${ALICE}, ${day(200)}, 6`].join(
  '\n'
);
const SHARE = `Claimable as soon as it is created: 4 ${TOKEN} (1 tranche)`;

const renderWithRows = async () => {
  render(
    <VestingForm
      safe={SAFE}
      signer={{ address: ALICE, nonce: 1 }}
      tokens={tokens}
      onProposed={() => undefined}
    />
  );
  await act(async () => undefined);
  fireEvent.change(
    screen.getByLabelText(/Tranches, one a line/, { selector: 'textarea' }),
    { target: { value: pastRows } }
  );
};
const box = () =>
  screen.queryByLabelText(
    /Some tranches are in the past/
  ) as HTMLInputElement | null;
const propose = () => screen.getByRole('button', { name: 'Propose' });

beforeEach(() => {
  jest.clearAllMocks();
  mockRead.answer = async () => facts;
});

describe('PTD-06: no tick before the amounts it stands for are shown', () => {
  it('control: once mvxvest is read the amounts are shown, and the tick given on them opens Propose', async () => {
    await renderWithRows();
    expect(screen.getByText(SHARE)).toBeInTheDocument();
    expect(box()).not.toBeChecked();
    expect(propose()).toBeDisabled();
    fireEvent.click(box()!);
    expect(propose()).toBeEnabled();
  });

  it('a tick given while mvxvest is still being read does not stand when the amounts appear', async () => {
    let arrive: (found: VestingFacts) => void = () => undefined;
    mockRead.answer = () =>
      new Promise<VestingFacts>((resolve) => {
        arrive = resolve;
      });
    await renderWithRows();
    // Nothing of what vests at creation is on the page yet.
    expect(screen.queryByText(SHARE)).toBeNull();
    expect(screen.queryByText(/Claimable as soon as it is created/)).toBeNull();
    // The proposer ticks whatever box the form offers at this point.
    const early = box();
    if (early) fireEvent.click(early);

    await act(async () => {
      arrive(facts);
    });
    // Now the form says what can be claimed at once, for the first time.
    expect(screen.getByText(SHARE)).toBeInTheDocument();
    expect(box()).not.toBeChecked();
    expect(propose()).toBeDisabled();
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(proposeVestings).not.toHaveBeenCalled();
  });

  it('nor is the box there to tick when mvxvest could not be read at all', async () => {
    mockRead.answer = async () => {
      throw new Error('the API answered 503');
    };
    await renderWithRows();
    expect(
      screen.getByText(/mvxvest could not be read just now/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Claimable as soon as it is created/)).toBeNull();
    // With no amounts on the page, there is nothing a tick could stand for.
    const early = box();
    if (early) fireEvent.click(early);
    expect(box()?.checked ?? false).toBe(false);
  });
});
