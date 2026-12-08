// PTD-03: a card that is still on the screen when a tranche date passes goes
// on saying nothing vests at creation, and Sign takes a signature on it. What
// vests at creation is worked out once, when the page reads the card
// (inspectVesting's `now`, kept as `details.now`), and nothing reads it again
// until the page loads again: no clock in the list, none on the page (review
// of PR #47, past tranche dates, 8 Dec 2026).
//
// The change set out to say what vests at creation as of the time the card is
// viewed, so that every co-signer sees it before signing. A board member who
// opened the safe in the evening and signs in the morning, in the same tab,
// views the card after the date and is told what was true before it: no
// "(vests at creation)", no amount, no amber line, and nothing that says when
// the card was read (that sentence is part of the amber line, which is only
// there when a tranche had already passed at the read). The page reads again
// by itself only after the signature has been sent.
//
// Expected: by the time the wallet is asked for a signature, the card on the
// screen says which tranches vest at creation as of then; or the signature is
// held until it does.
//
// The fix it calls for: read the card again when the next tranche date of a
// vesting on the page passes (a timer to that second, then the page's own
// load), or work the past tranches out again when Sign or Carry it out is
// pressed and hold the press when they are no longer the ones shown.
jest.mock(
  'multisig/network',
  () => require('../../multisig/tests/contractsMock').contractsNetworkMock
);
jest.mock('lib', () => require('../display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  // Kept: what the card on the screen said when the wallet was asked.
  signAction: jest.fn(() => {
    mockAsked.push(document.body.textContent?.includes(mockMark) ?? false);
    return new Promise(() => undefined);
  }),
  unsignAction: jest.fn(),
  performAction: jest.fn(),
  discardAction: jest.fn(),
  proposeSendEgld: jest.fn(),
  proposeSendToken: jest.fn(),
  proposeAddBoardMember: jest.fn(),
  proposeAddProposer: jest.fn(),
  proposeRemoveUser: jest.fn(),
  proposeChangeQuorum: jest.fn(),
  proposeVestings: jest.fn(),
  proposeCancelVesting: jest.fn(),
  handOverSafe: jest.fn()
}));
jest.mock('components/Address', () => ({
  AddressLine: ({ address }: { address: string }) => <span>{address}</span>
}));
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => mockFacts.current),
  readVestingOfCancelKey: jest.fn(async () => null),
  readHeldCancelKeys: jest.fn(async () => [])
}));
// The page's own reads of the safe are given; the card's checks run as shipped.
jest.mock('multisig/reads', () => ({
  ...jest.requireActual('multisig/reads'),
  readOverview: jest.fn(),
  readPendingActions: jest.fn(),
  readHistory: jest.fn(),
  readUserRole: jest.fn(),
  readContractInfo: jest.fn(),
  readActionByNumber: jest.fn()
}));

import '../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { signAction } from 'multisig/actions';
import { topEncode } from 'multisig/legacyCalls';
import {
  readContractInfo,
  readHistory,
  readOverview,
  readPendingActions,
  readUserRole
} from 'multisig/reads';
import {
  encodeCreateBatchArgs,
  mvxvestFor,
  NewVesting,
  trancheSchedule,
  VestingFacts
} from 'multisig/vesting';
import { Safe } from 'pages/Safe/Safe';
import { ALICE, BOB, CAROL, SAFE } from '../display/fixtures';
import { connectAs } from '../display/mocks';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'WEGLD-a28c59';
const pin = mvxvestFor('devnet')!;
const mockMark = '(vests at creation)';
const mockAsked: boolean[] = [];
const mockFacts: { current: VestingFacts } = {
  current: {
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
  }
};

// The first tranche falls at midnight UTC; the board member opens the safe ten
// minutes before it and signs ten minutes after it.
const MIDNIGHT = (Math.floor(Date.now() / 1000 / DAY) + 30) * DAY;
const BEFORE = MIDNIGHT - 600;
const AFTER = MIDNIGHT + 600;
const entries: NewVesting[] = [
  {
    beneficiary: CAROL,
    schedule: trancheSchedule([
      { time: MIDNIGHT, amount: 4n * UNIT },
      { time: MIDNIGHT + 182 * DAY, amount: 6n * UNIT }
    ])
  }
];
const SENTENCE = 'Create 1 cancelable vesting on mvxvest';
const pendingCard = {
  actionId: 7,
  name: 'SendAsyncCall',
  description: SENTENCE,
  checksDue: true,
  // The batch as the safe stores it: the token transfer, then createBatch.
  data: {
    name: 'SendAsyncCall',
    fields: [
      {
        to: pin.address,
        egld_amount: 0n,
        endpoint_name: Buffer.from('ESDTTransfer'),
        arguments: [
          Buffer.from(TOKEN),
          Buffer.from(topEncode(10n * UNIT)),
          Buffer.from('createBatch'),
          ...encodeCreateBatchArgs({
            cancelable: true,
            label: 'Grants',
            entries
          }).map((arg) => Buffer.from(arg))
        ]
      }
    ]
  },
  signerCount: 1,
  signers: [ALICE],
  formerSigners: [],
  quorumReached: false
};
const overview = {
  address: SAFE,
  egld: 1,
  egldRaw: UNIT.toString(),
  egldPrice: 4,
  worthUsd: 4,
  tokens: [],
  nftCount: 0,
  quorum: 2,
  boardMembers: [ALICE, BOB, CAROL],
  proposers: [],
  proposerCount: 0,
  actionCount: 7,
  pendingCount: 1
};

const settle = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
const signButton = () => {
  let box: HTMLElement | null = screen.getAllByText(SENTENCE)[0];
  while (box && !box.querySelector('button')) box = box.parentElement;
  return [...box!.querySelectorAll('button')].find(
    (button) => button.textContent === 'Sign'
  ) as HTMLButtonElement;
};
/** The safe's page, opened at `seconds`, its card read and its Sign live. */
const openAt = async (seconds: number) => {
  jest.setSystemTime(seconds * 1000);
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findByText(SENTENCE);
  // The cards' buttons wait a moment and a half after a list arrives.
  await settle(2000);
  await screen.findByText(/runs a release mvxsafe accepts/);
  expect(signButton()).toBeEnabled();
};

let quiet: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockAsked.length = 0;
  connectAs(BOB);
  window.localStorage.clear();
  window.sessionStorage.clear();
  (signAction as jest.Mock).mockClear();
  (readOverview as jest.Mock).mockReset().mockResolvedValue(overview);
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValue([pendingCard]);
  (readHistory as jest.Mock).mockReset().mockResolvedValue([]);
  (readUserRole as jest.Mock).mockReset().mockResolvedValue('BoardMember');
  (readContractInfo as jest.Mock).mockReset().mockResolvedValue({
    ownerAddress: SAFE,
    codeHash: '9WWFKcUczCmF6LKXc3TJCUF+0H77krHer4ABN/XCWGE=',
    exists: true
  });
});
afterEach(() => {
  quiet.mockRestore();
  jest.useRealTimers();
});

describe('PTD-03: a card on the screen while a tranche date passes', () => {
  it('control: opened before the date, the card rightly says nothing vests at creation', async () => {
    await openAt(BEFORE);
    expect(document.body.textContent).not.toContain(mockMark);
    expect(document.body.textContent).not.toContain('Vests at creation');
  });

  it('control: opened after the date, the card marks the tranche and gives the amount', async () => {
    await openAt(AFTER);
    expect(screen.getAllByText(mockMark)).toHaveLength(1);
    expect(document.body.textContent).toContain(
      `Claimable as soon as it is created: 4 ${TOKEN} (1 tranche)`
    );
    fireEvent.click(signButton());
    await settle(0);
    expect(mockAsked).toEqual([true]);
  });

  it('opened before the date and signed after it, the wallet is not asked on a card that still says nothing vests at creation', async () => {
    await openAt(BEFORE);
    // Twenty minutes go by with the tab open: the date is now in the past.
    await settle((AFTER - BEFORE) * 1000);
    expect(Math.floor(Date.now() / 1000)).toBeGreaterThan(MIDNIGHT);

    fireEvent.click(signButton());
    await settle(0);
    // Either the card said it before the wallet was asked, or the wallet was
    // not asked and the card says it now.
    expect(mockAsked).not.toContain(false);
    expect(await screen.findAllByText(mockMark)).not.toHaveLength(0);
  });
});
