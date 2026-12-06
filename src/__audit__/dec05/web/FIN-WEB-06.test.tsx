/**
 * FIN-WEB-06: a signed-in tab stays blank for as long as one read of the API
 * does not answer.
 *
 * src/index.tsx renders the app only when sdk-dapp's initApp has returned, and
 * for a tab that is signed in initApp ends by waiting for the API's gas-price
 * advice, GET /transactions/ppu/<shard>: plain axios, no timeout, no retry.
 * While that request hangs (an outage, a stalled connection), the visitor who
 * is signed in gets an empty page on every load, and the one who is not gets
 * the whole site. It is the blank page of 6 Nov 2026 (/websocket/config), one
 * await further down: that request was removed, this one was not.
 *
 * The app's real entry and sdk-dapp's real initApp run here; what is faked is
 * said in signInPage.ts. The axios stand-in honours a timeout the way axios
 * does, so a fix that gives the request one passes too.
 *
 * Run, from the app folder: npx jest src/__audit__/dec05/web/FIN-WEB-06.test.tsx
 */
import '../../display/restoreSetImmediate';
import {
  closeTab,
  freshTab,
  gasPriceRead,
  honest,
  loadPage,
  startPage,
  twoKeys
} from './signInPage';

jest.mock('config', () => jest.requireActual('config/config.devnet'));
jest.mock('../../../initConfig', () =>
  require('./signInPage').mocks.initConfig()
);
jest.mock(
  '@multiversx/sdk-dapp/out/services/nativeAuth/helpers/getLatestBlockHash',
  () => require('./signInPage').mocks.latestBlock()
);
jest.mock('@multiversx/sdk-dapp/out/utils/account/fetchAccount', () =>
  require('./signInPage').mocks.account()
);
jest.mock(
  '@multiversx/sdk-dapp/out/methods/initApp/websocket/registerWebsocket',
  () => require('./signInPage').mocks.websocket()
);
jest.mock(
  '@multiversx/sdk-dapp/out/methods/trackTransactions/trackTransactions',
  () => require('./signInPage').mocks.tracking()
);
jest.mock('axios', () => require('./signInPage').mocks.axios());
jest.mock('@multiversx/sdk-dapp/out/lib/sdkDappUi', () =>
  require('./signInPage').mocks.customElements()
);
jest.mock('@multiversx/sdk-dapp/out/managers/ToastManager/index', () =>
  require('./signInPage').mocks.toasts()
);
jest.mock('@multiversx/sdk-dapp/out/providers/ProviderFactory', () =>
  require('./signInPage').mocks.providerFactory()
);
jest.mock('lib', () => require('./signInPage').mocks.lib());
jest.mock('routes', () => require('./signInPage').mocks.routes());
jest.mock('helpers/settleTrackedTransactions', () =>
  require('./signInPage').mocks.settler()
);
jest.mock('multisig/addressBook', () =>
  require('./signInPage').mocks.addressBook()
);
jest.mock('multisig/network', () => require('./signInPage').mocks.network());

beforeEach(freshTab);
afterEach(() => {
  jest.useRealTimers();
  closeTab();
});

/** A minute passes on the page that is loading. */
const aMinuteLater = async (load: () => { rendered: () => boolean }) => {
  jest.useFakeTimers();
  const page = load();
  await jest.advanceTimersByTimeAsync(60_000);
  jest.useRealTimers();
  return page.rendered();
};

it('control: a visitor who is not signed in gets the page, whatever that read does', async () => {
  const { key } = twoKeys();
  gasPriceRead(false);
  expect(await aMinuteLater(() => startPage(honest(key)))).toBe(true);
});

it('control: signed in, the page comes back when the read answers', async () => {
  const { key } = twoKeys();
  gasPriceRead(true);
  const first = await loadPage(honest(key));
  await first.connect();
  expect(first.session()).toBe(key.address);
  expect(await aMinuteLater(() => startPage(honest(key)))).toBe(true);
});

it('signed in, the page still comes back when the read does not answer', async () => {
  const { key } = twoKeys();
  gasPriceRead(true);
  const first = await loadPage(honest(key));
  await first.connect();
  expect(first.session()).toBe(key.address);

  // The API stops answering that one request; the tab is loaded again.
  gasPriceRead(false);
  expect(await aMinuteLater(() => startPage(honest(key)))).toBe(true);
});
