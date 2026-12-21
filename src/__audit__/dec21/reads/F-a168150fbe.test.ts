/**
 * @jest-environment node
 *
 * F-a168150fbe (audit of 21 Dec 2026): an action with hundreds of tokens that
 * do not exist keeps the pending list busy for minutes.
 *
 * The sentence of a MultiESDTNFTTransfer reads each token's decimals from the
 * API, one read per token (describe.ts). The API answers 404 for a token that
 * does not exist, and the queue remembered only answers that came back: every
 * card, every Refresh within the cache's two minutes and every repeat of the
 * same identifier in one action asked again, at four reads a second.
 *
 * Expected, for the part that lives in network.ts: a 404 for a token or a
 * collection is remembered like an answer, for the same time, and dropped by
 * a Refresh; a 404 for anything else (a transaction not indexed yet, an
 * account being created) is asked again. The cap on reads per sentence
 * belongs in describe.ts and is not tested here.
 */
import { api, apiFresh, clearCache } from 'multisig/network';

const fetchMock = jest.fn(
  async (url: string) =>
    ({
      ok: false,
      status: 404,
      text: async () => `${url} not found`,
      json: async () => ({})
    }) as unknown as Response
);

beforeAll(() => {
  (globalThis as any).fetch = fetchMock;
});
beforeEach(() => {
  clearCache();
  fetchMock.mockClear();
});

const asked = (part: string) =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes(part)).length;

describe('F-a168150fbe: a token the API does not know is asked once', () => {
  it('a missing token is remembered', async () => {
    await expect(api('/tokens/NOPE-000001')).rejects.toThrow(/404/);
    await expect(api('/tokens/NOPE-000001')).rejects.toThrow(/404/);
    expect(asked('/tokens/NOPE-000001')).toBe(1);
  });

  it('a missing collection is remembered', async () => {
    await expect(api('/collections/NOPE-000002')).rejects.toThrow(/404/);
    await expect(api('/collections/NOPE-000002')).rejects.toThrow(/404/);
    expect(asked('/collections/NOPE-000002')).toBe(1);
  });

  it('control: a Refresh and a fresh read ask again', async () => {
    await expect(api('/tokens/NOPE-000003')).rejects.toThrow(/404/);
    clearCache();
    await expect(api('/tokens/NOPE-000003')).rejects.toThrow(/404/);
    await expect(apiFresh('/tokens/NOPE-000003')).rejects.toThrow(/404/);
    expect(asked('/tokens/NOPE-000003')).toBe(3);
  });

  it('control: a transaction not found yet is asked again', async () => {
    const path = `/transactions/${'ab'.repeat(32)}`;
    await expect(api(path)).rejects.toThrow(/404/);
    await expect(api(path)).rejects.toThrow(/404/);
    expect(asked(path)).toBe(2);
  });
});
