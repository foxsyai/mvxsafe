// F-4ff3ff9950 and X-22fbcc9765 (audit of 21 Dec 2026): token and key
// identifiers of a vesting action shown as the proposer wrote them.
//
// The token of a createBatch and the keys of a cancel are decoded from the
// action's arguments as text, with no check (vesting.js textOf). The details
// under the sentence (VestingDetails.tsx) printed the token and the cancel
// key raw, and the checks of a batch (vestingCard.ts amountIn) put the raw
// token in their lines, a GREEN one included: "It pays exactly what mvxvest
// wants now: 1,000,000 <token>". A right-to-left override or invisible
// characters in that identifier then reorder or hide what the signer reads,
// in a line mvxsafe writes. The label beside it already goes through
// visible(), as does the key in vestingCard's own red line.
//
// Expected: every identifier is written through visible(), and a token that
// is not a valid identifier gets no green line: it is a shape mvxsafe never
// proposes, said in red.
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return { ...base };
});
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => mockFacts.current),
  readVestingOfCancelKey: jest.fn(async () => null)
}));

import '../../display/restoreSetImmediate';
import '@testing-library/jest-dom';
import { render } from '@testing-library/react';
import { VestingDetails } from 'components/Pending/VestingDetails';
import { inspectAction } from 'multisig/inspect';
import { topEncode } from 'multisig/legacyCalls';
import {
  encodeCreateBatchArgs,
  mvxvestFor,
  NewVesting,
  trancheSchedule,
  VestingFacts
} from 'multisig/vesting';
import { ALICE, SAFE } from '../../display/fixtures';

const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const UNIT = 10n ** 18n;
const DAY = 86400;
const RLO = '\u202e'; // RIGHT-TO-LEFT OVERRIDE
const GOOD = 'FOXSY-5d5f3e';
const BAD = `FOX${RLO}SY-5d5f3e`;
const pin = mvxvestFor('devnet')!;
const NOW = Math.floor(Date.now() / 1000);

const facts: VestingFacts = {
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
};
const mockFacts: { current: VestingFacts } = { current: facts };

const entry: NewVesting = {
  beneficiary: ALICE,
  schedule: trancheSchedule([
    { time: NOW + 365 * DAY, amount: 500_000n * UNIT },
    { time: NOW + 2 * 365 * DAY, amount: 500_000n * UNIT }
  ])
};

/** ESDTTransfer of 1,000,000 `token` to the pinned mvxvest, createBatch after it. */
const batchIn = (token: string) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: pin.address,
      egld_amount: 0n,
      endpoint_name: Buffer.from('ESDTTransfer'),
      arguments: [
        Buffer.from(token),
        Buffer.from(topEncode(1_000_000n * UNIT)),
        Buffer.from('createBatch'),
        ...encodeCreateBatchArgs({
          cancelable: true,
          label: 'Grants 2026',
          entries: [entry]
        }).map((arg) => Buffer.from(arg))
      ]
    }
  ]
});

describe('X-22fbcc9765: the checks of a batch', () => {
  test('control: a valid token pays exactly what mvxvest wants, in green', async () => {
    const { checks } = await inspectAction(batchIn(GOOD), SAFE);
    expect(
      checks.some(
        (check) => check.tone === 'ok' && /pays exactly/.test(check.text)
      )
    ).toBe(true);
  });

  test('no line carries the raw identifier', async () => {
    const { checks } = await inspectAction(batchIn(BAD), SAFE);
    expect(checks.some((check) => check.text.includes(RLO))).toBe(false);
  });

  test('no green line names a token that is not a valid identifier', async () => {
    const { checks } = await inspectAction(batchIn(BAD), SAFE);
    expect(
      checks.some((check) => check.tone === 'ok' && /FOX/.test(check.text))
    ).toBe(false);
    expect(
      checks.some((check) => check.tone === 'bad' && !check.advisory)
    ).toBe(true);
  });
});

describe('F-4ff3ff9950: the details under the sentence', () => {
  test('the token of a batch is written through visible()', () => {
    const { container } = render(
      <VestingDetails
        details={{
          kind: 'create',
          contract: pin.address,
          token: BAD,
          decimals: 18,
          cancelable: true,
          label: '',
          entries: [],
          paidToken: 1_000_000n * UNIT,
          paidEgld: 0n
        }}
      />
    );
    expect(container.textContent).not.toContain(RLO);
    expect(container.textContent).toContain('FOX[U+202E]SY-5d5f3e');
  });

  test('the identifier of a cancel key is written through visible()', () => {
    const { container } = render(
      <VestingDetails
        details={{
          kind: 'cancel',
          contract: pin.address,
          keys: [
            {
              identifier: `KEY${RLO}-abcdef-01`,
              vesting: null,
              decimals: null
            }
          ]
        }}
      />
    );
    expect(container.textContent).not.toContain(RLO);
    expect(container.textContent).toContain('KEY[U+202E]-abcdef-01');
  });
});
