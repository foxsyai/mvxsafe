// PTD-01: on a batch built by hand, what the card says can be claimed "as soon
// as it is created" leaves out everything a cliff release or a linear or
// stepped schedule vests at once. The batch line then states a total, "in
// all", that is short of what mvxvest pays out the moment the action is
// carried out (review of PR #47, past tranche dates, 8 Dec 2026).
//
// mvxvest's vested_at (schedule.rs) is one formula for every schedule: nothing
// before the cliff, the whole total from the end on, and in between the cliff
// amount plus what the curve has released. vestedAtCreation (vesting.js) reads
// tranches only, returns nothing for another curve, and every place that uses
// it asks for `tranches > 0` first, so a cliff release that has passed counts
// only when a tranche has passed too. The form never proposes these shapes and
// the card is red for them ("mvxsafe never proposes this. Do not sign it."),
// but red does not hold Sign, and next to it the card now states as a fact
// "4 ... in all can be claimed ... as soon as this is carried out" for a batch
// that releases 1,004 at once. Before this change the card stated no total.
//
// Expected: every figure the card gives for "claimable as soon as it is
// created" is mvxvest's vested_at at the moment the card is read, whatever the
// shape, per vesting and for the batch.
//
// The fix it calls for: work out what vests at creation as schedule.rs does,
// for all three curves and the cliff release, and count a vesting by its
// amount, not by its tranches.
jest.mock('multisig/network', () => {
  const base =
    require('../../multisig/tests/contractsMock').contractsNetworkMock;
  return { ...base };
});
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => mockFacts.current),
  readVestingOfCancelKey: jest.fn(async () => null)
}));

import '../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { cleanup, render } from '@testing-library/react';
import { ActionChecks } from 'components/Pending/ActionChecks';
import { formatUnits } from 'multisig/describe';
import { inspectAction } from 'multisig/inspect';
import { topEncode } from 'multisig/legacyCalls';
import {
  encodeCreateBatchArgs,
  entryTotal,
  mvxvestFor,
  NewVesting,
  Schedule,
  trancheSchedule,
  VestingFacts
} from 'multisig/vesting';
import { ALICE, BOB, SAFE } from '../display/fixtures';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'WEGLD-a28c59';
const pin = mvxvestFor('devnet')!;
const NOW = Math.floor(Date.now() / 1000);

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
    safeBalance: 10_000_000n * UNIT,
    safeEgld: UNIT
  }
};

/** schedule.rs, validate: '' when mvxvest takes the schedule for this total. */
const refusedByMvxvest = (schedule: Schedule, total: bigint): string => {
  if (total === 0n) return 'zero total';
  if (schedule.start > schedule.cliff || schedule.cliff > schedule.end)
    return 'time order';
  if (schedule.cliffAmount > total) return 'cliff above total';
  const { curve } = schedule;
  if (curve.kind === 'linear') return '';
  if (curve.kind === 'stepped')
    return curve.interval === 0 ||
      curve.interval > schedule.end - schedule.start
      ? 'interval'
      : '';
  if (curve.tranches.length === 0 || curve.tranches.length > 120)
    return 'tranche count';
  let previous: number | null = null;
  let sum = 0n;
  for (const tranche of curve.tranches) {
    if (tranche.amount === 0n) return 'zero tranche';
    if (tranche.time < schedule.start) return 'tranche before start';
    if (previous !== null && tranche.time <= previous) return 'tranche order';
    previous = tranche.time;
    sum += tranche.amount;
  }
  if (previous !== schedule.end) return 'last tranche not at end';
  return sum + schedule.cliffAmount === total ? '' : 'tranche sum';
};

/** schedule.rs, vested_at: what a vesting of `total` has vested at second t. */
const vestedAt = (schedule: Schedule, total: bigint, t: number): bigint => {
  if (t < schedule.cliff) return 0n;
  if (t >= schedule.end) return total;
  const rest = total - schedule.cliffAmount;
  const { curve } = schedule;
  if (curve.kind === 'linear')
    return (
      schedule.cliffAmount +
      (rest * BigInt(t - schedule.start)) /
        BigInt(schedule.end - schedule.start)
    );
  if (curve.kind === 'stepped') {
    const steps = Math.ceil((schedule.end - schedule.start) / curve.interval);
    const done = Math.floor((t - schedule.start) / curve.interval);
    return schedule.cliffAmount + (rest * BigInt(done)) / BigInt(steps);
  }
  let released = 0n;
  for (const tranche of curve.tranches) {
    if (tranche.time > t) break;
    released += tranche.amount;
  }
  return schedule.cliffAmount + released;
};

/** What the token transfer and createBatch of a batch look like in the safe. */
const actionOf = (entries: NewVesting[]) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: pin.address,
      egld_amount: 0n,
      endpoint_name: Buffer.from('ESDTTransfer'),
      arguments: [
        Buffer.from(TOKEN),
        Buffer.from(
          topEncode(entries.reduce((sum, entry) => sum + entryTotal(entry), 0n))
        ),
        Buffer.from('createBatch'),
        ...encodeCreateBatchArgs({
          cancelable: true,
          label: 'Grants',
          entries
        }).map((arg) => Buffer.from(arg))
      ]
    }
  ]
});

/** The card of the batch, read at NOW: its checks and everything it shows. */
const cardOf = async (entries: NewVesting[]) => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  try {
    const inspection = await inspectAction(actionOf(entries), SAFE);
    const { container } = render(
      <ActionChecks
        action={{
          actionId: 5,
          description: '',
          checks: inspection.checks,
          vesting: inspection.vesting,
          perform: inspection.perform,
          signerCount: 0,
          signers: [],
          formerSigners: [],
          quorumReached: false
        }}
        showGas={false}
        gasText={undefined}
        onGasText={() => undefined}
      />
    );
    return { inspection, text: container.textContent ?? '' };
  } finally {
    clock.mockRestore();
  }
};

/** What mvxvest releases at once for the whole batch, created at NOW. */
const truth = (entries: NewVesting[]) =>
  entries.reduce((sum, entry) => {
    const total = entryTotal(entry);
    expect(refusedByMvxvest(entry.schedule, total)).toBe('');
    return sum + vestedAt(entry.schedule, total, NOW);
  }, 0n);

/** The batch total the list states, and the one the amber line states. */
const totalsSaid = (card: Awaited<ReturnType<typeof cardOf>>) => ({
  list: new RegExp(
    `Claimable as soon as it is created, in all: ([\\d,.]+) ${TOKEN}`
  ).exec(card.text)?.[1],
  line: new RegExp(`([\\d,.]+) ${TOKEN} in all can be claimed`).exec(
    card.inspection.checks.map((check) => check.text).join('\n')
  )?.[1]
});

/** What the app proposes: 4 of 10 dated yesterday, 6 in a hundred days. */
const plain: NewVesting = {
  beneficiary: ALICE,
  schedule: trancheSchedule([
    { time: NOW - DAY, amount: 4n * UNIT },
    { time: NOW + 100 * DAY, amount: 6n * UNIT }
  ])
};

/**
 * Built by hand: 1,000 on a linear schedule that ended ten days ago. mvxvest
 * takes it (validate asks a linear schedule only for start <= cliff <= end),
 * and from its end on the whole total has vested.
 */
const linearOver: NewVesting = {
  beneficiary: BOB,
  total: 1000n * UNIT,
  schedule: {
    start: NOW - 20 * DAY,
    cliff: NOW - 20 * DAY,
    cliffAmount: 0n,
    end: NOW - 10 * DAY,
    curve: { kind: 'linear' }
  }
};

/**
 * Built by hand: 8 in four steps of five days, two of them done. For the next
 * five days less a little, exactly half has vested.
 */
const steppedHalf: NewVesting = {
  beneficiary: BOB,
  total: 8n * UNIT,
  schedule: {
    start: NOW - 10 * DAY - 600,
    cliff: NOW - 10 * DAY - 600,
    cliffAmount: 0n,
    end: NOW + 10 * DAY - 600,
    curve: { kind: 'stepped', interval: 5 * DAY }
  }
};

/**
 * Built by hand: 9 of 10 released at a cliff ten days ago, its only tranche in
 * a hundred days. No tranche has passed, and 9 can be claimed at once.
 */
const cliffPassed: NewVesting = {
  beneficiary: BOB,
  total: 10n * UNIT,
  schedule: {
    start: NOW - 10 * DAY,
    cliff: NOW - 10 * DAY,
    cliffAmount: 9n * UNIT,
    end: NOW + 100 * DAY,
    curve: {
      kind: 'tranches',
      tranches: [{ time: NOW + 100 * DAY, amount: UNIT }]
    }
  }
};

afterEach(cleanup);

describe('PTD-01: the total claimable at creation, on a batch built by hand', () => {
  it('control: for the schedules the app proposes, the card says exactly what mvxvest releases', async () => {
    const entries = [plain, { ...plain, beneficiary: BOB }];
    expect(truth(entries)).toBe(8n * UNIT);
    const said = totalsSaid(await cardOf(entries));
    expect(said).toEqual({ list: '8', line: '8' });
  });

  it('control: each of these shapes is red on the card, as before', async () => {
    for (const entry of [linearOver, steppedHalf, cliffPassed]) {
      const { inspection } = await cardOf([entry]);
      expect(
        inspection.checks
          .filter((check) => check.tone === 'bad')
          .map((check) => check.text)
          .join('\n')
      ).toMatch(/Do not sign it/);
      cleanup();
    }
  });

  it('next to a linear schedule that is over, the batch total is not short by its whole amount', async () => {
    const entries = [plain, linearOver];
    // 4 of the first vesting, and all 1,000 of the second.
    expect(truth(entries)).toBe(1004n * UNIT);
    const said = totalsSaid(await cardOf(entries));
    expect(said).toEqual({ list: '1,004', line: '1,004' });
  });

  it('next to a stepped schedule half done, the batch total counts that half', async () => {
    const entries = [plain, steppedHalf];
    expect(truth(entries)).toBe(8n * UNIT);
    const said = totalsSaid(await cardOf(entries));
    expect(said).toEqual({ list: '8', line: '8' });
  });

  it('a cliff release that has passed is said, though no tranche has', async () => {
    expect(truth([cliffPassed])).toBe(9n * UNIT);
    const card = await cardOf([cliffPassed]);
    expect(totalsSaid(card)).toEqual({ list: '9', line: '9' });
    expect(card.text).toContain(
      `Claimable as soon as it is created: ${formatUnits(9n * UNIT, 18)} ${TOKEN}`
    );
  });
});
