// The History says which kind a failed carry-out was (FIN-TXB-08, 5 Dec 2026):
// readHistory looks up the record of each failed performAction, through the
// cache, and of nothing else.
jest.mock('multisig/network', () => ({
  ...jest.requireActual('multisig/network'),
  api: jest.fn()
}));

import { Address } from '@multiversx/sdk-core';
import { api } from 'multisig/network';
import { readHistory } from 'multisig/reads';

const SAFE = Address.newFromHex(
  `00000000000000000500${'22'.repeat(22)}`
).toBech32();
const SIGNER = new Address(new Uint8Array(32).fill(0x11)).toBech32();
const text = (value: string) => Buffer.from(value).toString('base64');
const hash = (byte: string) => byte.repeat(32);

const listed = (txHash: string, functionName: string, status: string) => ({
  txHash,
  timestamp: 1764892800,
  sender: SIGNER,
  function: functionName,
  status
});

const records: Record<string, object> = {
  [hash('a1')]: {
    txHash: hash('a1'),
    status: 'fail',
    logs: {
      events: [
        {
          identifier: 'performAction',
          address: SAFE,
          topics: [text('startPerformAction')]
        },
        {
          identifier: 'callBack',
          address: SAFE,
          topics: [text('asyncCallSuccess')]
        }
      ]
    }
  }
};

const answer = (list: object[]) =>
  (api as jest.Mock).mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith(`/accounts/${SAFE}/transactions`)) return list;
    const asked = path.split('/')[2];
    if (records[asked]) return records[asked];
    throw new Error(`${path} answered 404`);
  });

test('a failed carry-out gets its kind; one that cannot be read stays plainly failed', async () => {
  answer([
    listed(hash('a1'), 'performAction', 'fail'),
    listed(hash('b2'), 'performAction', 'fail'),
    listed(hash('c3'), 'performAction', 'success'),
    listed(hash('d4'), 'sign', 'fail')
  ]);
  const entries = await readHistory(SAFE);
  expect(entries.map(({ status, failedAs }) => [status, failedAs])).toEqual([
    ['fail', 'delivered'],
    ['fail', undefined],
    ['success', undefined],
    ['fail', undefined]
  ]);
  const asked = (api as jest.Mock).mock.calls.map(([path]) => path);
  expect(asked).toContain(`/transactions/${hash('a1')}`);
  expect(asked).toContain(`/transactions/${hash('b2')}`);
  expect(asked).not.toContain(`/transactions/${hash('c3')}`);
  expect(asked).not.toContain(`/transactions/${hash('d4')}`);
});

test('at most eight are looked up per read', async () => {
  answer(
    Array.from({ length: 12 }, (_, at) =>
      listed(at.toString(16).padStart(64, '0'), 'performAction', 'fail')
    )
  );
  await readHistory(SAFE);
  const lookups = (api as jest.Mock).mock.calls.filter(([path]) =>
    String(path).startsWith('/transactions/')
  );
  expect(lookups).toHaveLength(8);
});
