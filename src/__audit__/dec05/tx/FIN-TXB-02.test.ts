// FIN-TXB-02: the transaction a toast follows is the one the API names in its
// answer to the send, not the one that was signed.
//
// sdk-dapp's TransactionManager.send posts each signed transaction and returns
// { ...transaction, ...response.data, hash: response.data.txHash }. mvxsafe's
// trackSent hands that to the tracker as it came. So the hash sdk-dapp's
// tracker polls, and the hash mvxsafe's settler asks the NODES about, is
// whatever the API's answer said. mvxsafe can work the hash out itself from
// the signed bytes (hashOf, used only when the answer is lost), and does not
// compare.
//
//  - An API that answers the send with the hash of an older, successful
//    transaction makes the toast say "Carrying out action 12 done" for a
//    perform that failed, or that it never passed on. The nodes confirm it:
//    they are asked about the other transaction.
//  - An answer with no hash at all (a 2xx from something in front of the API)
//    leaves a session nobody follows: sdk-dapp skips a transaction without a
//    hash and so does the settler, so the toast spins for ever while the
//    transaction runs.
//  - Every other field of the answer is kept too, over what was signed. An
//    answer that names the right hash and another nonce changes nothing about
//    the transaction, which runs as signed, and moves this tab's next nonce:
//    sdk-dapp signs at one more than the highest nonce in any session it
//    holds. Every later transaction from the tab is then signed ahead of the
//    chain, waits in the pool, and runs when the gap fills, at a moment nobody
//    chose (what TX-08 and SNP-02 were fixed to prevent).
//
// Correct behaviour: the toast follows the transaction that was signed, by the
// hash of its own bytes, and ends with what the network says about THAT one;
// and what the tab remembers of it is what was signed, not what the answer said.
//
// Real here: mvxsafe's performAction, signOnly, sendSigned and trackSent,
// sdk-dapp's TransactionManager, tracker and store, mvxsafe's settler and its
// readTransaction. Fakes: the wallet, the API and the nodes. No network.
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
jest.mock('@multiversx/sdk-dapp/out/utils/account/fetchAccount', () => ({
  fetchAccount: jest.fn(async ({ address }: { address: string }) => ({
    address,
    nonce: mockChain.nonce,
    balance: '1000000000000000000',
    isGuarded: false,
    shard: 1,
    username: ''
  }))
}));
jest.mock('multisig/network', () => ({
  chainId: 'D',
  forget: () => undefined,
  api: jest.fn(async () => ({ isGuarded: false })),
  apiFresh: jest.fn(),
  gatewayFresh: jest.fn(),
  networkProvider: {
    getAccount: async () => ({ nonce: BigInt(mockChain.nonce) }),
    estimateTransactionCost: async () => ({ gasLimit: 5000000 })
  }
}));

import {
  Address,
  Transaction,
  TransactionComputer
} from '@multiversx/sdk-core';
import { checkTransactionStatus } from '@multiversx/sdk-dapp/out/methods/trackTransactions/helpers/checkTransactionStatus/checkTransactionStatus';
import { DappProvider } from '@multiversx/sdk-dapp/out/providers/DappProvider/DappProvider';
import { setAccountProvider } from '@multiversx/sdk-dapp/out/providers/helpers/accountProvider';
import {
  setAccount,
  setAccountNonce
} from '@multiversx/sdk-dapp/out/store/actions/account/accountActions';
import { loginAction } from '@multiversx/sdk-dapp/out/store/actions/sharedActions/sharedActions';
import { getState, getStore } from '@multiversx/sdk-dapp/out/store/store';
import axios from 'axios';
import { createSettler } from 'helpers/settleTrackedTransactions';
import { performAction } from 'multisig/actions';
import { apiFresh, gatewayFresh } from 'multisig/network';

const SIGNER = new Address(new Uint8Array(32).fill(0x11)).toBech32();
// A contract's address: eight zero bytes, the VM's two, then its own.
const SAFE = Address.newFromHex(
  `00000000000000000500${'22'.repeat(22)}`
).toBech32();
const CHAIN_NONCE = 10;
const ACTION = 12;
/** The signer's nonce on the network. */
const mockChain = { nonce: CHAIN_NONCE };

type Said = { status: string; pendingResults?: boolean; reason?: string };
/** What the API's index says about a transaction, and what the nodes say. */
const index = new Map<string, Said>();
const nodes = new Map<string, Said>();

const hashOf = (transaction: Transaction) =>
  new TransactionComputer().computeTransactionHash(transaction).toString();

/** What the API answers to a send, given the hash of what it was sent. */
const answerToSend = { of: (hash: string): object => ({ txHash: hash }) };
const posted: string[] = [];
(axios.post as jest.Mock).mockImplementation(
  async (_url: string, body: any) => {
    const hash = hashOf(Transaction.newFromPlainObject(body));
    posted.push(hash);
    return { data: answerToSend.of(hash) };
  }
);
(axios.get as jest.Mock).mockImplementation(
  async (_url: string, config?: { params?: { hashes?: string } }) => ({
    data: String(config?.params?.hashes ?? '')
      .split(',')
      .filter((hash) => index.has(hash))
      .map((hash) => ({ txHash: hash, ...index.get(hash), results: [] }))
  })
);
(apiFresh as jest.Mock).mockImplementation(async (path: string) => {
  const hash = path.split('/')[2].split('?')[0];
  if (!index.has(hash)) throw new Error(`${path} answered 404`);
  return { txHash: hash, ...index.get(hash), results: [] };
});
// The nodes, through the gateway's process-status.
(gatewayFresh as jest.Mock).mockImplementation(async (path: string) => {
  const hash = path.split('/')[2];
  if (!nodes.has(hash)) throw new Error(`${path} answered 500`);
  return { code: 'successful', data: nodes.get(hash) };
});

const wallet = { signed: [] as Transaction[], askedAt: [] as number[] };
const rawProvider = {
  init: async () => true,
  isInitialized: () => true,
  getType: () => 'extension',
  getAddress: async () => SIGNER,
  signTransactions: async (transactions: Transaction[]) => {
    for (const transaction of transactions) {
      wallet.askedAt.push(Number(transaction.nonce));
      transaction.signature = new Uint8Array(64).fill(7);
    }
    wallet.signed.push(...transactions);
    return transactions;
  }
};

// Session ids are sdk-dapp's Date.now() at the moment it creates one.
// From the real clock: a signed-in session expires 24 hours after sign-in.
let wall = Date.now();
jest.spyOn(Date, 'now').mockImplementation(() => wall);
let clock = 0;
let settler: ReturnType<typeof createSettler>;
const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);

const statusOf = (sessionId: string) =>
  String(getState().transactions[sessionId]?.status);

/** A board member presses "Carry out": signed, sent, and its toast is up. */
const carryOut = async () => {
  wall += 60_000;
  const sessionId = await performAction(
    { address: SIGNER, nonce: mockChain.nonce },
    SAFE,
    ACTION,
    30_000_000n
  );
  const hash = hashOf(wallet.signed[wallet.signed.length - 1]);
  return { sessionId, hash };
};

/** Time passes: sdk-dapp polls as its interval does, mvxsafe's settler ticks. */
const pass = async (ms: number) => {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    clock += 1000;
    wall += 1000;
    await checkTransactionStatus();
    await settler.tick();
  }
};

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
  index.clear();
  nodes.clear();
  wallet.signed = [];
  wallet.askedAt = [];
  posted.length = 0;
  answerToSend.of = (hash) => ({ txHash: hash });
  // A fresh tab for every case: no session of an earlier one, the chain's nonce.
  getStore().setState((state: any) => {
    state.transactions = {};
  });
  mockChain.nonce = CHAIN_NONCE;
  setAccountNonce(CHAIN_NONCE);
  settler = createSettler({ now: () => clock, wallNow: () => wall });
});

afterEach(() => settler.stop());
afterAll(() => errors.mockRestore());

const followed = (sessionId: string) =>
  getState().transactions[sessionId]?.transactions.map(({ hash }) => hash);

/** An older transaction of the same signer, long done: the nodes and the index say success. */
const OLDER = 'ab'.repeat(32);
const olderIsDone = () => {
  index.set(OLDER, { status: 'success' });
  nodes.set(OLDER, { status: 'success' });
};
/** The perform that was signed runs out of gas: failed, on the index and on the nodes. */
const thisOneFails = (hash: string) => {
  const failed = {
    status: 'fail',
    reason: '\n\truntime.go:828 [not enough gas] [performAction]'
  };
  index.set(hash, failed);
  nodes.set(hash, failed);
};

test('control: the API names the hash of what it was sent, and the toast ends with that transaction', async () => {
  olderIsDone();
  const { sessionId, hash } = await carryOut();
  expect(posted).toEqual([hash]);
  expect(followed(sessionId)).toEqual([hash]);
  thisOneFails(hash);
  // Failed or not, it used its nonce.
  mockChain.nonce = CHAIN_NONCE + 1;
  await pass(60_000);
  expect(statusOf(sessionId)).toBe('fail');

  await carryOut();
  expect(wallet.askedAt).toEqual([CHAIN_NONCE, CHAIN_NONCE + 1]);
});

test('the API names an older, successful transaction: the toast must follow the one that was signed', async () => {
  olderIsDone();
  answerToSend.of = () => ({ txHash: OLDER });
  const { sessionId, hash } = await carryOut();
  // What was signed is what was posted; only the answer names another.
  expect(posted).toEqual([hash]);
  thisOneFails(hash);
  await pass(120_000);

  expect({
    follows: followed(sessionId),
    toast: statusOf(sessionId)
  }).toEqual({ follows: [hash], toast: 'fail' });
});

test('the answer to the send carries no hash: the toast must still follow the one that was signed', async () => {
  answerToSend.of = () => ({ status: 'Pending' });
  const { sessionId, hash } = await carryOut();
  expect(posted).toEqual([hash]);
  thisOneFails(hash);
  await pass(120_000);

  expect({
    follows: followed(sessionId),
    toast: statusOf(sessionId)
  }).toEqual({ follows: [hash], toast: 'fail' });
});

test('the answer names another nonce: the next one must still be signed at the nonce after this one', async () => {
  // The right hash, and a nonce five ahead of the one that was signed.
  answerToSend.of = (hash) => ({ txHash: hash, nonce: CHAIN_NONCE + 5 });
  const { sessionId, hash } = await carryOut();
  expect(wallet.askedAt).toEqual([CHAIN_NONCE]);
  expect(Number(wallet.signed[0].nonce)).toBe(CHAIN_NONCE);

  // It runs as it was signed, at nonce 10, and the chain moves to 11.
  index.set(hash, { status: 'success' });
  nodes.set(hash, { status: 'success' });
  mockChain.nonce = CHAIN_NONCE + 1;
  await pass(30_000);
  expect(statusOf(sessionId)).toBe('success');

  await carryOut();
  expect(wallet.askedAt).toEqual([CHAIN_NONCE, CHAIN_NONCE + 1]);
});
