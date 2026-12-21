/**
 * @jest-environment node
 *
 * X-74268e8135 and X-a729e30236 (audit of 21 Dec 2026): a createBatch with
 * many contract beneficiaries puts one read for each in the shared queue at
 * once, before its size is checked.
 *
 * The checks of a vesting card read, for every distinct contract among the
 * beneficiaries, whether it is payable by contracts (VBD-02):
 * readPayableContracts asked for all of them with Promise.all. A proposal can
 * hold about 120 entries, so a page of such cards put thousands of reads ahead
 * of every other card's checks, and mvxvest refuses a batch of more than 49
 * anyway, which the card says only after the reads.
 *
 * Expected: more distinct contracts than mvxvest takes in one batch are not
 * read at all (the batch is refused whatever they answer), and the others are
 * read two at a time.
 */
jest.mock('multisig/network', () => {
  const base = require('../../display/fixtures').networkMock;
  return {
    ...base,
    api: async (path: string) => {
      if (!/^\/accounts\//.test(path)) return base.api(path);
      mockReads.asked++;
      mockReads.waiting++;
      mockReads.mostWaiting = Math.max(
        mockReads.mostWaiting,
        mockReads.waiting
      );
      await new Promise((resolve) => setTimeout(resolve, 2));
      mockReads.waiting--;
      return { isPayableBySmartContract: true };
    }
  };
});

import { Address } from '@multiversx/sdk-core';
import { mvxvestFor, VESTING_LIMITS } from 'multisig/vesting';
import { readPayableContracts } from 'multisig/vestingReads';
import { SAFE } from '../../display/fixtures';

const pin = mvxvestFor('devnet')!;
const mockReads = { asked: 0, waiting: 0, mostWaiting: 0 };

const contracts = (count: number) =>
  Array.from({ length: count }, (_, at) =>
    Address.newFromHex(
      `00000000000000000500${(at + 1).toString(16).padStart(44, '0')}`
    ).toBech32()
  );

beforeEach(() => {
  mockReads.asked = 0;
  mockReads.waiting = 0;
  mockReads.mostWaiting = 0;
});

describe('X-74268e8135: the beneficiaries of a batch do not fill the queue', () => {
  it('control: every payable contract of a batch mvxvest takes is found', async () => {
    const some = contracts(10);
    expect(await readPayableContracts(pin, SAFE, some)).toEqual(some);
    expect(mockReads.asked).toBe(10);
  });

  it('more contracts than mvxvest takes in one batch are not read', async () => {
    await readPayableContracts(
      pin,
      SAFE,
      contracts(VESTING_LIMITS.contractBatch + 71)
    );
    expect(mockReads.asked).toBe(0);
  });

  it('the others are read two at a time', async () => {
    await readPayableContracts(pin, SAFE, contracts(40));
    expect(mockReads.asked).toBe(40);
    expect(mockReads.mostWaiting).toBeLessThanOrEqual(2);
  });
});
