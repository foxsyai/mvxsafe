/**
 * @jest-environment node
 */
// F-a168150fbe (audit of 21 Dec 2026): the sentence of a MultiESDTNFTTransfer
// reads every token it names.
//
// describeOnItself reads each token's decimals (/tokens or /collections) to
// write its amount, with no limit on how many. An action has room for
// hundreds of well-formed identifiers of tokens that do not exist: every
// pending list waits for each card's sentence, the reads go through the one
// paced queue, and a 404 is not cached, so the page waits minutes on every
// load.
//
// Expected: the first few tokens read, the rest named by identifier and amount
// in base units without a read, a line that says their decimals were not read,
// and Sign held, since a decimal not read can change the amount a signer reads.
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return {
    ...base,
    api: async (path: string) => {
      if (/^\/(tokens|collections)\//.test(path)) mockReads.tokens++;
      return base.api(path);
    }
  };
});

import { Address } from '@multiversx/sdk-core';
import { describeAction } from 'multisig/describe';
import { inspectAction } from 'multisig/inspect';
import {
  contract,
  mockAccounts,
  mockTrial
} from '../../../multisig/tests/contractsMock';
import { BOB, SAFE } from '../../display/fixtures';

const mockReads = { tokens: 0 };
const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const key = (bech32: string) =>
  Uint8Array.from(Buffer.from(new Address(bech32).toHex(), 'hex'));
const tokenId = (at: number) => `TKN-${at.toString(16).padStart(6, '0')}`;

/** MultiESDTNFTTransfer on the safe of `count` tokens, 100 base units each, to Bob. */
const tokens = (count: number) => ({
  name: 'SendAsyncCall',
  fields: [
    {
      to: SAFE,
      egld_amount: 0n,
      endpoint_name: u8('MultiESDTNFTTransfer'),
      arguments: [
        key(BOB),
        Uint8Array.of(count),
        ...Array.from({ length: count }, (_, at) => at + 1).flatMap((at) => [
          u8(tokenId(at)),
          new Uint8Array(0),
          Uint8Array.of(0x64)
        ])
      ]
    }
  ]
});

beforeEach(() => {
  mockReads.tokens = 0;
  mockAccounts[SAFE] = contract({ owner: SAFE, hash: '11'.repeat(32) });
  mockTrial.answer = async () => ({ gasLimit: 3_800_000 });
});

describe('control: a few tokens', () => {
  test('each is read, and nothing is said unread or held', async () => {
    const sentence = await describeAction(tokens(2), SAFE);
    expect(mockReads.tokens).toBe(2);
    expect(sentence).not.toMatch(/not read/);
    const inspection = await inspectAction(tokens(2), SAFE);
    expect(
      inspection.checks.some((check) => /not read/.test(check.text))
    ).toBe(false);
    expect(inspection.hold).toBeUndefined();
  });
});

describe('F-a168150fbe: forty tokens', () => {
  test('the sentence reads a few and still names every token', async () => {
    const sentence = await describeAction(tokens(40), SAFE);
    expect(mockReads.tokens).toBeLessThanOrEqual(10);
    for (let at = 1; at <= 40; at++) expect(sentence).toContain(tokenId(at));
    expect(sentence).toMatch(/not read/);
  });

  test('a line says the decimals were not read, and Sign is held', async () => {
    const inspection = await inspectAction(tokens(40), SAFE);
    expect(
      inspection.checks.some(
        (check) => check.tone !== 'ok' && /not read/.test(check.text)
      )
    ).toBe(true);
    expect(inspection.hold).toBe(true);
  });
});
