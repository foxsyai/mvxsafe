/**
 * @jest-environment node
 */
// X-e6b386f494, the token transfers (review of the fix branch, 21 Dec 2026):
// a function called after a token transfer whose receiver is a wallet.
//
// The fix said in a line when a call with a function goes to a wallet, where
// no code runs it. It looked at the action's own receiver and name only: an
// ESDTTransfer names the built-in, so a function after it went unsaid, and
// ESDTNFTTransfer and MultiESDTNFTTransfer, which the safe runs on itself,
// carry their real receiver in their arguments.
//
// Expected: the same line when the receiver the tokens go to is a wallet and
// a function is named after the transfer; none when nothing is named after
// it, or when the receiver is a contract.
jest.mock(
  'multisig/network',
  () => require('../../../multisig/tests/contractsMock').contractsNetworkMock
);

import { Address } from '@multiversx/sdk-core';
import { inspectAction } from 'multisig/inspect';
import { predictSafeAddress } from 'multisig/legacyCalls';
import {
  contract,
  mockAccounts,
  mockTrial
} from '../../../multisig/tests/contractsMock';
import { BOB, CAROL, SAFE } from '../../display/fixtures';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const key = (bech32: string) =>
  Uint8Array.from(Buffer.from(new Address(bech32).toHex(), 'hex'));

const TOKEN = 'TOKEN-123456'; // a placeholder, not a real token
const WALLET = BOB;
const OWNED = predictSafeAddress(CAROL, 7);

const call = (to: string, endpoint: string, args: Uint8Array[]) => ({
  name: 'SendAsyncCall',
  fields: [
    { to, egld_amount: 0n, endpoint_name: u8(endpoint), arguments: args }
  ]
});

const esdtTransfer = (to: string, after: string[]) =>
  call(to, 'ESDTTransfer', [
    u8(TOKEN),
    Uint8Array.of(0x64),
    ...after.map(u8)
  ]);

const nftTransfer = (receiver: string, after: string[]) =>
  call(SAFE, 'ESDTNFTTransfer', [
    u8(TOKEN),
    Uint8Array.of(1),
    Uint8Array.of(1),
    key(receiver),
    ...after.map(u8)
  ]);

const multiTransfer = (receiver: string, after: string[]) =>
  call(SAFE, 'MultiESDTNFTTransfer', [
    key(receiver),
    Uint8Array.of(1),
    u8(TOKEN),
    new Uint8Array(0),
    Uint8Array.of(0x64),
    ...after.map(u8)
  ]);

const saysWallet = async (action: any) =>
  (await inspectAction(action, SAFE)).checks.some(
    (check: any) =>
      check.tone !== 'ok' && /wallet, not a contract/.test(check.text)
  );

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockAccounts[OWNED] = contract({ owner: SAFE, hash: '22'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('controls', () => {
  test('a token sent to a wallet with nothing after it: no wallet line', async () => {
    expect(await saysWallet(esdtTransfer(WALLET, []))).toBe(false);
    expect(await saysWallet(nftTransfer(WALLET, []))).toBe(false);
    expect(await saysWallet(multiTransfer(WALLET, []))).toBe(false);
  });

  test('a function after a transfer to a contract: no wallet line', async () => {
    expect(await saysWallet(esdtTransfer(OWNED, ['deposit']))).toBe(false);
    expect(await saysWallet(nftTransfer(OWNED, ['deposit']))).toBe(false);
    expect(await saysWallet(multiTransfer(OWNED, ['deposit']))).toBe(false);
  });
});

describe('a function after a token transfer to a wallet', () => {
  test('ESDTTransfer to a wallet, then a function', async () => {
    expect(await saysWallet(esdtTransfer(WALLET, ['deposit']))).toBe(true);
  });

  test('ESDTNFTTransfer to a wallet, then a function', async () => {
    expect(await saysWallet(nftTransfer(WALLET, ['deposit']))).toBe(true);
  });

  test('MultiESDTNFTTransfer to a wallet, then a function', async () => {
    expect(await saysWallet(multiTransfer(WALLET, ['deposit']))).toBe(true);
  });
});
