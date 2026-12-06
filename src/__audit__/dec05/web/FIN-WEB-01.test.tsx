/**
 * FIN-WEB-01: the sign-in proof can be got round (the fix of SIN-01, 6 Nov 2026).
 *
 * helpers/provenSignIn checks that the session's address is the key that
 * signed the login token, and ends the session when it is not. It is called
 * from one place only: the handler the app gives sdk-dapp's unlock panel. The
 * panel calls that handler after sdk-dapp's whole login routine has returned.
 * But the routine stores the session first (loginAction and setAccount, which
 * the store writes to this tab's sessionStorage at once) and then waits for a
 * read of the API's gas-price advice, GET /transactions/ppu/<shard>, a request
 * with no timeout. So:
 *
 *   - while that read does not answer, the app is signed in as whatever
 *     address the wallet's answer named, and the check has not run;
 *   - a page loaded again in that window (a reload, a navigation) starts on
 *     the stored session, and nothing checks it then: not initApp, not
 *     index.tsx, not signOnly.
 *
 * Every case runs the app's real entry and sdk-dapp's real login and restore
 * code; what is faked is said in signInPage.ts.
 *
 * Run, from the app folder: npx jest src/__audit__/dec05/web/FIN-WEB-01.test.tsx
 */
import '../../display/restoreSetImmediate';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  closeTab,
  freshTab,
  gasPriceRead,
  honest,
  loadPage,
  naming,
  toasts,
  twoKeys,
  until
} from './signInPage';

// The network this build is for does not matter here; devnet, whatever copy
// src/config/index.ts holds on this machine.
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

// Each case loads the app's real entry, some of them twice, and a wait for
// the stored session runs its full four seconds when the session is refused
// before the first look (added with the fix, 5 Dec 2026).
jest.setTimeout(30000);

beforeEach(freshTab);
afterEach(closeTab);

describe('control: what the sign-in check does today, when it gets to run', () => {
  it('the stand-in for initConfig.ts says what the file says', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/initConfig.ts'),
      'utf8'
    );
    expect(source).toContain(
      'storage: { getStorageCallback: () => sessionStorage }'
    );
    expect(source).toMatch(
      /export const config: InitAppType = \{[^}]*\},\s*dAppConfig\s*\};/
    );
  });

  it('an honest wallet is signed in, and stays signed in when the page is loaded again', async () => {
    const { key } = twoKeys();
    gasPriceRead(true);
    const first = await loadPage(honest(key));
    expect(first.session()).toBe('no session');
    await first.connect();
    expect(first.session()).toBe(key.address);
    expect(await until(() => first.header() === key.address)).toBe(true);

    const again = await loadPage(honest(key));
    expect(again.session()).toBe(key.address);
    expect(again.header()).toBe(key.address);
    await expect(again.sign(key.address)).resolves.toHaveLength(1);
  });

  it('a wallet that names an address it did not sign for is refused, when the gas-price read answers', async () => {
    const { key, other } = twoKeys();
    gasPriceRead(true);
    const page = await loadPage(naming(key, other.address));
    await page.connect();
    // The wallet was asked and gave that answer; the check ended the session
    // and told the wallet and the person.
    expect(page.wallet.tokenAsked).not.toBe('');
    expect(page.session()).toBe('no session');
    expect(page.wallet.loggedOut).toBeGreaterThanOrEqual(1);
    expect(toasts()).toContain('Sign-in refused');
    expect(await until(() => page.header() === '')).toBe(true);
  });
});

describe('the same answer, while the gas-price read has not answered', () => {
  it('the app must not be the address the wallet named', async () => {
    const { key, other } = twoKeys();
    gasPriceRead(false);
    const page = await loadPage(naming(key, other.address));
    page.connect().catch(() => undefined);
    // sdk-dapp has stored the session by now; the check has had four seconds.
    await until(() => page.session() !== 'no session');
    await until(() => page.session() !== other.address);
    // Refused, or the key that signed: never the address the wallet named.
    expect([key.address, 'no session']).toContain(page.session());
    expect(page.header()).not.toBe(other.address);
  });

  it('nor after the page is loaded again in that window', async () => {
    const { key, other } = twoKeys();
    gasPriceRead(false);
    const first = await loadPage(naming(key, other.address));
    first.connect().catch(() => undefined);
    // sdk-dapp's store has written the session to this tab's storage by now,
    // before any check: that is what the next load starts on.
    await until(() => first.session() !== 'no session');

    // A reload, or a navigation back to the site: the API answers this time.
    gasPriceRead(true);
    const again = await loadPage(naming(key, other.address));
    await until(() => again.session() !== other.address, 2000);
    expect([key.address, 'no session']).toContain(again.session());
    expect(again.header()).not.toBe(other.address);
  });

  it('and nothing is signed for the named address after that reload', async () => {
    // Either gate serves: a start that refuses the stored session, or a
    // signing step that refuses a session nobody proved.
    const { key, other } = twoKeys();
    gasPriceRead(false);
    const first = await loadPage(naming(key, other.address));
    first.connect().catch(() => undefined);
    await until(() => first.session() !== 'no session');

    gasPriceRead(true);
    const again = await loadPage(naming(key, other.address));
    await until(() => again.session() !== other.address, 2000);
    if (again.session() !== other.address) return; // refused at the door
    await expect(again.sign(other.address)).rejects.toThrow();
  });
});
