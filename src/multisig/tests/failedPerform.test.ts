// What a failed carry-out means for the safe (FIN-TXB-07, 5 Dec 2026). The
// records below have the shapes devnet's API gave for failed performs of the
// rehearsal safe on 5 Dec 2026, with the addresses replaced.
jest.mock('multisig/network', () => ({ apiFresh: jest.fn() }));

import { Address } from '@multiversx/sdk-core';
import {
  isPerform,
  kindOfFailedPerform,
  PerformRecord,
  readFailedPerform
} from 'multisig/failedPerform';
import { apiFresh } from 'multisig/network';

const contract = (byte: string) =>
  Address.newFromHex(`00000000000000000500${byte.repeat(22)}`).toBech32();
const SAFE = contract('22');
const PAYEE = contract('33');
const ELSEWHERE = contract('44');
const SIGNER = new Address(new Uint8Array(32).fill(0x11)).toBech32();

const text = (value: string) => Buffer.from(value).toString('base64');
const event = (identifier: string, address: string, ...topics: string[]) => ({
  identifier,
  address,
  topics: topics.map(text)
});
const transfer = (
  sender: string,
  receiver: string,
  value: string,
  identifier?: string
) => ({
  action: 'transfer',
  type: identifier ? 'esdt' : 'egld',
  sender,
  receiver,
  value,
  ...(identifier ? { identifier } : {})
});
const ran = [
  event('performAction', SAFE, 'startPerformAction'),
  event('performAction', SAFE, 'performAsyncCall')
];

describe('kindOfFailedPerform', () => {
  test('the safe refused it itself: nothing changed', () => {
    const record: PerformRecord = {
      status: 'fail',
      logs: {
        events: [
          event('signalError', SAFE, SIGNER, 'quorum has not been reached'),
          event('internalVMErrors', SIGNER, 'performAction')
        ]
      }
    };
    expect(kindOfFailedPerform(record, SAFE)).toBe('whole');
  });

  test("the safe's callback says the call went through: delivered", () => {
    const record: PerformRecord = {
      status: 'fail',
      logs: {
        events: [
          ...ran,
          event('transferValueOnly', SAFE),
          event('callBack', SAFE, 'asyncCallSuccess')
        ]
      },
      results: [
        {
          logs: {
            events: [
              event('signalError', ELSEWHERE, 'not enough gas'),
              event('internalVMErrors', ELSEWHERE, 'noSuchThing')
            ]
          }
        }
      ],
      operations: [
        transfer(SAFE, PAYEE, '1000000000000000'),
        transfer(PAYEE, SAFE, '0')
      ]
    };
    expect(kindOfFailedPerform(record, SAFE)).toBe('delivered');
  });

  test("the safe's callback, in a result, says it was refused: it came back", () => {
    const record: PerformRecord = {
      status: 'fail',
      logs: { events: [...ran, event('ESDTTransfer', SAFE)] },
      results: [
        { logs: { events: [event('signalError', PAYEE, 'refused')] } },
        {
          logs: {
            events: [
              event('ESDTTransfer', PAYEE),
              event('callBack', SAFE, 'asyncCallError'),
              event('completedTxEvent', SAFE)
            ]
          }
        }
      ],
      operations: [
        transfer(SAFE, PAYEE, '1000000000000000000', 'TEST-000000'),
        transfer(PAYEE, SAFE, '1000000000000000000', 'TEST-000000')
      ]
    };
    expect(kindOfFailedPerform(record, SAFE)).toBe('returned');
  });

  test("a payee cannot write the safe's callback: only the safe's own counts", () => {
    const record: PerformRecord = {
      status: 'fail',
      logs: {
        events: [
          ...ran,
          event('callBack', PAYEE, 'asyncCallSuccess'),
          event('callBack', SAFE, 'asyncCallError')
        ]
      }
    };
    expect(kindOfFailedPerform(record, SAFE)).toBe('returned');
    const refused: PerformRecord = {
      status: 'fail',
      logs: {
        events: [
          event('callBack', PAYEE, 'asyncCallSuccess'),
          event('signalError', SAFE, SIGNER, 'quorum has not been reached')
        ]
      }
    };
    expect(kindOfFailedPerform(refused, SAFE)).toBe('whole');
  });

  describe('a transfer-execute, which has no callback: what moved says', () => {
    const executed = (operations: object[]): PerformRecord => ({
      status: 'fail',
      logs: { events: [event('performAction', SAFE, 'startPerformAction')] },
      operations: operations as PerformRecord['operations']
    });

    test('sent and not back: delivered', () => {
      expect(
        kindOfFailedPerform(executed([transfer(SAFE, PAYEE, '5')]), SAFE)
      ).toBe('delivered');
    });

    test('sent and all of it back: it came back', () => {
      expect(
        kindOfFailedPerform(
          executed([transfer(SAFE, PAYEE, '5'), transfer(PAYEE, SAFE, '5')]),
          SAFE
        )
      ).toBe('returned');
    });

    test('only part of it back, or another asset back: delivered', () => {
      expect(
        kindOfFailedPerform(
          executed([transfer(SAFE, PAYEE, '5'), transfer(PAYEE, SAFE, '2')]),
          SAFE
        )
      ).toBe('delivered');
      expect(
        kindOfFailedPerform(
          executed([
            transfer(SAFE, PAYEE, '5'),
            transfer(SAFE, PAYEE, '7', 'TEST-000000'),
            transfer(PAYEE, SAFE, '7', 'TEST-000000')
          ]),
          SAFE
        )
      ).toBe('delivered');
    });

    test('nothing of value sent: the action is used up, nothing moved', () => {
      expect(
        kindOfFailedPerform(
          executed([transfer(SAFE, PAYEE, '0'), transfer(SAFE, SAFE, '9')]),
          SAFE
        )
      ).toBe('usedUp');
    });
  });

  test('a record that shows none of them: no words', () => {
    expect(kindOfFailedPerform({ status: 'fail' }, SAFE)).toBeUndefined();
  });
});

describe('readFailedPerform', () => {
  const HASH = 'ab'.repeat(32);
  const answers = (record: object | Error) =>
    (apiFresh as jest.Mock).mockImplementation(async () => {
      if (record instanceof Error) throw record;
      return record;
    });
  const refusedWhole = {
    txHash: HASH,
    status: 'fail',
    logs: { events: [event('signalError', SAFE, SIGNER, 'no')] }
  };

  test('reads the final record of the hash it was given', async () => {
    answers(refusedWhole);
    expect(await readFailedPerform(HASH, SAFE)).toEqual({
      ready: true,
      kind: 'whole'
    });
    expect(apiFresh).toHaveBeenLastCalledWith(`/transactions/${HASH}`);
  });

  test('not ready: not final yet, results still on their way, another hash, or no answer', async () => {
    for (const record of [
      { ...refusedWhole, status: 'pending' },
      { ...refusedWhole, status: 'success' },
      { ...refusedWhole, pendingResults: true },
      { ...refusedWhole, txHash: 'cd'.repeat(32) },
      new Error('429')
    ]) {
      answers(record);
      expect(await readFailedPerform(HASH, SAFE)).toEqual({ ready: false });
    }
  });
});

test('isPerform knows a carry-out by its data', () => {
  expect(isPerform(text('performAction@0c'))).toBe(true);
  expect(isPerform(text('sign@0c'))).toBe(false);
  expect(isPerform(undefined)).toBe(false);
});
