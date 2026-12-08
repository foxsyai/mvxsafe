// PTD-02: a tranche dated in the past that waits behind a cliff still to come
// is no longer said at all. Before this change the card had an amber line for
// every tranche whose date had passed ("its tranche of ... is in the past.
// What it releases vests the moment this is carried out."). Now a tranche
// counts as past only once the cliff has passed too, so on a batch built by
// hand with the cliff an hour ahead the line is gone, the tranche is listed
// with its old date and no mark, and the cliff's own date is nowhere on the
// card (review of PR #47, past tranche dates, 8 Dec 2026).
//
// mvxvest's vested_at (schedule.rs): nothing before the cliff; from the cliff
// on, every tranche dated at or before that second. So 999,990 of 1,000,000
// dated 300 days back, behind a cliff one hour from now, is claimable an hour
// after the card is read, and at creation when the action is carried out
// later than that, which is the usual case for an action that waits for
// signatures. The card stays red for the shape ("its schedule does not start
// at its first tranche. mvxsafe never proposes this."), as before, and red
// does not hold Sign. What it lost is the one line that spoke of time. On
// every other card a past date now carries "(vests at creation)", so a past
// date without the mark reads as one that does not.
//
// Expected: a tranche dated in the past is said on the card whatever the
// cliff, as it was, or the card names the cliff it waits for with its date.
//
// The fix it calls for: keep saying a tranche date that has passed when the
// cliff has not (entryIssues, vestingCard.ts), with when it unlocks, and list
// a cliff that is not the first tranche with its date, as a cliff release is.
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
import { ALICE, SAFE } from '../display/fixtures';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const TOKEN = 'WEGLD-a28c59';
const pin = mvxvestFor('devnet')!;
const NOW = Math.floor(Date.now() / 1000);
const OLD = NOW - 300 * DAY;
const CLIFF = NOW + 3600;
const FAR = NOW + 9 * 365 * DAY;
const when = (seconds: number) =>
  `${new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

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

/** schedule.rs, vested_at, for a schedule of tranches. */
const vestedAt = (schedule: Schedule, total: bigint, t: number): bigint => {
  if (schedule.curve.kind !== 'tranches') throw new Error('tranches only');
  if (t < schedule.cliff) return 0n;
  if (t >= schedule.end) return total;
  let released = 0n;
  for (const tranche of schedule.curve.tranches) {
    if (tranche.time > t) break;
    released += tranche.amount;
  }
  return schedule.cliffAmount + released;
};

/**
 * Built by hand: 999,990 dated 300 days back and 10 in nine years, behind a
 * cliff one hour from now. mvxvest takes it: start <= cliff <= end, no
 * tranche before the start, the last one at the end, the sum right.
 */
const behindCliff: NewVesting = {
  beneficiary: ALICE,
  schedule: {
    ...trancheSchedule([
      { time: OLD, amount: 999_990n * UNIT },
      { time: FAR, amount: 10n * UNIT }
    ]),
    cliff: CLIFF
  }
};

/** The card of the batch, read at NOW: its checks and everything it shows. */
const cardOf = async (entries: NewVesting[]) => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  try {
    const inspection = await inspectAction(
      {
        name: 'SendAsyncCall',
        fields: [
          {
            to: pin.address,
            egld_amount: 0n,
            endpoint_name: Buffer.from('ESDTTransfer'),
            arguments: [
              Buffer.from(TOKEN),
              Buffer.from(
                topEncode(
                  entries.reduce((sum, entry) => sum + entryTotal(entry), 0n)
                )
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
      },
      SAFE
    );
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

afterEach(cleanup);

describe('PTD-02: a tranche in the past behind a cliff still to come', () => {
  it('control: mvxvest releases nothing now, and 999,990 one hour from now', () => {
    const total = entryTotal(behindCliff);
    expect(total).toBe(1_000_000n * UNIT);
    expect(vestedAt(behindCliff.schedule, total, NOW)).toBe(0n);
    expect(vestedAt(behindCliff.schedule, total, CLIFF - 1)).toBe(0n);
    expect(vestedAt(behindCliff.schedule, total, CLIFF)).toBe(999_990n * UNIT);
  });

  it('control: the card is red for the shape and lists the tranche with its date', async () => {
    const card = await cardOf([behindCliff]);
    expect(
      card.inspection.checks
        .filter((check) => check.tone === 'bad')
        .map((check) => check.text)
        .join('\n')
    ).toMatch(/does not start at its first tranche.*Do not sign it/);
    expect(card.text).toContain(`${when(OLD)}: 999,990`);
  });

  it('the card still says that tranche is dated in the past, or names the cliff it waits for', async () => {
    const card = await cardOf([behindCliff]);
    const said = [
      card.text,
      ...card.inspection.checks.map((check) => check.text)
    ].join('\n');
    // `when` gives digits, dashes, a colon and " UTC": nothing a pattern reads
    // as anything but itself.
    expect(said).toMatch(new RegExp(`in the past|${when(CLIFF)}`));
  });
});
