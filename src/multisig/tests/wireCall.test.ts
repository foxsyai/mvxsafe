/**
 * @jest-environment node
 */
// A function name with "@" in it (audit FIN-CAL-01, 5 Dec 2026). The safe
// sends a call as name@hexarg@hexarg and the receiving node splits that line
// on "@" again, so whatever follows an "@" in the stored name is read as
// arguments. The card says the call the network runs, every check reads that
// call, and Sign and Carry it out are held.
jest.mock(
  'multisig/network',
  () => require('./contractsMock').contractsNetworkMock
);

import { Address } from '@multiversx/sdk-core';
import { describeAction } from 'multisig/describe';
import { inspectAction } from 'multisig/inspect';
import { wireCall } from 'multisig/wireCall';
import { BOB, SAFE } from '../../__audit__/display/fixtures';
import { contract, mockAccounts, mockTrial } from './contractsMock';

const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const hex = (text: string) => Buffer.from(text).toString('hex');
const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (data: Uint8Array) => Buffer.from(data).toString();
const DO_NOT_SIGN = 'Do not sign without checking it in the explorer.';
const TOKEN = 'TOKEN-123456';

const call = (
  to: string,
  endpoint: string | Uint8Array,
  args: Uint8Array[] = [],
  name: 'SendAsyncCall' | 'SendTransferExecute' = 'SendAsyncCall'
) => ({
  name,
  fields: [
    {
      to,
      egld_amount: 0n,
      endpoint_name: typeof endpoint === 'string' ? u8(endpoint) : endpoint,
      arguments: args
    }
  ]
});

const occurrences = (whole: string, part: string) =>
  whole.split(part).length - 1;

beforeEach(() => {
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('wireCall reads the name as the receiving node does', () => {
  test('a clean name is left as it is', () => {
    const args = [bytes(1)];
    const wire = wireCall(u8('setFee'), args);
    expect(text(wire.endpoint)).toBe('setFee');
    expect(wire.args).toBe(args);
    expect(wire.carried).toBe(0);
    expect(wire.unreadable).toBe(false);
  });

  test('the parts after "@" are hex arguments, ahead of the stored ones', () => {
    const wire = wireCall(u8(`ESDTTransfer@${hex(TOKEN)}`), [bytes(0x64)]);
    expect(text(wire.endpoint)).toBe('ESDTTransfer');
    expect(wire.args.map((arg) => Buffer.from(arg).toString('hex'))).toEqual([
      hex(TOKEN),
      '64'
    ]);
    expect(wire.carried).toBe(1);
    expect(wire.unreadable).toBe(false);
  });

  test('hex in capitals, and an empty part, are read as a node reads them', () => {
    const wire = wireCall(u8('f@0A@@'), []);
    expect(text(wire.endpoint)).toBe('f');
    expect(wire.args.map((arg) => Array.from(arg))).toEqual([[10], [], []]);
    expect(wire.carried).toBe(3);
    expect(wire.unreadable).toBe(false);
  });

  test.each([
    ['an odd number of digits', u8('f@abc')],
    ['a part that is not hex', u8('f@zz')],
    ['no function before the "@"', u8('@64')],
    ['bytes that are not text', Uint8Array.from([0x66, 0x40, 0xc3, 0xa9])]
  ])('%s is unreadable', (_, endpoint) => {
    const wire = wireCall(endpoint, []);
    expect(wire.unreadable).toBe(true);
    expect(wire.carried).toBeGreaterThan(0);
  });
});

describe('the card says the call the network runs, and holds it', () => {
  for (const name of ['SendAsyncCall', 'SendTransferExecute'] as const) {
    test(`${name}: a token transfer hidden in the name`, async () => {
      const action = call(BOB, `ESDTTransfer@${hex(TOKEN)}@64`, [], name);
      const sentence = await describeAction(action, SAFE);
      expect(sentence).toMatch(new RegExp(`^Send .*${TOKEN}.* to ${BOB}`));
      expect(sentence).toMatch(/hides 2 arguments after "@"/);
      expect(occurrences(sentence, DO_NOT_SIGN)).toBe(1);

      const inspection = await inspectAction(action, SAFE);
      expect(inspection.hold).toBe(true);
      expect(inspection.failed).toBeUndefined();
      const red = inspection.checks.filter((check) => check.tone === 'bad');
      expect(red.map((check) => check.text).join(' ')).toMatch(
        /hides 2 arguments after "@"\. The network runs ESDTTransfer with them.*ESDTTransfer is a built-in function of the network/
      );
    });
  }

  test('the same transfer named cleanly is not held', async () => {
    const inspection = await inspectAction(
      call(BOB, 'ESDTTransfer', [u8(TOKEN), bytes(0x64)]),
      SAFE
    );
    expect(inspection.hold).toBeUndefined();
    expect(inspection.checks.some((check) => check.tone === 'bad')).toBe(false);
  });

  test('a hidden hand-over of the safe gets the sentence and the red check it has when named cleanly', async () => {
    const owner = Buffer.from(new Address(BOB).getPublicKey()).toString('hex');
    const action = call(SAFE, `ChangeOwnerAddress@${owner}`);
    const sentence = await describeAction(action, SAFE);
    expect(sentence).toMatch(new RegExp(`^Hand THIS SAFE over to ${BOB}`));
    expect(sentence).toMatch(/hides 1 argument after "@"/);
    expect(occurrences(sentence, DO_NOT_SIGN)).toBe(1);

    const inspection = await inspectAction(action, SAFE);
    expect(inspection.hold).toBe(true);
    const texts = inspection.checks.map((check) => check.text).join(' ');
    expect(texts).toMatch(/hides 1 argument after "@"/);
    expect(texts).toMatch(/This hands THIS SAFE to a new owner/);
  });

  test('a name no node can read is said as unreadable, red, and held', async () => {
    const action = call(BOB, 'ESDTTransfer@zz');
    const sentence = await describeAction(action, SAFE);
    expect(sentence).toBe(
      `Unreadable call to ${BOB}: its function name has "@" in it, followed by 1 argument that no node can read. ${DO_NOT_SIGN}`
    );
    const inspection = await inspectAction(action, SAFE);
    expect(inspection.hold).toBe(true);
    expect(
      inspection.checks.some(
        (check) => check.tone === 'bad' && /no node can read/.test(check.text)
      )
    ).toBe(true);
  });

  test('the trial is the line the safe sends, byte for byte', async () => {
    const sent: string[] = [];
    mockTrial.answer = async (transaction: any) => {
      sent.push(Buffer.from(transaction.data).toString());
      return { gasLimit: 3_800_000 };
    };
    await inspectAction(
      call(BOB, `ESDTTransfer@${hex(TOKEN)}`, [bytes(0x64)]),
      SAFE
    );
    expect(sent.some((data) => data.endsWith(`@${hex(TOKEN)}@64`))).toBe(true);
  });
});
