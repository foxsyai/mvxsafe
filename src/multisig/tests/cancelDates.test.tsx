// What a cancel pays back changes with the time: what has vested stays the
// beneficiary's, the rest comes back to the safe. Its card says both as of the
// second it was worked out and is worked out again from what it read when a
// date on the vesting passes, with no new read; a press is held while it says
// what is no longer true; it checks its own count against mvxvest's; and it
// says the clock it is judged on, as a batch's card does (audit of 8 Dec 2026,
// cancel cards "never re-read at a date").
jest.mock('multisig/network', () => {
  const base = require('./contractsMock').contractsNetworkMock;
  return {
    ...base,
    api: async (path: string) => {
      const held = /^\/accounts\/[^/]+\/nfts\/(.+)$/.exec(path);
      if (held) return { identifier: held[1], balance: '1' };
      return base.api(path);
    },
    apiFresh: async (path: string) => {
      if (path.startsWith('/blocks')) return [{ timestamp: mockChain.stamp }];
      return base.api(path);
    }
  };
});
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => {
    await jest.requireActual('multisig/clock').readNetworkClock();
    return mockFacts;
  }),
  readVestingOfCancelKey: jest.fn(async () => mockVesting.current)
}));

import '../../__audit__/display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { Address } from '@multiversx/sdk-core';
import { cleanup, render, screen } from '@testing-library/react';
import { VestingDetails } from 'components/Pending/VestingDetails';
import { readNetworkClock, resetNetworkClock } from 'multisig/clock';
import { inspectAction } from 'multisig/inspect';
import {
  buildProposeCancelVesting,
  mvxvestFor,
  Schedule,
  trancheSchedule,
  utcMinute,
  VestingFacts
} from 'multisig/vesting';
import { nextChangeOf, outOfDate, secondOf } from 'multisig/vestingCard';
import { readVestingOfCancelKey, VestingState } from 'multisig/vestingReads';
import { ALICE, BOB, SAFE } from '../../__audit__/display/fixtures';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'FOXSY-5d5f3e';
const pin = mvxvestFor('devnet')!;
const KEY = `${pin.cancelKey}-05`;
// The card is read at T: one tranche has passed, the next is ten days on.
const T = (Math.floor(Date.now() / 1000 / DAY) + 30) * DAY;
const NEXT = T + 10 * DAY;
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
/** The vesting as mvxvest's getVesting reports it at T. */
const tranches: VestingState = {
  id: 7,
  creator: SAFE,
  beneficiary: BOB,
  token: TOKEN,
  total: 10n * UNIT,
  schedule: trancheSchedule([
    { time: T - DAY, amount: 4n * UNIT },
    { time: NEXT, amount: 6n * UNIT }
  ]),
  cancelable: true,
  createdAt: T - 10 * DAY,
  claimNonce: 9,
  cancelNonce: 5,
  label: 'Grants 2026',
  claimed: UNIT,
  cancelledAt: 0,
  vested: 4n * UNIT,
  claimable: 3n * UNIT,
  finalAmount: 0n,
  refunded: 0n,
  timestamp: T
};
const mockVesting: { current: VestingState | null } = { current: tranches };

/** The proposal's data as the safe stores it and the card reads it back. */
const cancelAction = async () => {
  const transaction = await buildProposeCancelVesting(
    { chainId: 'D', sender: ALICE, nonce: 1, safe: SAFE },
    { pin, facts: mockFacts, collection: pin.cancelKey, nonce: 5 }
  );
  const parts = Buffer.from(transaction.data).toString().split('@');
  return {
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
};
const texts = (checks: { text: string }[]) =>
  checks.map((check) => check.text).join('\n');
const at = (seconds: number) => jest.setSystemTime(seconds * 1000);

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  resetNetworkClock();
  at(T);
  mockChain.stamp = T;
  mockVesting.current = tranches;
  (readVestingOfCancelKey as jest.Mock).mockClear();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

describe('a cancel card at a date', () => {
  it('says what goes where as of the second it was worked out', async () => {
    const card = await inspectAction(await cancelAction(), SAFE);
    expect(texts(card.checks)).toContain(
      `${KEY} cancels vesting #7 of ${BOB}, "Grants 2026". Cancelled as of ${utcMinute(T)} when this card was worked out: 3 ${TOKEN} has vested and stays theirs to claim (they have claimed 1 ${TOKEN} already). 6 ${TOKEN} not yet vested comes back to this safe.`
    );
    expect(card.vesting).toMatchObject({ kind: 'cancel', now: T });
    expect(card.hold).toBeUndefined();
  });

  it('is worked out again at a later second from what it read, with no new read', async () => {
    const card = await inspectAction(await cancelAction(), SAFE);
    const reads = (readVestingOfCancelKey as jest.Mock).mock.calls.length;
    expect(card.at).toBeInstanceOf(Function);
    const later = card.at!(NEXT);
    expect(texts(later.checks)).toContain(
      `Cancelled as of ${utcMinute(NEXT)} when this card was worked out: 9 ${TOKEN} has vested and stays theirs to claim (they have claimed 1 ${TOKEN} already). 0 ${TOKEN} not yet vested comes back to this safe.`
    );
    expect(texts(later.checks)).not.toContain(`6 ${TOKEN} not yet vested`);
    expect(later.vesting).toMatchObject({ kind: 'cancel', now: NEXT });
    expect((readVestingOfCancelKey as jest.Mock).mock.calls.length).toBe(reads);
    // Its details say the same.
    render(<VestingDetails details={later.vesting!} />);
    expect(
      screen.getByText(new RegExp(`vested by ${utcMinute(NEXT)} 10\\b`))
    ).toBeInTheDocument();
  });

  it('names the second its figures change: out of date from then', async () => {
    const card = await inspectAction(await cancelAction(), SAFE);
    expect(nextChangeOf(card.vesting)).toBe(NEXT);
    expect(outOfDate(card.vesting, NEXT - 1)).toBe(false);
    expect(outOfDate(card.vesting, NEXT)).toBe(true);
    // Worked out again at that second, nothing on it changes any more.
    const later = card.at!(NEXT);
    expect(nextChangeOf(later.vesting)).toBeNull();
    expect(outOfDate(later.vesting, NEXT + 400 * DAY)).toBe(false);
  });

  it('a linear vesting: its share stands a minute, then the card is out of date', async () => {
    const linear: Schedule = {
      start: T - DAY,
      cliff: T - DAY,
      cliffAmount: 0n,
      end: T + DAY,
      curve: { kind: 'linear' }
    } as Schedule;
    mockVesting.current = {
      ...tranches,
      schedule: linear,
      claimed: 0n,
      vested: 5n * UNIT
    };
    const card = await inspectAction(await cancelAction(), SAFE);
    expect(texts(card.checks)).toContain(
      `5 ${TOKEN} not yet vested comes back`
    );
    expect(outOfDate(card.vesting, T + 60)).toBe(false);
    expect(outOfDate(card.vesting, T + 61)).toBe(true);
    expect(nextChangeOf(card.vesting)).toBe(T + DAY);
  });

  it('a vesting already cancelled stands still: no date, no clock line', async () => {
    mockVesting.current = { ...tranches, cancelledAt: T - 60 };
    at(T - 2 * DAY);
    const card = await inspectAction(await cancelAction(), SAFE);
    expect(texts(card.checks)).toMatch(/already cancelled/);
    expect(texts(card.checks)).not.toMatch(/clock/);
    expect(card.hold).toBeUndefined();
    expect(nextChangeOf(card.vesting)).toBeNull();
    expect(outOfDate(card.vesting, NEXT + DAY)).toBe(false);
  });

  it("a count that is not mvxvest's is said in red, and Sign and Carry it out are held", async () => {
    mockVesting.current = { ...tranches, vested: 5n * UNIT };
    const card = await inspectAction(await cancelAction(), SAFE);
    const line = card.checks.find((check) =>
      /mvxvest says 5 .* had vested/.test(check.text)
    );
    expect(line?.tone).toBe('bad');
    expect(line?.text).toMatch(
      /where mvxsafe works out 4 .* from its schedule: what this cancel pays back cannot be said here/
    );
    expect(card.hold).toBe(true);
    expect(card.at!(T + 60).hold).toBe(true);
    // No figure of mvxsafe's for it: mvxvest's, named as mvxvest's (review
    // of PR #50).
    for (const later of [card, card.at!(NEXT)]) {
      expect(texts(later.checks)).not.toMatch(/not yet vested comes back/);
      expect(nextChangeOf(later.vesting)).toBeNull();
    }
    render(<VestingDetails details={card.vesting!} />);
    expect(
      screen.getByText(
        new RegExp(`vested 5 on ${utcMinute(T)} as mvxvest reports it`)
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/vested by/)).toBeNull();
  });

  // Sixth review of PR #50: steps of a second would hold nearly every press.
  it('a stepped vesting with steps of a minute or less: its share stands a minute', async () => {
    mockVesting.current = {
      ...tranches,
      schedule: {
        start: T - 100,
        cliff: T - 100,
        cliffAmount: 0n,
        end: T + 100,
        curve: { kind: 'stepped', interval: 1 }
      } as Schedule,
      claimed: 0n,
      vested: 5n * UNIT
    };
    const card = await inspectAction(await cancelAction(), SAFE);
    expect(texts(card.checks)).toContain(
      `5 ${TOKEN} not yet vested comes back`
    );
    expect(outOfDate(card.vesting, T + 5)).toBe(false);
    expect(outOfDate(card.vesting, T + 60)).toBe(false);
    expect(outOfDate(card.vesting, T + 61)).toBe(true);
    // A batch's press costs nothing to hold: there each step holds it
    // (VEST-02, seventh review of PR #50).
    const S = T - 55;
    const batch = {
      kind: 'create' as const,
      contract: pin.address,
      token: TOKEN,
      decimals: 18,
      cancelable: true,
      label: '',
      entries: [
        {
          beneficiary: BOB,
          total: 10n * UNIT,
          schedule: {
            start: S,
            cliff: S,
            cliffAmount: 0n,
            end: S + 120,
            curve: { kind: 'stepped', interval: 60 }
          } as Schedule
        }
      ],
      paidToken: 10n * UNIT,
      paidEgld: 0n,
      now: S + 55
    };
    expect(outOfDate(batch, S + 59)).toBe(false);
    expect(outOfDate(batch, S + 62)).toBe(true);
  });

  it('a stepped vesting: worked out at each step', async () => {
    mockVesting.current = {
      ...tranches,
      schedule: {
        start: T - 10 * DAY,
        cliff: T - 10 * DAY,
        cliffAmount: 0n,
        end: T + 10 * DAY,
        curve: { kind: 'stepped', interval: 5 * DAY }
      } as Schedule,
      vested: 5n * UNIT
    };
    const card = await inspectAction(await cancelAction(), SAFE);
    expect(texts(card.checks)).toContain(
      `4 ${TOKEN} has vested and stays theirs to claim (they have claimed 1 ${TOKEN} already). 5 ${TOKEN} not yet vested comes back`
    );
    expect(nextChangeOf(card.vesting)).toBe(T + 5 * DAY);
    expect(outOfDate(card.vesting, T + 5 * DAY - 1)).toBe(false);
    expect(outOfDate(card.vesting, T + 5 * DAY)).toBe(true);
    expect(texts(card.at!(T + 5 * DAY).checks)).toContain(
      `6.5 ${TOKEN} has vested and stays theirs to claim (they have claimed 1 ${TOKEN} already). 2.5 ${TOKEN} not yet vested comes back`
    );
  });
});

describe('the clock of a cancel card', () => {
  it('clocks more than a day apart: said in red with either clock the wrong one; Sign held', async () => {
    at(T - 2 * DAY);
    const card = await inspectAction(await cancelAction(), SAFE);
    const line = card.checks.find((check) =>
      /differ by more than a day/.test(check.text)
    );
    expect(line?.tone).toBe('bad');
    expect(line?.text).toBe(
      "This computer's clock and the network's differ by more than a day: what has vested cannot be said here. Check this computer's clock and set it if it is wrong, then load this page again. If it is right, the time the MultiversX API gives is off: try again later."
    );
    expect(card.hold).toBe(true);
    expect(card.at!(T - 2 * DAY + 60).hold).toBe(true);
  });

  it('a computer behind the network is named; the card is judged on the network', async () => {
    at(T - 3 * 3600);
    const card = await inspectAction(await cancelAction(), SAFE);
    expect(texts(card.checks)).toMatch(
      /This computer's clock is 3 hours behind the network's/
    );
    expect(card.vesting).toMatchObject({ now: T });
  });

  // Review of PR #50: a cancel has no cautious side. Too late a second says
  // more stays the beneficiary's than mvxvest leaves them, so a cancel is
  // judged on the network's clock, whichever is later.
  const soon = {
    ...tranches,
    schedule: trancheSchedule([
      { time: T - DAY, amount: 4n * UNIT },
      { time: T + 2 * 3600, amount: 3n * UNIT },
      { time: T + 30 * DAY, amount: 3n * UNIT }
    ]),
    claimed: 0n
  };

  it("a computer ahead of the network is named; the card is judged on the network's clock", async () => {
    mockVesting.current = soon;
    at(T + 3 * 3600);
    const card = await inspectAction(await cancelAction(), SAFE);
    const lines = texts(card.checks);
    expect(lines).toContain(
      `Cancelled as of ${utcMinute(T)} when this card was worked out: 4 ${TOKEN} has vested and stays theirs to claim. 6 ${TOKEN} not yet vested comes back to this safe.`
    );
    expect(lines).not.toContain(`: 7 ${TOKEN} has vested`);
    expect(lines).toMatch(
      /This computer's clock is 3 hours ahead of the network's\. The dates on this card are judged on the network's clock/
    );
    expect(card.vesting).toMatchObject({ now: T });
    expect(card.hold).toBeUndefined();
    // The page works it out again, times it and checks a press on that clock.
    expect(secondOf(card.vesting)).toBe(T);
    expect(outOfDate(card.vesting, secondOf(card.vesting))).toBe(false);
    expect(nextChangeOf(card.vesting)).toBe(T + 2 * 3600);
  });

  it("a network clock that could not be read: the vesting's own block time stands for it", async () => {
    mockVesting.current = soon;
    mockChain.stamp = 0;
    at(T + 3 * 3600);
    const card = await inspectAction(await cancelAction(), SAFE);
    const lines = texts(card.checks);
    expect(lines).not.toMatch(/could not be read/);
    expect(lines).toMatch(/3 hours ahead of the network's/);
    expect(lines).toContain(`6 ${TOKEN} not yet vested comes back`);
    expect(card.vesting).toMatchObject({ now: T });
    expect(card.hold).toBeUndefined();
  });

  // Re-review of PR #50.
  it('a network clock lost after a sleep: no figure of its own, red and held', async () => {
    mockVesting.current = soon;
    at(T + 3 * 3600);
    const card = await inspectAction(await cancelAction(), SAFE);
    expect(texts(card.checks)).toContain(
      `6 ${TOKEN} not yet vested comes back`
    );
    // The laptop sleeps; on waking the network's clock cannot be read.
    at(T + 3 * 3600 + 600);
    mockChain.stamp = 0;
    await readNetworkClock();
    const later = card.at!(secondOf(card.vesting));
    expect(texts(later.checks)).not.toMatch(/has vested and stays theirs/);
    const line = later.checks.find((check) =>
      /could not be read/.test(check.text)
    );
    expect(line?.tone).toBe('bad');
    expect(line?.text).toBe(
      "The network's clock could not be read: what has vested cannot be said here, since it is judged on the network's clock alone. Load this page again."
    );
    expect(later.hold).toBe(true);
    expect(later.vesting?.now).toBeUndefined();
    expect(nextChangeOf(later.vesting)).toBeNull();
    render(<VestingDetails details={later.vesting!} />);
    expect(
      screen.getByText(
        new RegExp(`vested 4 on ${utcMinute(T)} as mvxvest reports it`)
      )
    ).toBeInTheDocument();
  });

  it("an API whose latest block lags: mvxvest's later block time moves the clock forward", async () => {
    mockVesting.current = {
      ...tranches,
      schedule: trancheSchedule([
        { time: T - DAY, amount: 4n * UNIT },
        { time: T - 300, amount: 3n * UNIT },
        { time: T + 30 * DAY, amount: 3n * UNIT }
      ]),
      claimed: 0n,
      vested: 7n * UNIT
    };
    mockChain.stamp = T - 600;
    const card = await inspectAction(await cancelAction(), SAFE);
    const lines = texts(card.checks);
    expect(lines).toContain(
      `: 7 ${TOKEN} has vested and stays theirs to claim. 3 ${TOKEN} not yet vested comes back to this safe.`
    );
    expect(lines).not.toMatch(/ahead of the network's/);
    expect(card.vesting).toMatchObject({ now: T });
    expect(secondOf(card.vesting)).toBe(T);
  });

  // Third review of PR #50.
  it('a later read of the lagging API does not take the clock back', async () => {
    mockVesting.current = {
      ...tranches,
      schedule: trancheSchedule([
        { time: T - DAY, amount: 4n * UNIT },
        { time: T - 300, amount: 3n * UNIT },
        { time: T + 30 * DAY, amount: 3n * UNIT }
      ]),
      claimed: 7n * UNIT,
      vested: 7n * UNIT
    };
    mockChain.stamp = T - 600;
    const card = await inspectAction(await cancelAction(), SAFE);
    // Two minutes on, the form on the same page reads the clock again.
    jest.advanceTimersByTime(120000);
    mockChain.stamp = T - 480;
    await readNetworkClock();
    expect(secondOf(card.vesting)).toBe(T + 120);
    const later = card.at!(secondOf(card.vesting));
    expect(texts(later.checks)).toContain(
      `: 0 ${TOKEN} has vested and stays theirs to claim (they have claimed 7 ${TOKEN} already). 3 ${TOKEN} not yet vested comes back`
    );
    expect(later.hold).toBeUndefined();
  });

  it("worked out before the second of mvxvest's own figures: no figure of its own, red and held", async () => {
    mockVesting.current = { ...tranches, claimed: 0n };
    const card = await inspectAction(await cancelAction(), SAFE);
    const early = card.at!(T - 60);
    expect(texts(early.checks)).not.toMatch(/has vested and stays theirs/);
    const line = early.checks.find((check) =>
      /later than the second this card would be worked out on/.test(check.text)
    );
    expect(line?.tone).toBe('bad');
    expect(line?.text).toBe(
      `mvxvest gave these figures for ${utcMinute(T)}, later than the second this card would be worked out on (${utcMinute(T - 60)}): what has vested cannot be said here. Load this page again.`
    );
    expect(early.hold).toBe(true);
    expect(nextChangeOf(early.vesting)).toBeNull();
  });

  it('a batch is still judged on the later clock: too soon a tranche is the cautious side', async () => {
    at(T + 3 * 3600);
    await inspectAction(await cancelAction(), SAFE);
    expect(secondOf({ kind: 'create' } as any)).toBe(T + 3 * 3600);
  });
});
