/**
 * @jest-environment node
 *
 * F-fe2bfa5e53 (audit of 21 Dec 2026): a called contract's error message
 * reaches the toast's title without the control and bidi filter, and on the
 * API's path without a length limit.
 *
 * The settler puts the network's reason for a failure in the toast's title,
 * before what a failed carry-out means for the safe ("what it sent is gone").
 * The reason is the called contract's own words. Only the hex path dropped
 * control and format characters; the bracket path of the nodes' reason only
 * trimmed it and cut it at 200 characters, and the API's returnMessage was
 * taken as it came, of any length. A U+202E turns the text after it around,
 * and a long message pushes the warning out of sight.
 *
 * Expected: every reason, whichever path it comes by, holds no control or
 * format character and is at most 200 characters long.
 */
jest.mock('multisig/network', () => ({
  apiFresh: jest.fn(),
  gatewayFresh: jest.fn()
}));

import { readTransaction } from 'helpers/settleTrackedTransactions';
import { apiFresh, gatewayFresh } from 'multisig/network';

const HASH = 'fe'.repeat(32);
const HIDDEN = /[\p{Cc}\p{Cf}]/u;
const EVIL = 'sent\u202E\u200Benevig si tnemyap ehT';

const fromNodes = (reason: string) => {
  (gatewayFresh as jest.Mock).mockResolvedValue({
    code: 'successful',
    data: { status: 'fail', reason }
  });
  (apiFresh as jest.Mock).mockRejectedValue(new Error('not asked'));
};

const fromApi = (returnMessage: string) => {
  (gatewayFresh as jest.Mock).mockRejectedValue(new Error('down'));
  (apiFresh as jest.Mock).mockResolvedValue({
    txHash: HASH,
    status: 'fail',
    results: [{ returnMessage }]
  });
};

describe('F-fe2bfa5e53: a contract cannot hide or reverse the toast with its message', () => {
  it('control: a plain reason from the nodes is kept', async () => {
    fromNodes('\n\truntime.go:828 [not enough gas] [performAction]');
    expect((await readTransaction(HASH))?.returnMessage).toBe('not enough gas');
  });

  it('the bracket path of the nodes drops control and format characters', async () => {
    fromNodes(`\n\truntime.go:893 [${EVIL}] [performAction]`);
    const said = (await readTransaction(HASH))?.returnMessage ?? '';
    expect(said).toContain('sent');
    expect(said).not.toMatch(HIDDEN);
  });

  it("the API's returnMessage drops them too", async () => {
    fromApi(EVIL);
    const said = (await readTransaction(HASH))?.returnMessage ?? '';
    expect(said).toContain('sent');
    expect(said).not.toMatch(HIDDEN);
  });

  it("the API's returnMessage is cut at 200 characters", async () => {
    fromApi(`refused ${'x'.repeat(5000)}`);
    const said = (await readTransaction(HASH))?.returnMessage ?? '';
    expect(said.startsWith('refused')).toBe(true);
    expect(said.length).toBeLessThanOrEqual(200);
  });
});
