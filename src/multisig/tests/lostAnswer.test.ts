// A 5xx from in front of the API says nothing about whether the transaction
// was passed on, so it is worded like a timeout: it may still have gone
// through (FIN-TXB-06, 5 Dec 2026). The network's own refusal keeps its words.
import { explainWalletFailure } from 'multisig/walletFailure';

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

test.each([
  'Request failed with status code 502',
  'Service Unavailable',
  'Request failed with status code 504',
  'Bad Gateway',
  'timeout of 15000ms exceeded'
])('"%s" may still have gone through', (message) => {
  expect(explainWalletFailure(new Error(message), 'The signature')).toMatch(
    /^The signature may still have gone through/
  );
});

test("control: the network's own refusal is said in its words", () => {
  expect(
    explainWalletFailure(
      'transaction generation failed: invalid transaction nonce',
      'The signature'
    )
  ).toBe(
    'The signature did not go through: transaction generation failed: invalid transaction nonce'
  );
});

test('control: a refusal of the rate limit is a refusal: nothing went in', () => {
  expect(
    explainWalletFailure(
      new Error('Request failed with status code 429'),
      'The signature'
    )
  ).toMatch(/did not go through/);
});
