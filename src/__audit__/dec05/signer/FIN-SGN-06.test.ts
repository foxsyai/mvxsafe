/**
 * @jest-environment node
 *
 * FIN-SGN-06 (medium): deleteContract, the built-in that destroys a contract,
 * is not recognised as a built-in, so a call that permanently removes a
 * contract the safe owns carries no red check — and, because the safe owns it,
 * even a green "the safe owns the contract it calls".
 *
 * Chain fact (mx-chain-vm-go): "deleteContract" is a protocol built-in
 * (vmhost/common.go `DeleteFunctionName`); the VM runs `executeDelete`, which
 * adds the recipient to `DeletedAccounts`, and the node removes the account
 * (mx-chain-go scProcessor.deleteAccounts). The caller must be the owner and
 * the contract upgradeable (`checkUpgradePermission`) — exactly what a safe is
 * for the contracts it owns. Confirmed read-only on devnet: the owner's
 * `deleteContract` on a self-owned multisig-code contract simulates ok, a
 * non-owner's is refused.
 *
 * inspect.ts `PROTOCOL_BUILTINS` lists upgradeContract and ChangeOwnerAddress
 * (both flagged red) but NOT deleteContract. So `builtInChecks('deleteContract',
 * ...)` returns nothing. A proposal SendAsyncCall(to = a contract the safe
 * owns, "deleteContract") reads as an ordinary owner call and is never flagged,
 * though it annihilates that contract. The vesting-owner safe owns the mvxvest
 * contract; a card that lets its board destroy it unwarned is the danger.
 *
 * Correct behaviour, asserted here: deleteContract is flagged red like the
 * other code/ownership built-ins.
 */
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { inspectAction } from 'multisig/inspect';
import {
  contract,
  mockAccounts,
  mockCode,
  mockTrial
} from 'multisig/tests/contractsMock';
import { SAFE, utf8 } from '../../display/fixtures';

// A contract the safe owns (same shard as the safe, owner = safe).
const OWNED = 'erd1qqqqqqqqqqqqqpgq6qr0w0zzyysklfneh32eqp2cf383zc89d8sstnkl60';

const call = (endpoint: string, args: Uint8Array[] = []) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: OWNED,
      egld_amount: 0n,
      endpoint_name: utf8(endpoint),
      arguments: args
    }
  ]
});

beforeEach(() => {
  for (const key of Object.keys(mockAccounts)) delete mockAccounts[key];
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: mockCode('owned') });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

test('control: upgradeContract on an owned contract is flagged red', async () => {
  const { checks } = await inspectAction(
    call('upgradeContract', [utf8('code'), Uint8Array.of(0x05, 0x00)]),
    SAFE
  );
  expect(checks.some((check) => check.tone === 'bad')).toBe(true);
});

test('control: ChangeOwnerAddress on an owned contract is flagged red', async () => {
  const { checks } = await inspectAction(
    call('ChangeOwnerAddress', [new Uint8Array(32).fill(7)]),
    SAFE
  );
  expect(checks.some((check) => check.tone === 'bad')).toBe(true);
});

test('deleteContract, which destroys the contract, must be flagged red too', async () => {
  const { checks } = await inspectAction(call('deleteContract'), SAFE);
  // Today: only a green "Tried ... it works" and a green "The safe owns the
  // contract it calls" — nothing warns that this destroys the contract.
  expect(checks.some((check) => check.tone === 'bad')).toBe(true);
});
