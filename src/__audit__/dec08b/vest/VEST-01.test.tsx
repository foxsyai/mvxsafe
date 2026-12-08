// VEST-01: one proposal built by hand takes the whole page of a safe down, for
// every visitor, for as long as it is pending. A "create vestings" action
// that dates a tranche further ahead than a JavaScript Date can show (any
// second above 8,640,000,000,000, the year 275,760) is read back exactly, its
// checks are run and answered, and then the card's list formats that date with
// toISOString, which throws "Invalid time value" while the page is drawn.
// Nothing catches it: the page has no boundary, so React takes everything off
// the screen (audit of 8 Dec 2026, past tranche dates).
//
// Who: anyone who may propose on the safe, a proposer or one board member.
// mvxvest would refuse the batch (its schedule does not end at its last
// tranche), so it costs the attacker one proposal and moves nothing. What it
// does is on the page: no card of any pending action, no Sign, no Carry it
// out, no Propose, and no Discard to clear the one action that does it. The
// board can only get rid of it with another tool.
//
// Where: components/Pending/VestingDetails.tsx, `when` in ScheduleLines (each
// tranche date; the cliff's date; start, cliff and end of a linear or stepped
// schedule). entryIssues (multisig/vesting.js) formats dates the same way, but
// there the throw is caught and the card says its checks could not be run.
// This batch goes round it: entryIssues never formats the far tranche when the
// schedule ends somewhere else, or when a later tranche breaks the order (it
// returns at the first refusal). The list in VestingDetails has been there
// since vestings from a safe shipped; the cliff line added with past tranche
// dates is one more place.
//
// Expected: a date the page cannot write is said for what it is, in red, like
// everything else mvxvest refuses, and the page stays up: the other pending
// actions can be read and signed, and the action can be discarded.
//
// The fix it calls for: make the three `when` helpers total (a second beyond
// what a Date holds is written as the number, and said to be out of range),
// treat such a second as refused in entryIssues before anything formats it,
// and give each card a boundary of its own so that one card that cannot be
// drawn says so, holds Sign and Carry it out, and keeps Discard.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);
jest.mock('lib', () => require('../../display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  ...require('../../display/mocks').actionsMock,
  proposeVestings: jest.fn(),
  proposeCancelVesting: jest.fn(),
  handOverSafe: jest.fn()
}));
// mvxvest and the safe as they answer when all is well; the action itself is
// decoded from the bytes the safe returns and its checks run as shipped.
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => mockFacts),
  readVestingOfCancelKey: jest.fn(async () => null),
  readHeldCancelKeys: jest.fn(async () => [])
}));

import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { topEncode } from 'multisig/legacyCalls';
import {
  encodeCreateBatchArgs,
  entryTotal,
  mvxvestFor,
  NewVesting,
  VestingFacts
} from 'multisig/vesting';
import { Safe } from 'pages/Safe/Safe';
import { ALICE, BOB, CAROL, SAFE, useChain } from '../../display/fixtures';
import { connectAs } from '../../display/mocks';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'WEGLD-a28c59';
const pin = mvxvestFor('devnet')!;
const NOW = Math.floor(Date.now() / 1000);
// The last second a JavaScript Date can hold, and the first it cannot.
const LAST_DATE = 8_640_000_000_000;
const mockFacts: VestingFacts = {
  codeHash: V4,
  creationPaused: false,
  claimKeyIssued: true,
  cancelKeyIssued: true,
  claimKeyCollection: pin.claimKey,
  cancelKeyCollection: pin.cancelKey,
  fee: 0n,
  tokenFeeBps: 0,
  safePayableBySc: true,
  safeBalance: 1000n * UNIT,
  safeEgld: UNIT
};

/**
 * Built by hand: 4 of 10 in a day, 6 at `far`, and a schedule that ends two
 * days from now. mvxvest refuses it (the last tranche is not at the end), as
 * the card says in red whenever it can be drawn.
 */
const batchEndingBefore = (far: number): NewVesting[] => [
  {
    beneficiary: CAROL,
    total: 10n * UNIT,
    schedule: {
      start: NOW + DAY,
      cliff: NOW + DAY,
      cliffAmount: 0n,
      end: NOW + 2 * DAY,
      curve: {
        kind: 'tranches',
        tranches: [
          { time: NOW + DAY, amount: 4n * UNIT },
          { time: far, amount: 6n * UNIT }
        ]
      }
    }
  }
];

/** The same, with the far tranche in the middle: the order is what mvxvest refuses. */
const batchOutOfOrder = (far: number): NewVesting[] => [
  {
    beneficiary: CAROL,
    total: 10n * UNIT,
    schedule: {
      start: NOW + DAY,
      cliff: NOW + DAY,
      cliffAmount: 0n,
      end: NOW + 3 * DAY,
      curve: {
        kind: 'tranches',
        tranches: [
          { time: NOW + DAY, amount: 4n * UNIT },
          { time: far, amount: 3n * UNIT },
          { time: NOW + 3 * DAY, amount: 3n * UNIT }
        ]
      }
    }
  }
];

/** Built by hand: a linear schedule whose end is 1e18, which no Date holds. */
const linearEndingAt = (end: number): NewVesting[] => [
  {
    beneficiary: CAROL,
    total: 10n * UNIT,
    schedule: {
      start: NOW + DAY,
      cliff: NOW + DAY,
      cliffAmount: 0n,
      end,
      curve: { kind: 'linear' }
    }
  }
];

/** The batch as the safe stores it: its own token transfer, then createBatch. */
const vestingAction = (entries: NewVesting[]) => ({
  kind: 'SendAsyncCall' as const,
  to: pin.address,
  endpoint: 'ESDTTransfer',
  args: [
    TOKEN,
    topEncode(entries.reduce((sum, entry) => sum + entryTotal(entry), 0n)),
    'createBatch',
    ...encodeCreateBatchArgs({ cancelable: true, label: 'Grants', entries })
  ]
});

const PAYMENT = /Send 1 EGLD to/;
// The batch's card is looked for by its number, whatever a fix makes it say.
const BATCH = '#6';
const VESTING = /Create 1 cancelable vesting of 10 WEGLD-a28c59 in all/;

/** What went wrong while the page was drawn, should anything. */
const thrown: string[] = [];
const settle = async (ms: number) => {
  try {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  } catch (error) {
    thrown.push(String(error));
  }
};

/**
 * The safe's page with two pending actions, read from the bytes the contract
 * returns: #5, a payment one board member has signed, and #6, the batch.
 */
const open = async (entries: NewVesting[]) => {
  useChain({
    quorum: 2,
    board: [ALICE, BOB, CAROL],
    roles: { [BOB]: 2 },
    pending: [
      {
        id: 5,
        action: { kind: 'SendTransferExecute', to: ALICE, egld: UNIT },
        signers: [ALICE]
      },
      { id: 6, action: vestingAction(entries), signers: [] }
    ]
  });
  try {
    render(
      <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
        <Routes>
          <Route path='/safe/:address' element={<Safe />} />
        </Routes>
      </MemoryRouter>
    );
  } catch (error) {
    thrown.push(String(error));
  }
  // The list, each card's checks, then the moment the buttons wait.
  for (let round = 0; round < 6; round++) await settle(1000);
};

/** A button of the card that holds this text, or undefined when it is not there. */
const buttonOf = (held: RegExp | string, name: string) => {
  let box: HTMLElement | null = screen.queryAllByText(held)[0] ?? null;
  while (box && !box.querySelector('button')) box = box.parentElement;
  return [...(box?.querySelectorAll('button') ?? [])].find(
    (candidate) => candidate.textContent === name
  ) as HTMLButtonElement | undefined;
};

/**
 * What a board member has on the page with these two actions pending: the
 * payment to read and sign, the batch listed and ready to be discarded (it
 * carries no signature), and nothing thrown while the page was drawn.
 */
const page = () => ({
  thrown,
  paymentListed: screen.queryAllByText(PAYMENT).length > 0,
  paymentCanBeSigned: buttonOf(PAYMENT, 'Sign')?.disabled === false,
  batchListed: screen.queryAllByText(BATCH).length > 0,
  batchCanBeDiscarded: buttonOf(BATCH, 'Discard')?.disabled === false
});
const UP = {
  thrown: [],
  paymentListed: true,
  paymentCanBeSigned: true,
  batchListed: true,
  batchCanBeDiscarded: true
};

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  thrown.length = 0;
  connectAs(BOB);
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

describe('VEST-01: a tranche dated beyond what a Date can show', () => {
  it('control: the same hand-built batch with the last date a Date holds leaves the page up, the card red', async () => {
    await open(batchEndingBefore(LAST_DATE));
    expect(page()).toEqual(UP);
    expect(screen.queryAllByText(VESTING)).toHaveLength(1);
    expect(document.body.textContent).toContain(
      'its schedule does not end at its last tranche, which mvxvest refuses'
    );
  });

  it('one second later, the page still shows the pending actions, and the batch can be discarded', async () => {
    await open(batchEndingBefore(LAST_DATE + 1));
    expect(page()).toEqual(UP);
  });

  it('the same with the far tranche in the middle of the list', async () => {
    await open(batchOutOfOrder(LAST_DATE + 1));
    expect(page()).toEqual(UP);
  });

  it('the same for a linear schedule that ends beyond it', async () => {
    await open(linearEndingAt(1e18));
    expect(page()).toEqual(UP);
  });
});
