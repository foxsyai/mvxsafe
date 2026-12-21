// F-7a27aa6182 (audit of 21 Dec 2026): the toast of a failed performAction
// gives up after four looks and says only "failed", though the payment may
// have left the safe.
//
// A carry-out the nodes call failed is held back until the API's record says
// which kind of failure it was (FIN-TXB-07). After WORD_LOOKS looks, about
// nine seconds, the toast settles with the network's reason alone, and the
// settler stops watching it: when the record turns final later and says the
// call went through, nothing tells the board, who can propose and sign the
// same payment again.
//
// The plain title at the fourth look is pinned by the settler's own test (see
// src/helpers/tests/settleTrackedTransactions.test.ts). Expected here: after
// it, the settler keeps looking for the record alone, and once it says what
// happened the toast is shown again with those words; the session is not
// failed a second time, and the looking ends after GIVE_UP_MS.
jest.mock('axios', () => {
  const get = jest.fn();
  const post = jest.fn();
  const interceptors = {
    request: { use: () => 0, eject: () => undefined },
    response: { use: () => 0, eject: () => undefined }
  };
  const instance = { get, post, interceptors, defaults: {} };
  const create = () => instance;
  return {
    __esModule: true,
    default: { ...instance, create },
    get,
    post,
    create
  };
});
jest.mock('multisig/network', () => ({
  apiFresh: jest.fn(),
  gatewayFresh: jest.fn()
}));

import { removeTransactionToast } from '@multiversx/sdk-dapp/out/store/actions/toasts/toastsActions';
import { getState } from '@multiversx/sdk-dapp/out/store/store';
import {
  createSettler,
  GIVE_UP_MS,
  LOOK_EVERY_MS,
  NetworkAnswer,
  openSettledSession,
  QUICK_LOOK_MS,
  WORD_LOOKS
} from 'helpers/settleTrackedTransactions';

const SAFE = 'erd1qqqqqqqqqqqqqpgqvhmkludyju7m9acwpfchadgeux9h0xa2mg8s523mc5';
const SIGNER = 'erd1v6zzkkmhhq9vrtyedy0xwmzdnme8tzj5pvcvlnrys87zmkunxezsvh4kq3';

let lastHash = 0x7a270000;
const newHash = () => (lastHash++).toString(16).padStart(64, '0');
let wall = 1_900_000_000_000;
jest.spyOn(Date, 'now').mockImplementation(() => wall);
let clock = 0;

const network = new Map<string, NetworkAnswer | null>();
const read = jest.fn(async (hash: string) => network.get(hash) ?? null);
const failedPerform = jest.fn();
const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);

let settler: ReturnType<typeof createSettler>;
beforeEach(() => {
  network.clear();
  failedPerform.mockReset();
  clock = 0;
  settler = createSettler({
    read,
    failedPerform,
    now: () => clock,
    wallNow: () => wall,
    soon: jest.fn()
  });
});
afterEach(() => settler.stop());
afterAll(() => errors.mockRestore());

const carriedOut = () => {
  const hash = newHash();
  wall += 1000;
  const onFail = jest.fn(async () => undefined);
  const sessionId = openSettledSession(
    [
      {
        hash,
        status: 'pending',
        sender: SIGNER,
        receiver: SAFE,
        nonce: 100,
        value: '0',
        gasLimit: 30_000_000,
        gasPrice: 1_000_000_000,
        chainID: 'D',
        version: 2,
        data: Buffer.from('performAction@0c').toString('base64')
      } as any
    ],
    {
      transactionsDisplayInfo: {
        processingMessage: 'Carrying out action 12...',
        errorMessage: 'Carrying out action 12 failed',
        successMessage: 'Carrying out action 12 done'
      },
      onFail
    }
  );
  network.set(hash, { status: 'fail', returnMessage: 'not enough gas' });
  return { hash, sessionId, onFail };
};

const session = (sessionId: string) => getState().transactions[sessionId];
const title = (sessionId: string) =>
  session(sessionId).transactionsDisplayInfo?.errorMessage;
const toastShown = (sessionId: string) =>
  getState().toasts.transactionToasts.some(
    ({ toastId }) => toastId === sessionId
  );

/** The looks until the toast settles without the words. */
const settlePlain = async (sessionId: string) => {
  for (let look = 0; look < WORD_LOOKS; look++) {
    await settler.tick();
    clock += QUICK_LOOK_MS;
  }
  expect(String(session(sessionId).status)).toBe('fail');
  expect(title(sessionId)).toBe(
    'Carrying out action 12 failed: not enough gas'
  );
};

describe('F-7a27aa6182: a failed carry-out is corrected once its record says it paid', () => {
  it('the toast comes back with what happened, once the record is final', async () => {
    const { sessionId, hash, onFail } = carriedOut();
    failedPerform.mockResolvedValue({ ready: false });
    await settlePlain(sessionId);
    // The toast closed itself meanwhile.
    removeTransactionToast(sessionId);

    failedPerform.mockResolvedValue({ ready: true, kind: 'delivered' });
    clock += LOOK_EVERY_MS;
    await settler.tick();
    expect(failedPerform).toHaveBeenLastCalledWith(hash, SAFE);
    expect(title(sessionId)).toBe(
      "Carrying out action 12 failed: not enough gas. The safe's call went through: what it sent is gone and the action is used up. Check the balances before proposing it again."
    );
    expect(toastShown(sessionId)).toBe(true);
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  it('stops looking after GIVE_UP_MS', async () => {
    const { sessionId } = carriedOut();
    failedPerform.mockResolvedValue({ ready: false });
    await settlePlain(sessionId);
    for (let at = 0; at <= GIVE_UP_MS; at += LOOK_EVERY_MS) {
      clock += LOOK_EVERY_MS;
      await settler.tick();
    }
    const asked = failedPerform.mock.calls.length;
    clock += LOOK_EVERY_MS;
    await settler.tick();
    expect(failedPerform.mock.calls.length).toBe(asked);
    expect(title(sessionId)).toBe(
      'Carrying out action 12 failed: not enough gas'
    );
  });
});
