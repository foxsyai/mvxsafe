/**
 * @jest-environment node
 */
// VM hardening v1, live on mainnet since epoch 2313 (3 Dec 2026) and on devnet
// since epoch 7040 (mx-chain-vm-go v1.5.54). The safe's shard now charges
// 1,000 gas (PersistPerByte) for every byte past the first 256 of the data of
// a call the safe sends out (RegisterLegacyAsyncCall). An upgrade from source
// sends upgradeContract@<code>@<metadata>: about 2,000 gas for every byte of
// code, which the budget did not count, so every upgrade from source ran out
// in the safe (mvxvest's sixth audit, 5 Dec 2026, on the node's own VM). A
// transfer-execute to another shard is charged for all of its data, out of the
// 0.3M the multisig keeps for itself (TransferValueExecute).
jest.mock(
  'multisig/network',
  () => require('./contractsMock').contractsNetworkMock
);

import { Address } from '@multiversx/sdk-core';
import { parseGas } from 'components/Pending/ActionChecks';
import {
  asyncDataGas,
  MAX_GAS,
  performPlan,
  TRANSFER_EXECUTE_DATA_LIMIT,
  upgradeDataBytes
} from 'multisig/gas';
import { inspectCall, inspectUpgrade } from 'multisig/inspect';
import { shardOf } from 'multisig/legacyCalls';
import { asyncDataBytesOf } from 'multisig/vesting';
import { SAFE } from '../../__audit__/display/fixtures';
import { contract, mockAccounts, mockTrial } from './contractsMock';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));

/** A contract address in the safe's shard, or in another one. */
const contractIn = (sameShard: boolean) => {
  for (let last = 1; last < 256; last++) {
    const address = Address.newFromHex(
      `00000000000000000500${'5a'.repeat(21)}${last.toString(16).padStart(2, '0')}`
    ).toBech32();
    if ((shardOf(address) === shardOf(SAFE)) === sameShard) return address;
  }
  throw new Error('no address found');
};

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('the charge on what the safe sends out', () => {
  test("mvxvest's 29,464 bytes: 58,949 bytes of data, 58,693,000 gas, as its audit measured", () => {
    expect(upgradeDataBytes(29464)).toBe(58949);
    expect(asyncDataGas(58949)).toBe(58693000n);
  });

  test('its upgrade gets 85.1M, and anything under the 83.0M it needs is refused', () => {
    const plan = performPlan({ name: 'SCUpgradeFromSource', codeBytes: 29464 });
    if (plan.simulate) throw new Error('should be a budget');
    // mvxvest's audit: 26.3M ran out in the safe, 70M to 79M used the action
    // up with too little left for the upgrade, 85M passed.
    expect(plan.gasLimit).toBe(85100000n);
    expect(plan.floor).toBe(83032200n);
    for (const typed of ['26300000', '70000000', '79000000']) {
      expect(parseGas(typed, plan.floor, 'upgrade')).toEqual({
        problem: expect.stringMatching(/cannot cover the upgrade/)
      });
    }
    expect(parseGas('85000000', plan.floor, 'upgrade')).toEqual({
      gas: 85000000n
    });
  });

  test("an upgrade's metadata and arguments are its data too", () => {
    // upgradeContract @ 100 bytes @ 0500 @ 3 bytes
    expect(upgradeDataBytes(100, 2, [3])).toBe(15 + 1 + 200 + 1 + 4 + 1 + 6);
  });

  test('a call: nothing for its first 256 bytes, 1,000 a byte after', () => {
    expect(asyncDataGas(256)).toBe(0n);
    expect(asyncDataGas(257)).toBe(1000n);
    const short = performPlan({
      name: 'SendAsyncCall',
      callNeed: 3800000n,
      dataBytes: 200
    });
    const long = performPlan({
      name: 'SendAsyncCall',
      callNeed: 3800000n,
      dataBytes: 1000
    });
    if (short.simulate || long.simulate) throw new Error('should be budgets');
    expect(short.gasLimit).toBe(19100000n);
    expect(long.parts.data).toBe(744000n);
    expect(long.gasLimit).toBe(19900000n);
  });

  test('a transfer-execute is no async call: its budget carries no such charge', () => {
    const plan = performPlan({
      name: 'SendTransferExecute',
      callNeed: 3800000n,
      dataBytes: 1000
    });
    if (plan.simulate) throw new Error('should be a budget');
    expect(plan.parts.data).toBe(0n);
  });

  test("a vesting's data is its function, then each part as @ and hex", () => {
    expect(asyncDataBytesOf([u8('createBatch'), u8('ab'), u8('')])).toBe(
      11 + 1 + 4 + 1
    );
  });
});

describe('what the card says', () => {
  test('a call with a long argument is budgeted with the charge', async () => {
    const to = contractIn(true);
    mockAccounts[to] = contract({ owner: SAFE, hash: '22'.repeat(32) });
    const inspection = await inspectCall(
      'SendAsyncCall',
      {
        to,
        egld_amount: 0n,
        endpoint_name: u8('setNote'),
        arguments: [new Uint8Array(500)]
      },
      SAFE
    );
    const plan = inspection.perform;
    if (!plan || plan.simulate) throw new Error('should be a budget');
    // setNote @ 1,000 hex characters: 1,008 bytes, 752 past the free 256.
    expect(plan.parts.data).toBe(752000n);
  });

  test('a transfer-execute with a long call to another shard is amber: it will most likely fail whole', async () => {
    const to = contractIn(false);
    mockAccounts[to] = contract({ owner: SAFE, hash: '22'.repeat(32) });
    const longCall = {
      to,
      egld_amount: 0n,
      endpoint_name: u8('setNote'),
      arguments: [new Uint8Array(TRANSFER_EXECUTE_DATA_LIMIT)]
    };
    const inspection = await inspectCall('SendTransferExecute', longCall, SAFE);
    const warning = inspection.checks.find((check) =>
      /most likely fail whatever gas/.test(check.text)
    );
    expect(warning?.tone).toBe('warn');
  });

  test('not for a short one, nor for one in the safe’s shard', async () => {
    for (const [to, size] of [
      [contractIn(false), 10],
      [contractIn(true), TRANSFER_EXECUTE_DATA_LIMIT]
    ] as const) {
      mockAccounts[to] = contract({ owner: SAFE, hash: '22'.repeat(32) });
      const inspection = await inspectCall(
        'SendTransferExecute',
        {
          to,
          egld_amount: 0n,
          endpoint_name: u8('setNote'),
          arguments: [new Uint8Array(size)]
        },
        SAFE
      );
      expect(
        inspection.checks.some((check) =>
          /most likely fail whatever gas/.test(check.text)
        )
      ).toBe(false);
    }
  });

  test('a source too large for one transaction is red', async () => {
    const target = contractIn(false);
    const source = contractIn(true);
    mockAccounts[target] = contract({ owner: SAFE, hash: '33'.repeat(32) });
    mockAccounts[source] = contract({
      owner: SAFE,
      hash: '44'.repeat(32),
      bytes: 260000
    });
    const inspection = await inspectUpgrade(
      [target, 0n, source, Uint8Array.of(0x05, 0x00), []],
      SAFE
    );
    const plan = inspection.perform;
    if (!plan || plan.simulate) throw new Error('should be a budget');
    expect(plan.gasLimit).toBeGreaterThan(MAX_GAS);
    const red = inspection.checks.find((check) =>
      /too large to upgrade to from a safe/.test(check.text)
    );
    expect(red?.tone).toBe('bad');
  });
});
