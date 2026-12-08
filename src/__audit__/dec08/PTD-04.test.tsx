// PTD-04: the tick for tranches in the past survives a change of token. Given
// while the form said "Claimable as soon as it is created: 4 TSAFED-e52b18",
// it still stands, and Propose is one press away, after the token is switched
// and the form says "4 WEGLD-a28c59" (review of PR #47, past tranche dates,
// 8 Dec 2026).
//
// The form ties the tick to a key of what vests at creation (pastKeyOf in
// VestingForm.tsx): each beneficiary, its number of tranches in the past and
// their amount in base units. The token is not in it. A token with other
// decimals changes the base units, so the tick is asked for again; a token
// with the same decimals, which most have, leaves the key as it was. The
// figure the proposer confirmed was an amount OF A TOKEN: the same number of
// another token is another value leaving the safe at once.
//
// Expected: whatever changes what the form says can be claimed at creation,
// the token included, unticks the box, and Propose waits for a new tick.
//
// The fix it calls for: put the token (identifier and decimals) in the key the
// tick is tied to.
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
  readVestingFacts: jest.fn(async () => mockFacts.current),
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
const FIRST = 'TSAFED-e52b18';
const SAME_DECIMALS = 'WEGLD-a28c59';
const OTHER_DECIMALS = 'USDC-350c4e';
const held = (identifier: string, decimals: number) => ({
  identifier,
  ticker: identifier.split('-')[0],
  name: identifier.split('-')[0],
  balance: (1000n * 10n ** BigInt(decimals)).toString(),
  decimals,
  amount: 1000
});
const tokens = [
  held(FIRST, 18),
  held(SAME_DECIMALS, 18),
  held(OTHER_DECIMALS, 6)
];
const mockFacts: { current: VestingFacts } = {
  current: {
    codeHash: V4,
    creationPaused: false,
    claimKeyIssued: true,
    cancelKeyIssued: true,
    fee: 0n,
    tokenFeeBps: 0,
    safePayableBySc: true,
    safeBalance: 1000n * UNIT,
    safeEgld: UNIT
  }
};

const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
/** A day as the rows take it: midnight UTC, `offset` days from today's. */
const day = (offset: number) =>
  new Date((today + offset * DAY) * 1000).toISOString().slice(0, 10);
const pastRows = [`${ALICE}, ${day(-30)}, 4`, `${ALICE}, ${day(200)}, 6`].join(
  '\n'
);

const tick = () => screen.getByLabelText(/Some tranches are in the past/);
const propose = () => screen.getByRole('button', { name: 'Propose' });
/** The form with a tranche in the past, ticked while it showed the first token. */
const renderTicked = async () => {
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
  expect(
    screen.getByText(
      `Claimable as soon as it is created: 4 ${FIRST} (1 tranche)`
    )
  ).toBeInTheDocument();
  fireEvent.click(tick());
  expect(tick()).toBeChecked();
  expect(propose()).toBeEnabled();
};
const chooseToken = async (identifier: string) => {
  fireEvent.change(screen.getByLabelText(/^Token/, { selector: 'select' }), {
    target: { value: identifier }
  });
  // The form reads mvxvest and the safe again for the new token.
  await act(async () => undefined);
};

beforeEach(() => jest.clearAllMocks());

describe('PTD-04: a tick given for one token does not stand for another', () => {
  it('control: a token with other decimals already unticks it', async () => {
    await renderTicked();
    await chooseToken(OTHER_DECIMALS);
    expect(
      screen.getByText(
        `Claimable as soon as it is created: 4 ${OTHER_DECIMALS} (1 tranche)`
      )
    ).toBeInTheDocument();
    expect(tick()).not.toBeChecked();
    expect(propose()).toBeDisabled();
  });

  it('a token with the same decimals unticks it too', async () => {
    await renderTicked();
    await chooseToken(SAME_DECIMALS);
    // What the form now says can be claimed at once is another token's.
    expect(
      screen.getByText(
        `Claimable as soon as it is created: 4 ${SAME_DECIMALS} (1 tranche)`
      )
    ).toBeInTheDocument();
    expect(tick()).not.toBeChecked();
    expect(propose()).toBeDisabled();
  });

  it('and nothing is proposed for the other token on the old tick', async () => {
    await renderTicked();
    await chooseToken(SAME_DECIMALS);
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(proposeVestings).not.toHaveBeenCalled();
  });
});
