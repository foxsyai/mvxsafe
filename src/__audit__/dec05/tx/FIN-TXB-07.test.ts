// FIN-TXB-07: "Carrying out action N failed" is all a board is told, also when
// the payment was made and stays with the contract that was paid.
//
// The network calls a transaction failed when ANYTHING in its tree of results
// signals an error: the gateway's process-status looks for signalError in every
// log, and the API's index marks the original transaction the same way. That
// is not "nothing moved". Three carry-outs on devnet, all "fail" on the nodes
// and on the API, all announced by the same red toast:
//
//  1. a0de137e…: the perform ran out of gas in the safe. Nothing happened, the
//     action and its signatures stand.
//  2. 7d92da37…: the token reached a contract that refused it. It came back,
//     the safe's callback recorded asyncCallError, the action is used up.
//  3. e274ae65… and dcc380bc… (5 Dec 2026): the safe paid 0.001 EGLD to a
//     contract with pay(). The contract kept it and then made a call of its
//     own, elsewhere, that failed. The safe's callback recorded
//     asyncCallSuccess, the EGLD is with the payee, the action is used up, and
//     the transaction is "fail". For dcc380bc… the card's trial was green
//     while the board signed ("it works and needs 2,091,788 gas"): the payee's
//     owner flipped a switch in the contract before the carry-out.
//
// mvxsafe's own documents teach case 2: "it fails, the tokens come back and the
// action is used up", so: propose it again. A payee who writes its contract as
// in case 3 (the author of a contract a safe calls) is paid, the board is told
// the payment failed, and proposing it again pays twice. Neither the API nor
// the gateway lies here.
//
// The safe itself says what happened to its call: its callback logs
// asyncCallSuccess or asyncCallError in the same transaction, and the API's
// record lists the transfers.
//
// Correct behaviour: when a carry-out is reported failed although the safe's
// own call was delivered, the board is told so (the call went through, what
// was sent with it has left the safe), not just "failed". Where it is told is
// the fix's choice; this test reads the failed toast's words, which is where
// "failed" is said today. A carry-out that failed whole, or whose call came
// back, must not be said to have been delivered.
//
// Real here: mvxsafe's performAction, signOnly, sendSigned and trackSent,
// sdk-dapp's TransactionManager, tracker and store, mvxsafe's settler. Fakes:
// the wallet, the API and the nodes, answering as devnet's did for the three
// transactions above (addresses and hashes replaced). No network.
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

const PAYEE = Address.newFromHex(
  `00000000000000000500${'33'.repeat(22)}`
).toBech32();
const ELSEWHERE = Address.newFromHex(
  `00000000000000000500${'44'.repeat(22)}`
).toBech32();

type Said = { status: string; reason?: string };
type Recorded = {
  status: string;
  results?: object[];
  logs?: { events: object[] };
  operations?: object[];
};
/** The API's record of a transaction, and what the nodes say about it. */
const index = new Map<string, Recorded>();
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
      // The list carries results, not the logs or the operations.
      .map((hash) => ({
        txHash: hash,
        status: index.get(hash)?.status,
        results: index.get(hash)?.results ?? []
      }))
  })
);
(apiFresh as jest.Mock).mockImplementation(async (path: string) => {
  const hash = path.split('/')[2].split('?')[0];
  if (!index.has(hash)) throw new Error(`${path} answered 404`);
  return { txHash: hash, results: [], ...index.get(hash) };
});
// The nodes, through the gateway's process-status.
(gatewayFresh as jest.Mock).mockImplementation(async (path: string) => {
  const hash = path.split('/')[2].split('?')[0];
  if (!nodes.has(hash)) throw new Error(`${path} answered 500`);
  if (path.includes('/process-status')) {
    return { code: 'successful', data: nodes.get(hash) };
  }
  // The transaction itself, as the gateway gives it with its results.
  return {
    code: 'successful',
    data: {
      transaction: {
        status: 'success',
        logs: index.get(hash)?.logs,
        smartContractResults: index.get(hash)?.results ?? []
      }
    }
  };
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
  settler = createSettler({ now: () => clock, wallNow: () => wall });
});

afterEach(() => settler.stop());
afterAll(() => errors.mockRestore());

const text = (value: string) => Buffer.from(value).toString('base64');
const event = (identifier: string, address: string, ...topics: string[]) => ({
  identifier,
  address,
  topics: topics.map(text)
});

/** 1. The perform ran out of gas in the safe: nothing happened, the action stands. */
const failedWhole = (hash: string) => {
  nodes.set(hash, {
    status: 'fail',
    reason: '\n\truntime.go:828 [not enough gas] [performAction]'
  });
  index.set(hash, {
    status: 'fail',
    results: [],
    logs: {
      events: [
        event('signalError', SAFE, 'not enough gas'),
        event('internalVMErrors', SIGNER, 'performAction')
      ]
    },
    operations: [
      {
        action: 'signalError',
        type: 'error',
        sender: SAFE,
        receiver: SIGNER,
        message: 'not enough gas'
      }
    ]
  });
};

/** 2. The payee refused what it was sent: it came back, the action is used up. */
const cameBack = (hash: string) => {
  nodes.set(hash, {
    status: 'fail',
    reason: `pay@04@${Buffer.from('sending value to non payable contract').toString('hex')}@${'a1'.repeat(32)}@${'b2'.repeat(32)}@${hash}@00`
  });
  index.set(hash, {
    status: 'fail',
    results: [
      {
        sender: SAFE,
        receiver: PAYEE,
        value: '1000000000000000',
        data: text('pay'),
        logs: {
          events: [
            event('signalError', PAYEE, 'sending value to non payable contract')
          ]
        }
      },
      {
        sender: PAYEE,
        receiver: SAFE,
        value: '1000000000000000',
        returnMessage: 'sending value to non payable contract',
        logs: {
          events: [
            event('callBack', SAFE, 'asyncCallError'),
            event('completedTxEvent', SAFE, 'done')
          ]
        }
      }
    ],
    logs: {
      events: [
        event('performAction', SAFE, 'startPerformAction'),
        event('performAction', SAFE, 'performAsyncCall')
      ]
    },
    operations: [
      {
        action: 'transfer',
        type: 'egld',
        sender: SAFE,
        receiver: PAYEE,
        value: '1000000000000000'
      },
      {
        action: 'signalError',
        type: 'error',
        sender: PAYEE,
        receiver: SIGNER,
        message: 'sending value to non payable contract'
      },
      {
        action: 'transfer',
        type: 'egld',
        sender: PAYEE,
        receiver: SAFE,
        value: '1000000000000000'
      }
    ]
  });
};

/** 3. The payee kept what it was sent, and a call of its own failed elsewhere. */
const paidAndKept = (hash: string) => {
  nodes.set(hash, {
    status: 'fail',
    reason: '\n\truntime.go:877 [not enough gas] [noSuchThing]'
  });
  index.set(hash, {
    status: 'fail',
    results: [
      {
        sender: PAYEE,
        receiver: ELSEWHERE,
        value: '0',
        data: text('noSuchThing'),
        logs: {
          events: [
            event('signalError', ELSEWHERE, 'not enough gas'),
            event('internalVMErrors', ELSEWHERE, 'noSuchThing')
          ]
        }
      }
    ],
    logs: {
      events: [
        event('performAction', SAFE, 'startPerformAction'),
        event('performAction', SAFE, 'performAsyncCall'),
        event('transferValueOnly', SAFE, ''),
        event('callBack', SAFE, 'asyncCallSuccess')
      ]
    },
    operations: [
      {
        action: 'transfer',
        type: 'egld',
        sender: SAFE,
        receiver: PAYEE,
        value: '1000000000000000'
      },
      {
        action: 'signalError',
        type: 'error',
        sender: ELSEWHERE,
        receiver: SIGNER,
        message: 'not enough gas'
      }
    ]
  });
};

/** What the failed toast says: sdk-dapp shows this as its title. */
const toastSays = (sessionId: string) => {
  const session = getState().transactions[sessionId];
  return [session?.transactionsDisplayInfo?.errorMessage, session?.errorMessage]
    .filter(Boolean)
    .join(' | ');
};
/**
 * Words that tell a board the safe's call was delivered and its value is gone.
 * Any of them will do; another wording that says the same belongs in this list.
 */
const DELIVERED =
  /delivered|went through|was carried out|was paid|was made|reached|has left|left the safe|is gone|has gone|not come back|not returned/i;

const carriedOutAs = async (network: (hash: string) => void) => {
  const { sessionId, hash } = await carryOut();
  index.set(hash, { status: 'pending' });
  nodes.set(hash, { status: 'pending' });
  await pass(2000);
  network(hash);
  await pass(120_000);
  return sessionId;
};

test('control: a perform that failed whole is a failure, and is not said to have been delivered', async () => {
  const sessionId = await carriedOutAs(failedWhole);
  expect(statusOf(sessionId)).toBe('fail');
  expect(toastSays(sessionId)).not.toMatch(DELIVERED);
});

test('control: a call that was refused and came back is a failure, and is not said to have been delivered', async () => {
  const sessionId = await carriedOutAs(cameBack);
  expect(statusOf(sessionId)).toBe('fail');
  expect(toastSays(sessionId)).not.toMatch(DELIVERED);
});

test('the payee kept the payment and the network calls the transaction failed: the board is told the payment was made', async () => {
  const sessionId = await carriedOutAs(paidAndKept);
  // Whatever the status, the words must not leave it at "failed".
  expect(toastSays(sessionId)).toMatch(DELIVERED);
});
