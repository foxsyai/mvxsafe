// Not a test. The page under test for the sign-in findings of 5 Dec 2026: the
// app's REAL entry (src/index.tsx: sdk-dapp's real initApp, then the real App
// with its header and Connect button), sdk-dapp's real login and restore code,
// and the app's own login handler, in the order sdk-dapp's panel runs them
// (UnlockPanelManager.handleLogin: create the provider, await provider.login(),
// call the handler).
//
// "Loading the page" resets every module, as a reload does, and keeps this
// tab's sessionStorage. The fakes, installed by the test file with the
// factories below: the wallet (it answers as the case says), the network (no
// request leaves; the test decides whether the gas-price read answers),
// sdk-dapp-ui's custom elements, and the pages behind the header.

type Harness = typeof import('../../nov06/signin/harness');
export type LoginAnswer = import('../../nov06/signin/harness').LoginAnswer;
type Wallet = InstanceType<Harness['WalletUnderTest']>;
export type Key = ReturnType<Harness['newKey']>;
type Answer = (harness: Harness, token: string) => Promise<LoginAnswer>;

const shared = globalThis as any;

/** What each jest.mock in the test files is given. */
export const mocks = {
  // src/initConfig.ts imports two stylesheets, which jest.config.js maps to a
  // package that is not installed. So its one object is repeated here, with the
  // real dAppConfig in it; a control in FIN-WEB-01 checks the file still says
  // the same.
  initConfig: () => ({
    config: {
      storage: { getStorageCallback: () => window.sessionStorage },
      dAppConfig: jest.requireActual('dAppConfig').dAppConfig
    }
  }),
  // The block the API would have answered with, for the login token.
  latestBlock: () => ({
    getLatestBlockHash: async () => ({
      hash: 'ab'.repeat(32),
      timestamp: Math.floor(Date.now() / 1000) - 12
    })
  }),
  // The API answers for any address asked, as it does for a real one.
  account: () => ({
    fetchAccount: async ({ address }: { address: string }) => ({
      address,
      nonce: 3,
      balance: '0',
      shard: 1,
      username: '',
      isGuarded: false,
      txCount: 0,
      scrCount: 0
    })
  }),
  websocket: () => ({
    registerWebsocketListener: async () => undefined,
    websocketManager: { closeConnectionRef: undefined }
  }),
  tracking: () => ({ trackTransactions: () => undefined }),
  // sdk-dapp's gas-price read is the REAL one (setGasStationMetadata and
  // getGasStationMetadataFromApi); axios under it is the fake. Like axios, it
  // gives up on a request after `defaults.timeout` when one is set, and waits
  // for ever when none is. create() gives a new instance, as axios does:
  // sdk-dapp replaces `get` on the one it creates for itself.
  axios: () => {
    const make = () => {
      const instance: any = {
        defaults: { timeout: 0 },
        interceptors: {
          request: { use: () => 0, eject: () => undefined },
          response: { use: () => 0, eject: () => undefined }
        },
        post: async () => {
          throw new Error('offline');
        },
        create: () => make()
      };
      instance.get = (url: string, options?: { timeout?: number }) => {
        const answer: Promise<unknown> = shared.__apiGet(String(url));
        const timeout = options?.timeout ?? instance.defaults.timeout;
        if (!timeout) return answer;
        return Promise.race([
          answer,
          new Promise((_resolve, reject) =>
            setTimeout(
              () => reject(new Error(`timeout of ${timeout}ms exceeded`)),
              timeout
            )
          )
        ]);
      };
      return instance;
    };
    const axios = make();
    return { __esModule: true, default: axios, ...axios };
  },
  // sdk-dapp-ui's custom elements do not run under jsdom.
  customElements: () => ({ defineCustomElements: async () => undefined }),
  toasts: () => {
    const manager = {
      init: async () => undefined,
      createCustomToast: async (toast: { title?: string }) => {
        shared.__toasts.push(String(toast?.title ?? ''));
        return 'toast';
      },
      destroy: () => undefined
    };
    return { ToastManager: { getInstance: () => manager } };
  },
  // The wallet under test, whichever way sdk-dapp or the app asks for one.
  providerFactory: () => ({
    ProviderFactory: {
      customProviders: [],
      create: (options: unknown) => shared.__createProvider(options),
      destroy: async () => undefined
    }
  }),
  lib: () => ({
    ...jest.requireActual('lib/sdkCore'),
    ...jest.requireActual('lib/sdkDapp/sdkDapp.helpers'),
    ...jest.requireActual('lib/sdkDapp/sdkDapp.hooks'),
    ...jest.requireActual('lib/sdkDapp/sdkDapp.types'),
    // The panel itself is sdk-dapp-ui; what it is given is what counts.
    UnlockPanelManager: {
      init: (options: unknown) => shared.__panelInit(options)
    }
  }),
  // The pages are not what is tested: the header and its Connect button are.
  routes: () => ({ routes: [] }),
  settler: () => ({ settleTrackedTransactions: () => undefined }),
  addressBook: () => ({ getLabel: () => '', readHerotag: async () => '' }),
  network: () => {
    const offline = async () => {
      throw new Error('offline');
    };
    return {
      chainId: 'D',
      networkName: 'devnet',
      explorerUrl: 'https://explorer.invalid',
      forget: () => undefined,
      clearCache: () => undefined,
      api: offline,
      apiFresh: offline,
      gatewayFresh: offline,
      networkProvider: {}
    };
  }
};

/** One load of the page: its own modules, as after a reload. */
export interface Page {
  wallet: Wallet;
  /** True once the app has rendered into #root. */
  rendered: () => boolean;
  /** Whom the app takes the person for. */
  session: () => string;
  /** Whom the header says is connected, or '' when it offers Connect. */
  header: () => string;
  /** Presses Connect and picks the wallet, as sdk-dapp's panel then does. */
  connect: () => Promise<void>;
  /** The app's own signing step, for a call built for `sender`. */
  sign: (sender: string) => Promise<unknown>;
  stop: () => void;
}

export const until = async (check: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return check();
};

/** The gas-price read: answered at once, or left without an answer. */
export const gasPriceRead = (answers: boolean) => {
  shared.__apiGet = (url: string) => {
    if (!url.includes('/transactions/ppu/')) {
      return Promise.reject(new Error('offline'));
    }
    return answers
      ? Promise.resolve({ data: { lastBlock: 7, fast: 11, faster: 12 } })
      : new Promise(() => undefined);
  };
};

const pages: Page[] = [];

/**
 * Starts loading the page: the app's real entry, on whatever this tab's
 * sessionStorage holds. `answer` is what the wallet says when asked to sign in.
 * Returns at once; `rendered()` says when the app is on the page.
 */
export const startPage = (answer: Answer): Page => {
  jest.resetModules();
  document.body.innerHTML = '<div id="root"></div>';
  const root = document.getElementById('root') as HTMLElement;

  const harness: Harness = require('../../nov06/signin/harness');
  const wallet = new harness.WalletUnderTest((token) => answer(harness, token));
  // It signs what it is given and returns it as it was, like a real wallet.
  wallet.signsAsGiven = true;
  shared.__createProvider = () => harness.asAccountProvider(wallet);

  let loginHandler: (() => unknown) | null = null;
  shared.__panelInit = (options: { loginHandler: () => unknown }) => {
    loginHandler = options.loginHandler;
    return { openUnlockPanel: () => undefined };
  };

  // src/index.tsx: initApp(config), then the App is rendered.
  require('../../../index');

  const {
    getAddress
  } = require('@multiversx/sdk-dapp/out/methods/account/getAddress');
  const {
    getIsLoggedIn
  } = require('@multiversx/sdk-dapp/out/methods/account/getIsLoggedIn');
  const {
    LogoutManager
  } = require('@multiversx/sdk-dapp/out/managers/LogoutManager/LogoutManager');
  const {
    ProviderFactory
  } = require('@multiversx/sdk-dapp/out/providers/ProviderFactory');
  const { signOnly } = require('helpers/signAndSendTransactions');
  const { Address, Transaction } = require('@multiversx/sdk-core');

  const session = () => (getIsLoggedIn() ? getAddress() : 'no session');

  const page: Page = {
    wallet,
    rendered: () => root.childElementCount > 0,
    session,
    header: () =>
      root
        .querySelector('[aria-label^="Connected as "]')
        ?.getAttribute('aria-label')
        ?.replace(/^Connected as (\S+)\. .*$/, '$1') ?? '',
    connect: async () => {
      const button = Array.from(root.querySelectorAll('button')).find(
        (candidate) => candidate.textContent === 'Connect'
      );
      if (!button) throw new Error('no Connect button on the page');
      button.click();
      if (!loginHandler) throw new Error('the panel was given no handler');
      const handler: () => unknown = loginHandler;
      // UnlockPanelManager.handleLogin, for a handler that takes no arguments.
      const provider = await ProviderFactory.create({ type: 'metamask' });
      await provider.login();
      await handler();
    },
    sign: (sender: string) =>
      signOnly([
        new Transaction({
          sender: new Address(sender),
          receiver: new Address(harness.newContractAddress()),
          value: 0n,
          data: Buffer.from('sign@0a'),
          chainID: 'D',
          gasLimit: 10_000_000n,
          nonce: 3n
        })
      ]),
    stop: () => LogoutManager.getInstance().stop()
  };
  pages.push(page);
  return page;
};

/** Loads the page and waits until the app is on it. */
export const loadPage = async (answer: Answer): Promise<Page> => {
  const page = startPage(answer);
  if (!(await until(page.rendered))) throw new Error('the page did not render');
  return page;
};

/** An honest wallet: it answers with its own key, which signed the token. */
export const honest =
  (key: Key): Answer =>
  async (harness, token) => ({
    address: key.address,
    signature: await harness.signLoginToken(key.secret, key.address, token)
  });

/** A wallet that signs with its own key and names another address (SIN-01). */
export const naming =
  (key: Key, other: string): Answer =>
  async (harness, token) => ({
    address: key.address,
    signature: await harness.signLoginToken(key.secret, key.address, token),
    impersonate: other
  });

/** Two keys: the wallet's own, and one it holds no key for. */
export const twoKeys = () => {
  const { newKey } = require('../../nov06/signin/harness') as Harness;
  return { key: newKey(), other: newKey() };
};

let quiet: jest.SpyInstance[] = [];

/** Before each case: an empty tab, and a quiet console. */
export const freshTab = () => {
  // jsdom has no canvas; the header measures the address with one.
  HTMLCanvasElement.prototype.getContext = (() => null) as any;
  window.sessionStorage.clear();
  window.localStorage.clear();
  shared.__toasts = [];
  quiet = [
    jest.spyOn(console, 'error').mockImplementation(() => undefined),
    jest.spyOn(console, 'warn').mockImplementation(() => undefined),
    jest.spyOn(console, 'log').mockImplementation(() => undefined)
  ];
};

/** After each case: every page loaded in it is stopped. */
export const closeTab = () => {
  pages.splice(0).forEach((page) => page.stop());
  quiet.forEach((spy) => spy.mockRestore());
  document.body.innerHTML = '';
};

/** The titles of the toasts the app has shown. */
export const toasts = (): string[] => shared.__toasts;
