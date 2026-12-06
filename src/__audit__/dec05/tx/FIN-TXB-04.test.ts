// FIN-TXB-04: one transaction the network loses leaves this tab signing every
// later one a nonce ahead, until the signer logs out.
//
// sdk-dapp signs at getLatestNonce: the highest of the account's nonce on the
// API, the nonce kept in its store, and ONE MORE THAN THE HIGHEST NONCE OF ANY
// TRANSACTION IN ANY SESSION IT STILL HOLDS, whatever became of it. mvxsafe
// winds the stored nonce back when a send fails (windNonceBack, TX-08), and
// pins the nonce a wallet returns (SNP-02). Neither helps here: the send was
// accepted, a session exists, and its transaction never ran.
//
// A transaction can be accepted with a hash and never run: the node that took
// it drops it, or an API that fails or lies answers the send and passes nothing
// on. sdk-dapp times the toast out, mvxsafe's settler asks the nodes and the
// API for ten minutes, hears nothing and lets it go. The session stays in the
// store with its nonce, so the next transaction, and every one after it, is
// signed one nonce above the chain's. Those are accepted, wait in the pool
// behind a gap, time out in turn, and run together the moment anything fills
// the gap (a transaction from the signer's phone, or the first one turning up
// after all): signatures and performs at a moment nobody chose, which is what
// TX-08 and SNP-02 were fixed to prevent. Nothing on the page says the tab is
// ahead; only signing out clears it.
//
// Correct behaviour: once the network has been asked about a transaction until
// the settler gives up, and never heard of it, the next transaction is signed
// at the chain's nonce again.
//
// Real here: mvxsafe's signAction, signOnly, sendSigned and trackSent, sdk-dapp's
// DappProvider (its nonces), TransactionManager, tracker and store, mvxsafe's
// settler. Fakes: the wallet, the API and the nodes. Nothing touches a network.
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
import { GIVE_UP_MS } from 'helpers/settleTrackedTransactions';
import { signAction } from 'multisig/actions';
import { apiFresh, gatewayFresh } from 'multisig/network';

const SIGNER = new Address(new Uint8Array(32).fill(0x11)).toBech32();
// A contract's address: eight zero bytes, the VM's two, then its own.
const SAFE = Address.newFromHex(
  `00000000000000000500${'22'.repeat(22)}`
).toBech32();
const CHAIN_NONCE = 10;
const ACTION = 12;
/** The account's nonce on the network, as the API reports it. */
const mockChain = { nonce: CHAIN_NONCE };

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

/** A board member presses "Sign": signed, sent, and its toast is up. */
const pressSign = async () => {
  wall += 60_000;
  const sessionId = await signAction(
    { address: SIGNER, nonce: mockChain.nonce },
    SAFE,
    ACTION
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

test('control: the first one ran, so the next is signed at the nonce after it', async () => {
  const first = await pressSign();
  index.set(first.hash, { status: 'success' });
  nodes.set(first.hash, { status: 'success' });
  mockChain.nonce = CHAIN_NONCE + 1;
  await pass(5000);
  expect(statusOf(first.sessionId)).toBe('success');

  await pressSign();
  expect(wallet.askedAt).toEqual([CHAIN_NONCE, CHAIN_NONCE + 1]);
});

test('control: the first one still waits in the pool, so the next goes after it', async () => {
  const first = await pressSign();
  index.set(first.hash, { status: 'pending' });
  nodes.set(first.hash, { status: 'pending' });
  await pass(5000);
  // Still at work: neither done nor failed.
  expect(['success', 'fail']).not.toContain(statusOf(first.sessionId));

  await pressSign();
  expect(wallet.askedAt).toEqual([CHAIN_NONCE, CHAIN_NONCE + 1]);
});

test('the network lost the first one: the next must be signed at the nonce the chain is at', async () => {
  // Accepted with a hash, and then never seen again: not on the index, not on
  // the nodes. The account's nonce on the network stays where it was.
  const lost = await pressSign();
  expect(wallet.askedAt).toEqual([CHAIN_NONCE]);

  // sdk-dapp gives up after 31 reads; mvxsafe's settler keeps asking for ten
  // minutes and then lets it go.
  await pass(GIVE_UP_MS + 60_000);
  // Never said to be done.
  expect(statusOf(lost.sessionId)).not.toBe('success');
  expect((gatewayFresh as jest.Mock).mock.calls.length).toBeGreaterThan(10);

  // An hour later the signer presses Sign again. The chain is still at 10.
  wall += 60 * 60_000;
  clock += 60 * 60_000;
  await pressSign();
  expect(wallet.askedAt).toEqual([CHAIN_NONCE, CHAIN_NONCE]);
});
