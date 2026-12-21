/**
 * @jest-environment node
 */
// X-322b711ba0 (audit of 21 Dec 2026): "upgrade", the second name under which
// the VM replaces a contract's code, is not among the built-ins.
//
// mx-chain-vm-go's execute sends a call to ContractsUpgradeFunctionName to
// executeUpgrade, as it does upgradeContract (execution.go 970-972), and the
// safe, owner of an upgradeable contract, passes the owner check. The card
// knows only "upgradeContract": a proposal of upgrade(<code>, <metadata>) to a
// contract the safe owns read "Call upgrade(0x..., ...) on erd1...", with no
// line saying that the code changes, and the propose form did not refuse the
// name. The value of the constant is not in the node sources read, so this
// rests on the name the network runs in new code ("upgrade", wasmExports.ts).
//
// Expected: said and checked exactly as upgradeContract is, refused by the
// form, red after a token transfer too, and Sign held.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { describeAction } from 'multisig/describe';
import { inspectAction } from 'multisig/inspect';
import { builtInRefusal, predictSafeAddress } from 'multisig/legacyCalls';
import {
  contract,
  mockAccounts,
  mockTrial
} from '../../../multisig/tests/contractsMock';
import { CAROL, SAFE } from '../../display/fixtures';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const OWNED = predictSafeAddress(CAROL, 7);
const CODE = Uint8Array.from(Buffer.from('0061736d01000000', 'hex'));
const METADATA = Uint8Array.of(0x05, 0x00);

const call = (endpoint: string, args: Uint8Array[]) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: OWNED,
      egld_amount: 0n,
      endpoint_name: u8(endpoint),
      arguments: args
    }
  ]
});

const red = (checks: { tone: string; text: string; advisory?: boolean }[]) =>
  checks.filter((check) => check.tone === 'bad' && !check.advisory);

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: '22'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('control: upgradeContract', () => {
  test('is said as a code replacement and refused by the form', async () => {
    expect(
      await describeAction(call('upgradeContract', [CODE, METADATA]), SAFE)
    ).toMatch(/^Replace the code of the contract /);
    expect(builtInRefusal('upgradeContract')).not.toBe('');
  });

  // Held as upgrade is: mvxsafe proposes neither, and its upgrades go through
  // "Upgrade a contract", which copies the code from a source (21 Dec 2026).
  test('a red line says the code is replaced, and Sign is held', async () => {
    const inspection = await inspectAction(
      call('upgradeContract', [CODE, METADATA]),
      SAFE
    );
    expect(
      red(inspection.checks).some((check) =>
        /replaces the contract's code/.test(check.text)
      )
    ).toBe(true);
    expect(inspection.hold).toBe(true);
  });
});

describe('X-322b711ba0: upgrade', () => {
  test('the sentence says the code is replaced', async () => {
    expect(
      await describeAction(call('upgrade', [CODE, METADATA]), SAFE)
    ).toMatch(/^Replace the code of the contract /);
  });

  test('a red line says the code is replaced, and Sign is held', async () => {
    const inspection = await inspectAction(
      call('upgrade', [CODE, METADATA]),
      SAFE
    );
    expect(
      red(inspection.checks).some((check) =>
        /replaces the contract's code/.test(check.text)
      )
    ).toBe(true);
    expect(inspection.hold).toBe(true);
  });

  test('the propose form refuses the name', () => {
    expect(builtInRefusal('upgrade')).not.toBe('');
  });

  test('named after a token transfer, it is red as a built-in', async () => {
    const inspection = await inspectAction(
      call('ESDTTransfer', [
        u8('TOKEN-123456'),
        Uint8Array.of(0x64),
        u8('upgrade'),
        CODE,
        METADATA
      ]),
      SAFE
    );
    expect(
      red(inspection.checks).some((check) =>
        /calls upgrade, a built-in/.test(check.text)
      )
    ).toBe(true);
  });
});
