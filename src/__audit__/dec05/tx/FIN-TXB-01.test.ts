// FIN-TXB-01: the toast is settled on the API's word alone; the nodes are never
// asked, so "the nodes' answer always stands" does not hold where it matters.
//
// The settler (helpers/settleTrackedTransactions) reads the nodes first and
// lets the API's index speak only when they give no answer: that was the High
// of the review of PR #29 ("the API could settle green while the nodes said
// pending"). But the settler looks only at a session nobody has settled after
// 20 seconds, or one sdk-dapp gave up on. Until then sdk-dapp's own tracker
// settles it, from the `status` field of the API's /transactions?hashes= and
// nothing else: no nodes, no pendingResults. And what sdk-dapp settled, the
// settler leaves ("its answer stands"). So on the path nearly every toast
// takes, the API alone decides what the board is told:
//
//  - an index that says "success" for a perform whose call is still on its way
//    to another shard turns the toast green, "Carrying out action 12 done";
//    the call then fails there, the tokens come back, the action is used up,
//    and nothing ever corrects the toast;
//  - an index that says "fail" for a perform the nodes report successful shows
//    "Carrying out action 12 failed" for a payment that was made.
//
// The public API holds a transaction at "pending" while results are in flight
// only through a flag its own cron writes to a cache (mx-api-service,
// TransactionCompletedService); without the flag it passes on the index's
// "success". Three devnet performs on 5 Dec 2026 were held correctly, so this
// needs an API that fails or lies, which the brief names as an attacker.
//
// Correct behaviour: a perform the nodes report failed does not end as "done",
// and one they report successful does not end as "failed", whatever the API's
// index said first.
//
// Real here: mvxsafe's performAction, signOnly, sendSigned and trackSent,
// sdk-dapp's TransactionManager, tracker and store, and mvxsafe's settler with
// its own readTransaction. Fakes: the wallet, the API (axios, apiFresh) and the
// nodes (gatewayFresh). Nothing touches a network.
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
  api: jest.fn(async () => ({ isGuarded: false })),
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
import { checkTransactionStatus } from '@multiversx/sdk-dapp/out/methods/trackTransactions/helpers/checkTransactionStatus/checkTransactionStatus';
import { DappProvider } from '@multiversx/sdk-dapp/out/providers/DappProvider/DappProvider';
import { setAccountProvider } from '@multiversx/sdk-dapp/out/providers/helpers/accountProvider';
import {
  setAccount,
  setAccountNonce
} from '@multiversx/sdk-dapp/out/store/actions/account/accountActions';
import { loginAction } from '@multiversx/sdk-dapp/out/store/actions/sharedActions/sharedActions';
import { getState } from '@multiversx/sdk-dapp/out/store/store';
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

type Said = { status: string; pendingResults?: boolean; reason?: string };
/** What the API's index says about a transaction, and what the nodes say. */
const index = new Map<string, Said>();
const nodes = new Map<string, Said>();

const hashOf = (transaction: Transaction) =>
  new TransactionComputer().computeTransactionHash(transaction).toString();

// The API: accepts a transaction and names its hash; lists what its index holds.
(axios.post as jest.Mock).mockImplementation(
  async (_url: string, body: any) => ({
    data: { txHash: hashOf(Transaction.newFromPlainObject(body)) }
  })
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

const wallet = { signed: [] as Transaction[] };
const rawProvider = {
  init: async () => true,
  isInitialized: () => true,
  getType: () => 'extension',
  getAddress: async () => SIGNER,
  signTransactions: async (transactions: Transaction[]) => {
    for (const transaction of transactions) {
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
/** The toast has its last word: done or failed. */
const isSettled = (sessionId: string) =>
  ['success', 'fail'].includes(statusOf(sessionId));

/** A board member presses "Carry out": signed, sent, and its toast is up. */
const carryOut = async () => {
  wall += 60_000;
  setAccountNonce(CHAIN_NONCE);
  const sessionId = await performAction(
    { address: SIGNER, nonce: CHAIN_NONCE },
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
  (gatewayFresh as jest.Mock).mockClear();
  settler = createSettler({ now: () => clock, wallNow: () => wall });
});

afterEach(() => settler.stop());
afterAll(() => errors.mockRestore());

describe('controls: the API and the nodes agree', () => {
  test('held at pending while the call is on its way, then failed: the toast ends as failed', async () => {
    const { sessionId, hash } = await carryOut();
    index.set(hash, { status: 'pending' });
    nodes.set(hash, { status: 'pending' });
    await pass(2000);
    // It ran in the safe's shard; the API holds it until its results are in.
    index.set(hash, { status: 'pending', pendingResults: true });
    await pass(3000);
    expect(isSettled(sessionId)).toBe(false);

    index.set(hash, { status: 'fail' });
    nodes.set(hash, {
      status: 'fail',
      reason: '\n\truntime.go:828 [not enough gas] [performAction]'
    });
    await pass(60_000);
    expect(statusOf(sessionId)).toBe('fail');
  });

  test('successful on both: the toast ends as done', async () => {
    const { sessionId, hash } = await carryOut();
    index.set(hash, { status: 'pending' });
    nodes.set(hash, { status: 'pending' });
    await pass(2000);
    index.set(hash, { status: 'success' });
    nodes.set(hash, { status: 'success' });
    await pass(60_000);
    expect(statusOf(sessionId)).toBe('success');
  });
});

describe('the API says one thing and the nodes another', () => {
  test('"success" from the index while the call is still on its way: a perform that then fails must not end as done', async () => {
    const { sessionId, hash } = await carryOut();
    index.set(hash, { status: 'pending' });
    nodes.set(hash, { status: 'pending' });
    await pass(1000);
    expect(isSettled(sessionId)).toBe(false);

    // The perform ran in the safe's shard and its call left for another one.
    // The nodes say so: pending. The index passes on its own "success".
    index.set(hash, { status: 'success' });
    await pass(3000);

    // The call fails where it runs; the tokens come back, the action is gone.
    nodes.set(hash, {
      status: 'fail',
      reason: '\n\truntime.go:828 [not enough gas] [performAction]'
    });
    index.set(hash, { status: 'fail' });
    await pass(120_000);

    // Two minutes on, the nodes have said "fail" all along. They were never asked.
    expect({
      toast: statusOf(sessionId),
      nodesAsked: (gatewayFresh as jest.Mock).mock.calls.length > 0
    }).toEqual({ toast: 'fail', nodesAsked: true });
  });

  test('"fail" from the index for a perform the nodes report successful must not end as failed', async () => {
    const { sessionId, hash } = await carryOut();
    index.set(hash, { status: 'pending' });
    nodes.set(hash, { status: 'pending' });
    await pass(1000);

    nodes.set(hash, { status: 'success' });
    index.set(hash, { status: 'fail' });
    await pass(120_000);

    expect(statusOf(sessionId)).toBe('success');
  });
});
