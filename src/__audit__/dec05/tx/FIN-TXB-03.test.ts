// FIN-TXB-03: when mvxsafe's settler fails a toast, its title is often the name
// of a function, or a line of hex, instead of what went wrong.
//
// The settler takes the reason from the gateway's process-status and keeps "its
// last part": the text in the last pair of square brackets. That is right for
// an error a contract signals, where the last line holds the message:
//
//   [error signalled by smartcontract] [performAction] … [quorum has not been reached]
//
// For the failures the gas rules of this app are about, the reason has another
// shape, and the last bracket is the FUNCTION (all five below are real answers
// of devnet's gateway for failed performs, read on 5 Dec 2026, with the hashes
// and the token replaced):
//
//   [not enough gas] [performAction]                       -> "performAction"
//   [insufficient funds] [performAction] … [ESDTTransfer]  -> "ESDTTransfer"
//   ESDTTransfer@…@04@<hex of the message>@…               -> the hex, 200 characters of it
//   @04@<hex of "not enough gas">@…                        -> the hex
//   [not enough gas] [noSuchThing]                         -> "noSuchThing"
//
// In the last one the function is one a called contract chose to call: its
// author picks the word the red toast shows.
//
// sdk-dapp shows a failed session's errorMessage as the toast's TITLE, in place
// of "Carrying out action 12 failed". So a perform that ran out of gas, with
// the action used up or left standing, is announced as a red toast that says
// only "performAction"; a payment the safe could not cover as "ESDTTransfer".
//
// Correct behaviour: the reason the network gave ("not enough gas",
// "insufficient funds", "sending value to non payable contract"), never the
// function's name alone and never raw hex. The nodes' reason holds the words in
// every shape: the first bracket of a line, or the hex after the return code.
// The API's record does not always: the fakes below answer as devnet's API did
// (results without a message, or none at all).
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

import { registerCallbacks } from '@multiversx/sdk-dapp/out/managers/TransactionManager/helpers/sessionCallbacks';
import { addTransactionToast } from '@multiversx/sdk-dapp/out/store/actions/toasts/toastsActions';
import { createTransactionsSession } from '@multiversx/sdk-dapp/out/store/actions/transactions/transactionsActions';
import { getState } from '@multiversx/sdk-dapp/out/store/store';
import { TransactionBatchStatusesEnum } from '@multiversx/sdk-dapp/out/types/enums.types';
import {
  createSettler,
  FIRST_LOOK_MS,
  readTransaction
} from 'helpers/settleTrackedTransactions';
import { apiFresh, gatewayFresh } from 'multisig/network';

const hex = (text: string) => Buffer.from(text).toString('hex');
const base64 = (text: string) => Buffer.from(text).toString('base64');
const H = (byte: string) => byte.repeat(32);

interface Failure {
  /** The nodes' reason, as the gateway's process-status gives it. */
  reason: string;
  /** What went wrong, in the network's words. */
  said: string;
  /** The API's record of the same transaction. */
  record: { results: object[]; operations: object[] };
}

const signalled = (message: string) => ({
  action: 'signalError',
  type: 'error',
  message
});

/** What the nodes say about a failed perform, and what the API's record holds. */
const FAILED: Record<string, Failure> = {
  quorum: {
    reason:
      '\n\truntime.go:896 [error signalled by smartcontract] [performAction]\n\truntime.go:896 [error signalled by smartcontract] [performAction]\n\truntime.go:893 [quorum has not been reached]',
    said: 'quorum has not been reached',
    record: {
      results: [],
      operations: [signalled('quorum has not been reached')]
    }
  },
  outOfGas: {
    reason: '\n\truntime.go:828 [not enough gas] [performAction]',
    said: 'not enough gas',
    record: { results: [], operations: [signalled('not enough gas')] }
  },
  cannotPay: {
    reason:
      '\n\truntime.go:831 [insufficient funds] [performAction]\n\truntime.go:828 [insufficient funds] [ESDTTransfer]',
    said: 'insufficient funds',
    record: { results: [{ data: base64('@6f6b') }], operations: [] }
  },
  notPayable: {
    reason: `ESDTTransfer@${hex('TEST-000000')}@0de0b6b3a7640000@04@${hex('sending value to non payable contract')}@${H('a1')}@${H('b2')}@${H('c3')}@00`,
    said: 'sending value to non payable contract',
    record: {
      results: [
        { data: base64(`ESDTTransfer@${hex('TEST-000000')}@0de0b6b3a7640000`) },
        {
          data: base64(`ESDTTransfer@${hex('TEST-000000')}@0de0b6b3a7640000`),
          returnMessage: 'sending value to non payable contract'
        },
        { data: base64(`@${hex('sending value to non payable contract')}`) },
        { data: base64('@6f6b') }
      ],
      operations: [signalled('sending value to non payable contract')]
    }
  },
  outOfGasElsewhere: {
    reason: `@04@${hex('not enough gas')}@${H('a1')}@${H('b2')}@${H('c3')}@00`,
    said: 'not enough gas',
    record: {
      results: [
        { data: base64(`pause@${hex('TEST-000000')}`) },
        {
          data: base64(`@04@${hex('not enough gas')}`),
          returnMessage: 'not enough gas'
        },
        { data: base64('@6f6b') }
      ],
      operations: [signalled('not enough gas')]
    }
  },
  calleeOutOfGas: {
    reason: '\n\truntime.go:877 [not enough gas] [noSuchThing]',
    said: 'not enough gas',
    record: {
      results: [{ data: base64('noSuchThing') }],
      operations: [signalled('not enough gas')]
    }
  }
};

let lastHash = 0x7b030000;
const newHash = () => (lastHash++).toString(16).padStart(64, '0');

/** The nodes and the API's record agree that `hash` failed, each in its own way. */
const failed = (hash: string, how: Failure) => {
  (gatewayFresh as jest.Mock).mockImplementation(async () => ({
    code: 'successful',
    data: { status: 'fail', reason: how.reason }
  }));
  (apiFresh as jest.Mock).mockImplementation(async () => ({
    txHash: hash,
    status: 'fail',
    ...how.record
  }));
};

/** What mvxsafe's settler reads for such a failure: its status and its reason. */
const readFor = async (how: Failure) => {
  const hash = newHash();
  failed(hash, how);
  const answer = await readTransaction(hash);
  return { status: answer?.status, reason: answer?.returnMessage ?? '' };
};

/** A run of hex as long as a hash or an address: not words for a person. */
const RAW_HEX = /[0-9a-f]{32}/;

test('control: an error a contract signals is reported in its own words', async () => {
  expect(await readFor(FAILED.quorum)).toEqual({
    status: 'fail',
    reason: 'quorum has not been reached'
  });
});

test('a perform that ran out of gas is not reported as "performAction"', async () => {
  const { status, reason } = await readFor(FAILED.outOfGas);
  expect(status).toBe('fail');
  expect(reason).toContain('not enough gas');
});

test('a payment the safe cannot cover is not reported as "ESDTTransfer"', async () => {
  const { status, reason } = await readFor(FAILED.cannotPay);
  expect(status).toBe('fail');
  expect(reason).toContain('insufficient funds');
});

test('a token refused by a contract in another shard is not reported as hex', async () => {
  const { status, reason } = await readFor(FAILED.notPayable);
  expect(status).toBe('fail');
  expect(reason).toContain('sending value to non payable contract');
  expect(reason).not.toMatch(RAW_HEX);
});

test('a call that ran out of gas in another shard is not reported as hex', async () => {
  const { status, reason } = await readFor(FAILED.outOfGasElsewhere);
  expect(status).toBe('fail');
  expect(reason).toContain('not enough gas');
  expect(reason).not.toMatch(RAW_HEX);
});

test('a called contract does not choose the word: its function is not the reason', async () => {
  const { status, reason } = await readFor(FAILED.calleeOutOfGas);
  expect(status).toBe('fail');
  expect(reason).toContain('not enough gas');
});

test('what the board sees: the failed toast keeps a title that says what happened', async () => {
  let clock = 0;
  const settler = createSettler({ now: () => clock });
  const hash = newHash();
  failed(hash, FAILED.outOfGas);
  const sessionId = createTransactionsSession({
    transactions: [
      { hash, status: 'pending', nonce: 7, value: '0', data: '' }
    ] as any,
    transactionsDisplayInfo: {
      processingMessage: 'Carrying out action 12...',
      errorMessage: 'Carrying out action 12 failed',
      successMessage: 'Carrying out action 12 done'
    },
    status: TransactionBatchStatusesEnum.sent
  });
  addTransactionToast({ toastId: sessionId, totalDuration: 6000 });
  registerCallbacks({ sessionId, onFail: async () => undefined });

  await settler.tick();
  clock += FIRST_LOOK_MS;
  await settler.tick();
  settler.stop();

  const session = getState().transactions[sessionId];
  expect(session.status).toBe('fail');
  // sdk-dapp's toast shows this as its title when a session has failed.
  const title = String(session.transactionsDisplayInfo?.errorMessage);
  expect(title).not.toBe('performAction');
  // The reason, or the app's own words, or both.
  expect(title).toMatch(/not enough gas|Carrying out action 12 failed/);
});
