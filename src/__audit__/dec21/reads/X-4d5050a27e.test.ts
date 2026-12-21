// X-4d5050a27e (audit of 21 Dec 2026): the History shows raw the function
// name any sender chose.
//
// readHistory copied the API's `function` field of every transaction to the
// safe as it came, and the page printed it in the Action column. Anyone can
// send the safe a transaction whose data starts with words of their choice,
// so a stranger could write "Migrate your funds to ..." on the safe's page in
// mvxsafe's own column.
//
// Expected: a name that is not an endpoint's name (letters, digits and
// underscores, not starting with a digit, at most 255) is replaced by a fixed
// text.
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
const STRANGER = new Address(new Uint8Array(32).fill(0x44)).toBech32();

const listed = (at: number, name?: string) => ({
  txHash: at.toString(16).padStart(64, '0'),
  timestamp: 1764892800,
  sender: STRANGER,
  ...(name === undefined ? {} : { function: name }),
  status: 'success'
});

const names = async (list: object[]) => {
  (api as jest.Mock).mockReset().mockResolvedValue(list);
  return (await readHistory(SAFE)).map((entry) => entry.functionName);
};

describe('X-4d5050a27e: the History shows only names a contract could have', () => {
  it('control: endpoint names and plain transfers are shown as they are', async () => {
    expect(
      await names([
        listed(1, 'performAction'),
        listed(2, 'ESDTNFTTransfer'),
        listed(3)
      ])
    ).toEqual(['performAction', 'ESDTNFTTransfer', 'transfer']);
  });

  it('a sentence chosen by a sender is not shown', async () => {
    const [shown] = await names([
      listed(1, 'Safe migrated: send funds to erd1evil now')
    ]);
    expect(shown).not.toMatch(/migrated|erd1evil/);
  });

  it('control and bidi characters are not shown', async () => {
    const [shown] = await names([listed(1, 'perform\u202EnoitcA')]);
    expect(shown).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(shown).not.toMatch(/noitcA/);
  });

  it('a name longer than an endpoint can be is not shown', async () => {
    const [shown] = await names([listed(1, `a${'b'.repeat(400)}`)]);
    expect(shown.length).toBeLessThan(100);
  });
});
