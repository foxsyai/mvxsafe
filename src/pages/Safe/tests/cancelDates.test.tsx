// A cancel card says what the cancel pays back as of the second it was worked
// out. When a tranche date of the vesting passes while the page is open, the
// card is worked out again by itself at that second, from what it read; and
// should that not have happened yet (a laptop asleep), a press on Sign or Carry
// it out sends nothing and works the card out again first, as on a batch's
// card (audit of 8 Dec 2026: cancel cards were never re-read at a date and
// their press was not held).
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return {
    ...base,
    // The network's clock, for a test that reads it.
    apiFresh: async (path: string) =>
      path.startsWith('/blocks')
        ? [{ timestamp: mockChain.stamp }]
        : base.api(path)
  };
});
jest.mock('lib', () => require('../../../__audit__/display/mocks').libMock);
jest.mock('multisig/actions', () => ({
  // Kept: whether the card on the screen said what the cancel pays back now
  // when the wallet was asked.
  signAction: jest.fn(() => {
    mockAsked.push(document.body.textContent?.includes(mockMark) ?? false);
    return new Promise(() => undefined);
  }),
  performAction: jest.fn(() => {
    mockAsked.push(document.body.textContent?.includes(mockMark) ?? false);
    return new Promise(() => undefined);
  }),
  unsignAction: jest.fn(),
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
  readVestingFacts: jest.fn(async () => mockFacts),
  readVestingOfCancelKey: jest.fn(async () => mockVesting),
  readHeldCancelKeys: jest.fn(async () => [])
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

import '../../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { Address } from '@multiversx/sdk-core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { performAction, signAction } from 'multisig/actions';
import { readNetworkClock, resetNetworkClock } from 'multisig/clock';
import {
  readContractInfo,
  readHistory,
  readOverview,
  readPendingActions,
  readUserRole
} from 'multisig/reads';
import {
  buildProposeCancelVesting,
  mvxvestFor,
  trancheSchedule,
  VestingFacts
} from 'multisig/vesting';
import {
  readVestingFacts,
  readVestingOfCancelKey,
  VestingState
} from 'multisig/vestingReads';
import { Safe } from 'pages/Safe/Safe';
import { ALICE, BOB, CAROL, SAFE } from '../../../__audit__/display/fixtures';
import { connectAs } from '../../../__audit__/display/mocks';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'WEGLD-a28c59';
const pin = mvxvestFor('devnet')!;
// The last tranche falls at midnight UTC, a month from now.
const MIDNIGHT = (Math.floor(Date.now() / 1000 / DAY) + 30) * DAY;
const BEFORE = MIDNIGHT - 600;
const AFTER = MIDNIGHT + 600;
// After midnight everything has vested and nothing comes back.
const mockMark = `0 ${TOKEN} not yet vested comes back to this safe`;
const mockAsked: boolean[] = [];
const mockChain = { stamp: 0 };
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
  safeBalance: 0n,
  safeEgld: UNIT
};
// As mvxvest's getVesting reports it before midnight.
const mockVesting: VestingState = {
  id: 7,
  creator: SAFE,
  beneficiary: CAROL,
  token: TOKEN,
  total: 10n * UNIT,
  schedule: trancheSchedule([
    { time: MIDNIGHT - DAY, amount: 4n * UNIT },
    { time: MIDNIGHT, amount: 6n * UNIT }
  ]),
  cancelable: true,
  createdAt: MIDNIGHT - 10 * DAY,
  claimNonce: 9,
  cancelNonce: 5,
  label: 'Grants',
  claimed: 0n,
  cancelledAt: 0,
  vested: 4n * UNIT,
  claimable: 4n * UNIT,
  finalAmount: 0n,
  refunded: 0n,
  timestamp: BEFORE
};
const SENTENCE = 'Cancel the mvxvest vesting of the cancel key';

let data: any;
const cardOf = (signers: string[]) => ({
  actionId: 7,
  name: 'SendAsyncCall',
  description: SENTENCE,
  checksDue: true,
  data,
  signerCount: signers.length,
  signers,
  formerSigners: [],
  quorumReached: signers.length >= 2
});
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
const button = (name: string) => {
  let box: HTMLElement | null = screen.getAllByText(SENTENCE)[0];
  while (box && !box.querySelector('button')) box = box.parentElement;
  return [...box!.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === name
  ) as HTMLButtonElement;
};
const openAt = async (seconds: number) => {
  jest.setSystemTime(seconds * 1000);
  render(
    <MemoryRouter initialEntries={[`/safe/${SAFE}`]}>
      <Routes>
        <Route path='/safe/:address' element={<Safe />} />
      </Routes>
    </MemoryRouter>
  );
  await screen.findAllByText(SENTENCE);
  await settle(2000);
  await screen.findAllByText(/runs a release mvxsafe accepts/);
};
const says = (text: string) => document.body.textContent?.includes(text);
const HELD =
  /What this cancel pays back has changed since this card was worked\s+out, so nothing was sent/;

let quiet: jest.SpyInstance;
beforeAll(async () => {
  const transaction = await buildProposeCancelVesting(
    { chainId: 'D', sender: ALICE, nonce: 1, safe: SAFE },
    { pin, facts: mockFacts, collection: pin.cancelKey, nonce: 5 }
  );
  const parts = Buffer.from(transaction.data).toString().split('@');
  data = {
    name: 'SendAsyncCall',
    fields: [
      {
        to: Address.newFromHex(parts[1]).toBech32(),
        egld_amount: BigInt(`0x${parts[2] || '0'}`),
        endpoint_name: Buffer.from(parts[3], 'hex'),
        arguments: parts.slice(4).map((part) => Buffer.from(part, 'hex'))
      }
    ]
  };
});
beforeEach(() => {
  jest.useFakeTimers();
  quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockAsked.length = 0;
  connectAs(BOB);
  window.localStorage.clear();
  window.sessionStorage.clear();
  (signAction as jest.Mock).mockClear();
  (performAction as jest.Mock).mockClear();
  resetNetworkClock();
  mockChain.stamp = 0;
  (readVestingFacts as jest.Mock)
    .mockReset()
    .mockImplementation(async () => mockFacts);
  (readVestingOfCancelKey as jest.Mock)
    .mockReset()
    .mockImplementation(async () => mockVesting);
  (readOverview as jest.Mock).mockReset().mockResolvedValue(overview);
  (readPendingActions as jest.Mock)
    .mockReset()
    .mockResolvedValue([cardOf([ALICE])]);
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

describe('a cancel card on the screen while a tranche date passes', () => {
  it('is worked out again by itself at that second, with no new read', async () => {
    await openAt(BEFORE);
    expect(says(`6 ${TOKEN} not yet vested comes back to this safe`)).toBe(
      true
    );
    const reads = (readVestingOfCancelKey as jest.Mock).mock.calls.length;
    await settle((MIDNIGHT - BEFORE - 2) * 1000);
    expect(says(mockMark)).toBe(false);
    await settle(4000);
    expect(says(mockMark)).toBe(true);
    expect(says(`10 ${TOKEN} has vested and stays theirs to claim`)).toBe(true);
    expect((readVestingOfCancelKey as jest.Mock).mock.calls.length).toBe(reads);
    expect(document.body.textContent).not.toMatch(HELD);
    expect(signAction).not.toHaveBeenCalled();
  });

  it('pressed before that, Sign sends nothing, works the card out again and says why', async () => {
    await openAt(BEFORE);
    // The clock passes the date while no timer runs: a laptop that slept.
    jest.setSystemTime(AFTER * 1000);
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).not.toHaveBeenCalled();
    expect(screen.getByText(HELD)).toBeInTheDocument();
    expect(says(mockMark)).toBe(true);

    // Pressed again on the card worked out now: the wallet is asked, once.
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).toHaveBeenCalledTimes(1);
    expect(mockAsked).toEqual([true]);
    expect(screen.queryByText(HELD)).not.toBeInTheDocument();
  });

  it('Carry it out is held the same way', async () => {
    (readPendingActions as jest.Mock)
      .mockReset()
      .mockResolvedValue([cardOf([ALICE, CAROL])]);
    await openAt(BEFORE);
    expect(button('Carry it out')).toBeEnabled();
    jest.setSystemTime(AFTER * 1000);
    fireEvent.click(button('Carry it out'));
    await settle(0);
    expect(performAction).not.toHaveBeenCalled();
    expect(screen.getByText(HELD)).toBeInTheDocument();

    fireEvent.click(button('Carry it out'));
    await settle(0);
    expect(performAction).toHaveBeenCalledTimes(1);
    expect(mockAsked).toEqual([true]);
  });

  // Review of PR #50.
  it("a count that is not mvxvest's holds Sign", async () => {
    (readVestingOfCancelKey as jest.Mock).mockImplementation(async () => ({
      ...mockVesting,
      vested: 5n * UNIT
    }));
    await openAt(BEFORE);
    expect(says('what this cancel pays back cannot be said here')).toBe(true);
    expect(says('not yet vested comes back')).toBe(false);
    expect(button('Sign')).toBeDisabled();
  });

  it("on a computer ahead of the network, the card and the press go by the network's clock", async () => {
    // The network is ten minutes before midnight; this computer three hours
    // ahead, past it.
    mockChain.stamp = BEFORE;
    (readVestingFacts as jest.Mock).mockImplementation(async () => {
      await readNetworkClock();
      return mockFacts;
    });
    await openAt(BEFORE + 3 * 3600);
    expect(says(`6 ${TOKEN} not yet vested comes back to this safe`)).toBe(
      true
    );
    expect(says("3 hours ahead of the network's")).toBe(true);
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(screen.queryByText(HELD)).not.toBeInTheDocument();
    expect(signAction).toHaveBeenCalledTimes(1);
    // Asked on the card that says 6 comes back, not 0.
    expect(mockAsked).toEqual([false]);
  });

  // Fourth review of PR #50: the clock lost by a form's read after a sleep,
  // with no card worked out since.
  it("a press after the network's clock was lost elsewhere sends nothing and says why", async () => {
    mockChain.stamp = BEFORE;
    (readVestingFacts as jest.Mock).mockImplementation(async () => {
      await readNetworkClock();
      return mockFacts;
    });
    // This computer is three hours behind the network.
    await openAt(BEFORE - 3 * 3600);
    expect(says(`6 ${TOKEN} not yet vested comes back to this safe`)).toBe(
      true
    );
    // It sleeps two hours; on waking a form reads the clock and fails.
    jest.setSystemTime((BEFORE - 3600) * 1000);
    mockChain.stamp = 0;
    await act(async () => {
      await readNetworkClock();
    });
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        /Nothing was sent: worked out at that moment, this card could not be/
      )
    ).toBeInTheDocument();
    expect(says("The network's clock could not be read")).toBe(true);
    expect(button('Sign')).toBeDisabled();
  });

  // Sixth review of PR #50: the clock read after a held press answers.
  it('a held press whose clock read then answers: the card is signable and the note says to check it', async () => {
    mockChain.stamp = BEFORE;
    (readVestingFacts as jest.Mock).mockImplementation(async () => {
      await readNetworkClock();
      return mockFacts;
    });
    await openAt(BEFORE - 3 * 3600);
    jest.setSystemTime((BEFORE - 3600) * 1000);
    mockChain.stamp = 0;
    await act(async () => {
      await readNetworkClock();
    });
    // The API answers again by the time Sign is pressed.
    mockChain.stamp = BEFORE + 7200;
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).not.toHaveBeenCalled();
    expect(
      screen.getByText(/If a red line on it says what is wrong, it stays held/)
    ).toBeInTheDocument();
    expect(says("The network's clock could not be read")).toBe(false);
    expect(button('Sign')).toBeEnabled();
    fireEvent.click(button('Sign'));
    await settle(0);
    expect(signAction).toHaveBeenCalledTimes(1);
  });
});
