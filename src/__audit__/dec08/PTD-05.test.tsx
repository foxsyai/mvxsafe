// PTD-05: a tranche date that passes after Propose is pressed, while the form
// reads mvxvest and the safe again, is proposed on the old tick. The form
// checks "has a date passed since this was shown?" once, before that read; the
// builder then takes the batch on a plain yes (`pastConfirmed: true`) that no
// longer says which tranches it was given for (review of PR #47, past tranche
// dates, 8 Dec 2026).
//
// VestingForm.tsx, submit: the tick is compared with the tranches in the past
// at the moment of the press, then `await readVestingFacts(...)` (the paced
// queue, with its retries), then proposeVestings, which reads the signer's
// nonce from the network before buildProposeVestings looks at the clock again.
// vestingProblem there only asks whether SOMETHING in the past was ticked. So
// a tick given for one tranche, "4 claimable as soon as it is created",
// proposes a batch in which two have passed and 10 is, and the form clears
// itself as after any proposal.
//
// The window is the length of those reads, so it takes a press within seconds
// of a tranche's own second. A proposal sent just before a date and signed
// after it ends the same way, and the card says what has passed when it is
// read; this is the proposer's tick standing for more than it was given for.
//
// Expected: the batch is built only if what is in the past at that moment is
// exactly what was ticked. Otherwise nothing is proposed and the tick is asked
// for again.
//
// The fix it calls for: hand the builder what was ticked (per vesting, the
// number of tranches and the amount) instead of a yes, and have vestingProblem
// compare it with what is in the past when it builds; and in the form, compare
// again after the read, not only before it.
jest.mock(
  'multisig/network',
  () => require('../../multisig/tests/contractsMock').contractsNetworkMock
);
// Everything real except the wallet: the builder runs as it ships, on the
// input the form hands it, and what it built is kept instead of being sent.
jest.mock('multisig/actions', () => ({
  proposeVestings: jest.fn(async (signer: any, safe: string, input: any) => {
    const { buildProposeVestings } = jest.requireActual('multisig/vesting');
    mockBuilt.push(
      await buildProposeVestings(
        { chainId: 'D', sender: signer.address, nonce: signer.nonce, safe },
        input
      )
    );
    return 'session';
  }),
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
const mockBuilt: unknown[] = [];
const mockRead: { answer: () => Promise<VestingFacts> } = {
  answer: async () => facts
};

// Three tranches: one a month back, one at SECOND, one much later.
const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
const SECOND = today + 2 * DAY;
const day = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 10);
const threeRows = [
  `${ALICE}, ${day(today - 30 * DAY)}, 4`,
  `${ALICE}, ${day(SECOND)}, 6`,
  `${ALICE}, ${day(today + 300 * DAY)}, 5`
].join('\n');

const tick = () => screen.getByLabelText(/Some tranches are in the past/);
const propose = () => screen.getByRole('button', { name: 'Propose' });

/** The form, ten seconds before the second tranche, ticked for the first. */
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
    { target: { value: threeRows } }
  );
  expect(
    screen.getByText(
      `Claimable as soon as it is created: 4 ${TOKEN} (1 tranche)`
    )
  ).toBeInTheDocument();
  fireEvent.click(tick());
  expect(tick()).toBeChecked();
  expect(propose()).toBeEnabled();
};

let clock: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockBuilt.length = 0;
  mockRead.answer = async () => facts;
  clock = jest.spyOn(Date, 'now').mockReturnValue((SECOND - 10) * 1000);
});
afterEach(() => clock.mockRestore());

describe('PTD-05: a tranche date that passes while Propose reads the chain again', () => {
  it('control: with no date passing, the ticked batch is built', async () => {
    await renderTicked();
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(mockBuilt).toHaveLength(1);
  });

  it('control: a date that passed before the press is caught, and the tick asked for again', async () => {
    await renderTicked();
    clock.mockReturnValue((SECOND + 10) * 1000);
    await act(async () => {
      fireEvent.click(propose());
    });
    expect(mockBuilt).toHaveLength(0);
    expect(
      screen.getByText(/A tranche date has passed since this was shown/)
    ).toBeInTheDocument();
    expect(tick()).not.toBeChecked();
  });

  it('a date that passes during the read is not proposed on the tick given for fewer tranches', async () => {
    await renderTicked();
    // Propose is pressed ten seconds before the second tranche; the answer
    // about mvxvest and the safe comes back ten seconds after it.
    mockRead.answer = async () => {
      clock.mockReturnValue((SECOND + 10) * 1000);
      return facts;
    };
    await act(async () => {
      fireEvent.click(propose());
    });
    // Ticked for 4 (one tranche); by now 10 (two tranches) vests at creation.
    expect(mockBuilt).toHaveLength(0);
    expect(
      screen.getByText(
        `Claimable as soon as it is created: 10 ${TOKEN} (2 tranches)`
      )
    ).toBeInTheDocument();
    expect(tick()).not.toBeChecked();
  });
});
