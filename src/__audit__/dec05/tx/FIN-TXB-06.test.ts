// FIN-TXB-06: a send answered with a 502, 503 or 504 is reported as "did not
// go through" without asking the network, though the transaction may be in.
//
// sendSigned asks the network whether it holds a transaction when the answer
// to the send was lost (TXB-03, 1 Nov 2026), and only then decides between
// "sent" and winding the nonce back. What counts as lost is decided by the
// words of the failure: timeout, network error, failed to fetch, socket hang
// up, ECONN. An answer from something in front of the API, a 502 or 503 page,
// or a 504 that is not worded "timeout", is none of these: axios says "Request
// failed with status code 502". Such an answer says nothing about whether the
// transaction behind it was accepted. Yet the app winds the nonce back and the
// page says "That did not go through", while the signature, the perform or the
// deploy of a new safe runs. For a new safe that is TXB-03 again: it exists at
// an address the person is never shown, still in the deployer's hands.
//
// Correct behaviour: only an answer of the network that says no (a 4xx with
// its reason) means "not sent". After any other failure the network is asked
// for the hash, as it already is after a timeout; if it holds the transaction,
// it is tracked as sent and the nonce stays past it.
//
// Real here: mvxsafe's signAction, signOnly, sendSigned and trackSent, sdk-dapp's
// DappProvider, TransactionManager (its send and its error handling) and store.
// Fakes: the wallet and the API. Nothing touches a network.
jest.mock('axios', () => {
  const get = jest.fn(async () => ({ data: [] }));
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
jest.mock('@multiversx/sdk-dapp/out/utils/account/fetchAccount', () => ({
  fetchAccount: jest.fn(async ({ address }: { address: string }) => ({
    address,
    nonce: 10,
    balance: '1000000000000000000',
    isGuarded: false,
    shard: 1,
    username: ''
  }))
}));
jest.mock('multisig/network', () => ({
  chainId: 'D',
  forget: () => undefined,
  api: jest.fn(),
  apiFresh: jest.fn(),
  gatewayFresh: jest.fn(),
  networkProvider: {
    getAccount: async () => ({ nonce: 10n }),
    estimateTransactionCost: async () => ({ gasLimit: 5000000 })
  }
}));

import {
  Address,
  Transaction,
  TransactionComputer
} from '@multiversx/sdk-core';
import { getAccount } from '@multiversx/sdk-dapp/out/methods/account/getAccount';
import { DappProvider } from '@multiversx/sdk-dapp/out/providers/DappProvider/DappProvider';
import { setAccountProvider } from '@multiversx/sdk-dapp/out/providers/helpers/accountProvider';
import {
  setAccount,
  setAccountNonce
} from '@multiversx/sdk-dapp/out/store/actions/account/accountActions';
import { loginAction } from '@multiversx/sdk-dapp/out/store/actions/sharedActions/sharedActions';
import { getState, getStore } from '@multiversx/sdk-dapp/out/store/store';
import axios from 'axios';
import { signAction } from 'multisig/actions';
import { api } from 'multisig/network';

const SIGNER = new Address(new Uint8Array(32).fill(0x11)).toBech32();
const SAFE = Address.newFromHex(
  `00000000000000000500${'22'.repeat(22)}`
).toBech32();
const CHAIN_NONCE = 10;

const hashOf = (transaction: Transaction) =>
  new TransactionComputer().computeTransactionHash(transaction).toString();

/** The transactions the network accepted. */
const held = new Set<string>();
(api as jest.Mock).mockImplementation(async (path: string) => {
  const hash = /^\/transactions\/([0-9a-f]{64})/.exec(path);
  if (hash) {
    if (!held.has(hash[1])) throw new Error(`${path} answered 404`);
    return { txHash: hash[1], status: 'pending' };
  }
  return { isGuarded: false };
});

/** A failure as axios raises it for an HTTP answer that is not a 2xx. */
const httpFailure = (status: number, data: unknown) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data }
  });

/** How the send ends: whether the network took the transaction, and the answer. */
const send = {
  accepted: true,
  answer: (hash: string): Promise<{ data: object }> =>
    Promise.resolve({ data: { txHash: hash } })
};
(axios.post as jest.Mock).mockImplementation(
  async (_url: string, body: any) => {
    const hash = hashOf(Transaction.newFromPlainObject(body));
    if (send.accepted) held.add(hash);
    return send.answer(hash);
  }
);

const rawProvider = {
  init: async () => true,
  isInitialized: () => true,
  getType: () => 'extension',
  getAddress: async () => SIGNER,
  signTransactions: async (transactions: Transaction[]) => {
    for (const transaction of transactions) {
      transaction.signature = new Uint8Array(64).fill(7);
    }
    return transactions;
  }
};

const signer = { address: SIGNER, nonce: CHAIN_NONCE };
const sessions = () => Object.values(getState().transactions ?? {});
const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);

beforeAll(() => {
  loginAction({ address: SIGNER, providerType: 'extension' } as any);
  setAccount({
    address: SIGNER,
    nonce: CHAIN_NONCE,
    balance: '1000000000000000000',
    isGuarded: false
  } as any);
  setAccountProvider(new DappProvider(rawProvider as any));
});

beforeEach(() => {
  held.clear();
  send.accepted = true;
  send.answer = (hash) => Promise.resolve({ data: { txHash: hash } });
  getStore().setState((state: any) => {
    state.transactions = {};
  });
  setAccountNonce(CHAIN_NONCE);
});

afterAll(() => errors.mockRestore());

test('control: accepted and answered, it is tracked and the nonce is past it', async () => {
  await signAction(signer, SAFE, 7);
  expect(sessions()).toHaveLength(1);
  expect(getAccount().nonce).toBe(CHAIN_NONCE + 1);
});

test('control: accepted, the answer lost in a timeout: the network is asked, and it is tracked', async () => {
  send.answer = () => Promise.reject(new Error('timeout of 15000ms exceeded'));
  await signAction(signer, SAFE, 7);
  expect(sessions()).toHaveLength(1);
  expect(getAccount().nonce).toBe(CHAIN_NONCE + 1);
});

test('control: refused by the network with its reason: not sent, and the nonce goes back', async () => {
  send.accepted = false;
  send.answer = () =>
    Promise.reject(
      httpFailure(400, {
        statusCode: 400,
        message: 'transaction generation failed: insufficient funds'
      })
    );
  await expect(signAction(signer, SAFE, 7)).rejects.toMatch(
    /insufficient funds/
  );
  expect(sessions()).toHaveLength(0);
  expect(getAccount().nonce).toBe(CHAIN_NONCE);
});

test.each([
  [502, '<html><body><h1>502 Bad Gateway</h1></body></html>'],
  [503, { statusCode: 503, message: 'Service Unavailable' }],
  [504, '<html><body><h1>504 Gateway Time-out</h1></body></html>']
])(
  'accepted, but the answer is a %i from in front of the API: the network is asked, and it is tracked',
  async (status, body) => {
    send.answer = () => Promise.reject(httpFailure(status, body));
    const outcome = await signAction(signer, SAFE, 7).then(
      () => 'tracked as sent',
      (failure) => `said to have failed: ${String(failure?.message ?? failure)}`
    );
    expect({
      outcome,
      sessions: sessions().length,
      nonce: getAccount().nonce
    }).toEqual({
      outcome: 'tracked as sent',
      sessions: 1,
      nonce: CHAIN_NONCE + 1
    });
  }
);
