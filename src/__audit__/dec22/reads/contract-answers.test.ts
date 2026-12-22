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
 *  - write 429 in them: the one queue every read shares was paused, again at
 *    each attempt;
 *  - answer with bytes that do not decode, and have the same two effects: the
 *    SDK's error quotes those bytes (review of the first fix).
 *
 * Expected: a refusal that carries the node's code is the contract's answer,
 * whatever it says, and so is an answer that cannot be decoded. The shipped network.ts and the real SDK run here; only the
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
/** Every view answered, with these parts for each function. */
const answerViewsWith = (parts: Record<string, string[]>, body?: unknown) => {
  (network.networkProvider as any).axios = {
    default: {
      post: async (_url: string, query: { funcName: string }) => {
        posts++;
        return {
          data: body ?? {
            returnCode: 'ok',
            returnMessage: '',
            returnData: (parts[query.funcName] ?? []).map((part) =>
              Buffer.from(part, 'latin1').toString('base64')
            )
          }
        };
      }
    }
  };
};
const cardOf = async () => {
  const reading = reads.readCard(OTHER);
  reading.catch(() => {});
  await jest.advanceTimersByTimeAsync(120000);
  return reading;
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

test("a trap, whatever the node calls it, is the contract's answer too", async () => {
  answerQueriesWith(refusal('execution failed', 'unreachable'));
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
  ['the node out of gas', refusal('out of gas', 'not enough gas')],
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

test('an empty answer is an answer: the unknown code is said', async () => {
  answerViewsWith({});
  const card = await cardOf();
  expect(card.quorum).toBeNull();
  expect(card.identity).toBe('other');
});

test.each(['429', 'Too Many Requests'])(
  'a board member written "%s" holds no other read',
  async (member) => {
    answerViewsWith({ getQuorum: ['\x02'], getAllBoardMembers: [member] });
    const reading = reads.readCard(OTHER).catch(() => null);
    await jest.advanceTimersByTimeAsync(3000);
    let other = 'waits';
    network
      .cached('other', async () => 'read')
      .then((value) => {
        other = value;
      });
    await jest.advanceTimersByTimeAsync(1000);
    expect(other).toBe('read');
    await jest.advanceTimersByTimeAsync(120000);
    await reading;
  }
);

test('a trap that says 429 holds no other read either', async () => {
  answerQueriesWith(refusal('execution failed', 'trap 429'));
  expect(await queueAfterRefusal()).toBe('read');
});

test('control: a page in place of an answer is not the contract speaking', async () => {
  answerViewsWith({}, '<html>Sign in to this network</html>');
  await expect(cardOf()).rejects.toThrow();
});

test('control: a card that decodes is read whole', async () => {
  answerViewsWith({
    getQuorum: ['\x02'],
    getAllBoardMembers: ['a'.repeat(32), 'b'.repeat(32)],
    getActionLastIndex: ['\x05']
  });
  const card = await cardOf();
  expect(card).toMatchObject({ quorum: 2, boardSize: 2, actionCount: 5 });
});

test('a card not read keeps what the API said of the contract', async () => {
  answerQueriesWith({ drop: 'socket hang up' });
  await expect(cardOf()).rejects.toMatchObject({
    message: expect.stringContaining('socket hang up'),
    seen: { identity: 'other', ownerAddress: OTHER }
  });
});

/** The network tries a call and the contract it calls refuses in these words. */
const refuseTrialsWith = (returnMessage: string) => {
  const proxy = (network.networkProvider as any).backingProxyNetworkProvider;
  proxy.axios = {
    default: {
      get: async () => ({
        data: {
          data: { account: { address: OTHER, nonce: 0, balance: '0' } },
          code: 'successful'
        }
      }),
      post: async () => {
        posts++;
        return {
          data: { data: { txGasUnits: 0, returnMessage }, code: 'successful' }
        };
      }
    }
  };
};

test.each(['try later 429', 'Too Many Requests', 'timeout'])(
  'a call that fails its trial with "%s" is tried once and holds no other read',
  async (words) => {
    refuseTrialsWith(words);
    const { trialAsSafe } = require('multisig/inspect');
    const trial = trialAsSafe(OTHER, OTHER, 0n, 'anything');
    await jest.advanceTimersByTimeAsync(100);
    let other = 'waits';
    network
      .cached('other', async () => 'read')
      .then((value) => {
        other = value;
      });
    await jest.advanceTimersByTimeAsync(500);
    expect(other).toBe('read');
    await jest.advanceTimersByTimeAsync(120000);
    expect(await trial).toMatchObject({
      how: 'refused',
      error: { message: words }
    });
    expect(posts).toBe(1);
  }
);
