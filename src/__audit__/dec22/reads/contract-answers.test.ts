/**
 * @jest-environment node
 *
 * A contract's refusal was judged by its words (audit follow-up, 22 Dec 2026).
 *
 * The API answers a refused view with HTTP 400 and { code, message }: the code
 * is the node's ("user error"), the message is whatever the contract wrote.
 * The SDK keeps the message alone, so a contract that is not the multisig
 * mvxsafe knows, in the list through an imported file, could
 *  - refuse getQuorum in words of its own: the refusal read as a network
 *    failure, the list kept "Not read yet, trying again..." and never showed
 *    the red line on its unknown code;
 *  - write 429 or 1015 in them: the one queue every read shares was paused,
 *    again at each attempt.
 *
 * Expected: a refusal that carries the node's code is the contract's answer,
 * whatever it says. The shipped network.ts and the real SDK run here; only the
 * HTTP call under them is replaced, with bodies as the API sent them live.
 */
type Http = { status: number; data: unknown } | { drop: string };

const OTHER = 'erd1qqqqqqqqqqqqqpgqskwe8clh6rf4qusmdgxvgerl9qvmwywjygsqmwjl6h';

let network: typeof import('multisig/network');
let reads: typeof import('multisig/reads');
let posts = 0;

const answerQueriesWith = (http: Http) => {
  (network.networkProvider as any).axios = {
    default: {
      post: async () => {
        posts++;
        if ('drop' in http) throw new Error(http.drop);
        throw Object.assign(
          new Error(`Request failed with status code ${http.status}`),
          { response: http }
        );
      }
    }
  };
};
const refusal = (code: string, message: string): Http => ({
  status: 400,
  data: { statusCode: 400, code, message }
});

const askQuorum = async () => {
  const { Address, SmartContractQuery } = require('@multiversx/sdk-core');
  return network.networkProvider.queryContract(
    new SmartContractQuery({
      contract: Address.newFromBech32(OTHER),
      function: 'getQuorum',
      arguments: []
    })
  );
};
const thrown = async () => {
  try {
    await askQuorum();
  } catch (error) {
    return error as Error;
  }
  throw new Error('the query was not refused');
};

/** Reads the refused view through the queue, then says whether another read waits. */
const queueAfterRefusal = async () => {
  const refused = network.cached('refused', askQuorum).catch(() => 'refused');
  await jest.advanceTimersByTimeAsync(100);
  let other = 'waits';
  network
    .cached('other', async () => 'read')
    .then((value) => {
      other = value;
    });
  await jest.advanceTimersByTimeAsync(500);
  const seen = other;
  await jest.advanceTimersByTimeAsync(120000);
  await refused;
  return seen;
};

const json = (body: unknown) => ({
  ok: true,
  status: 200,
  json: async () => body,
  text: async () => JSON.stringify(body)
});
const realFetch = globalThis.fetch;

beforeEach(() => {
  jest.resetModules();
  jest.useFakeTimers();
  posts = 0;
  network = require('multisig/network');
  reads = require('multisig/reads');
  (globalThis as any).fetch = async (url: string) => {
    if (String(url).includes('/tokens')) return json([]);
    if (String(url).includes('/economics')) return json({ price: 10 });
    return json({
      address: OTHER,
      balance: '0',
      nonce: 0,
      codeHash: Buffer.alloc(32, 7).toString('base64'),
      ownerAddress: OTHER
    });
  };
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});

const WORDS = [
  'unknown vesting',
  'nope 429',
  'error 1015',
  'Too Many Requests',
  'timeout',
  'Network Error',
  'Failed to fetch'
];

test.each(WORDS)(
  'a contract refusing with "%s" has answered',
  async (words) => {
    answerQueriesWith(refusal('user error', words));
    expect(network.isTransient(await thrown())).toBe(false);
  }
);

test.each(WORDS)(
  'a contract refusing with "%s" is asked once and holds no other read',
  async (words) => {
    answerQueriesWith(refusal('user error', words));
    expect(await queueAfterRefusal()).toBe('read');
    expect(posts).toBe(1);
  }
);

test.each([
  ['out of gas', 'not enough gas'],
  ['execution failed', 'unreachable']
])('the node\'s "%s" is the contract\'s answer too', async (code, message) => {
  answerQueriesWith(refusal(code, message));
  expect(network.isTransient(await thrown())).toBe(false);
});

test('the list learns that the code behind the address is not known', async () => {
  answerQueriesWith(refusal('user error', 'unknown vesting'));
  const reading = reads.readCard(OTHER);
  reading.catch(() => {});
  await jest.advanceTimersByTimeAsync(120000);
  const card = await reading;
  expect(card.quorum).toBeNull();
  expect(card.identity).toBe('other');
});

test('the words themselves reach the page as before', async () => {
  answerQueriesWith(refusal('user error', 'unknown vesting'));
  expect((await thrown()).message).toBe(
    'Request error on url [query]: [unknown vesting]'
  );
});

test('control: the API saying 429 is not an answer and holds the queue', async () => {
  answerQueriesWith({
    status: 429,
    data: { statusCode: 429, message: 'Too Many Requests' }
  });
  expect(network.isTransient(await thrown())).toBe(true);
  posts = 0;
  expect(await queueAfterRefusal()).toBe('waits');
  expect(posts).toBeGreaterThan(1);
});

test.each([
  ['the gateway failing', refusal('internal_issue', 'sending request error')],
  ['a node without the contract', refusal('contract not found', 'no account')],
  ['a body that is not JSON', { status: 502, data: '<html>Bad gateway' }],
  ['a dropped connection', { drop: 'socket hang up' }]
] as [string, Http][])('control: %s is not an answer', async (_name, http) => {
  answerQueriesWith(http);
  expect(network.isTransient(await thrown())).toBe(true);
});

test('control: a view that ran out of time on the node is asked again', async () => {
  answerQueriesWith(
    refusal('execution failed', 'execution failed with timeout')
  );
  const reading = network.cached('slow', askQuorum).catch(() => 'refused');
  await jest.advanceTimersByTimeAsync(120000);
  await reading;
  expect(posts).toBeGreaterThan(1);
});
