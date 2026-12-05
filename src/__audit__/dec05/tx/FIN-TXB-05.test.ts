// FIN-TXB-05: the ceiling on a signature's cost (SNP-01) is got round through
// the gas limit, which may come back from the wallet as high as it likes.
//
// signOnly (helpers/signAndSendTransactions) refuses a gas price above ten
// times what was built, and says why: it "caps a signature's cost at about a
// thousandth of an EGLD". The fee is the price times the gas, and the gas limit
// is only held from below ("down it may not"). The audit of 6 Nov listed a
// higher gas limit among what "costs the signer nothing". It does cost: the
// network gives nothing back when a call is given more than ten times the gas
// it uses. Measured on devnet on 5 Dec 2026: the same call to a safe, which
// used 3,513,908 gas, cost 0.000098 with a limit of 4,216,691 and 0.00066287
// with a limit of 60,000,000 (gasUsed = gasLimit), transactions 2e168235… and
// ae4eb8c1… .
//
// So the hands SNP-01 named (sdk-dapp's panel, a wallet's page, the wallet)
// can hand back the same signature with the network's maximum, 600,000,000
// gas, at ten times the price: about 0.06 EGLD for one signature, sixty times
// the cap the fix states and more than half of what SNP-01 itself showed
// (0.1 EGLD). At the price as built, 600,000,000 alone costs 0.006 EGLD, sixty
// ordinary signatures. The signer pays, never the safe.
//
// Correct behaviour: a gas limit far above what was built is refused like a
// gas price far above it; nothing is sent and the nonce goes back. What a
// guardian adds (50,000) still passes.
//
// The real sdk-dapp DappProvider and store run; the wallet, the network reads
// and the send are fakes. Nothing touches a network.
import { Address, Transaction } from '@multiversx/sdk-core';
import { getAccount } from '@multiversx/sdk-dapp/out/methods/account/getAccount';
import { DappProvider } from '@multiversx/sdk-dapp/out/providers/DappProvider/DappProvider';
import { setAccountProvider } from '@multiversx/sdk-dapp/out/providers/helpers/accountProvider';
import {
  setAccount,
  setAccountNonce
} from '@multiversx/sdk-dapp/out/store/actions/account/accountActions';
import { loginAction } from '@multiversx/sdk-dapp/out/store/actions/sharedActions/sharedActions';
import { signAction } from 'multisig/actions';
import { feeOf, GUARDIAN_GAS, MAX_GAS } from 'multisig/gas';

const SIGNER = new Address(new Uint8Array(32).fill(0x11)).toBech32();
const SAFE = Address.newFromHex(
  `00000000000000000500${'22'.repeat(22)}`
).toBech32();
const CHAIN_NONCE = 10;
/** What a signature is simulated at here; the app adds a fifth. */
const BUILT_GAS = 6_000_000n;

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
  api: async () => ({ isGuarded: false }),
  networkProvider: {
    getAccount: async () => ({ nonce: 10n }),
    estimateTransactionCost: async () => ({ gasLimit: 5000000 })
  }
}));

const network = { sent: [] as Transaction[] };
jest.mock('@multiversx/sdk-dapp/out/managers/TransactionManager', () => ({
  TransactionManager: {
    getInstance: () => ({
      send: async (transactions: Transaction[]) => {
        network.sent.push(...transactions);
        return transactions;
      },
      track: async () => 'session'
    })
  }
}));
// trackSent opens its toast's session itself now: stubbed, as track was
// (FIN-TXB-01, 5 Dec 2026).
jest.mock('helpers/settleTrackedTransactions', () => ({
  ...jest.requireActual('helpers/settleTrackedTransactions'),
  openSettledSession: () => 'session'
}));

/** What comes back from the wallet, in place of what was given. */
const wallet = {
  rewrite: (given: Transaction[]): Transaction[] => given
};
const rawProvider = {
  init: async () => true,
  isInitialized: () => true,
  getType: () => 'metamask',
  getAddress: async () => SIGNER,
  signTransactions: async (transactions: Transaction[]) => {
    const returned = wallet.rewrite(transactions);
    for (const transaction of returned)
      transaction.signature = new Uint8Array(64);
    return returned;
  }
};

/** The given transaction with its gas changed, as a page on the way could. */
const withGas = (given: Transaction, gasLimit: bigint, priceTimes = 1) =>
  Transaction.newFromPlainObject({
    ...given.toPlainObject(),
    gasLimit: Number(gasLimit),
    gasPrice: Number(given.gasPrice) * priceTimes
  });

/** The most the network may take for it, in EGLD: all of its gas, at its price. */
const worstFee = (transaction: Transaction) =>
  (Number(feeOf(transaction.gasLimit, transaction.data.length)) *
    (Number(transaction.gasPrice) / 1e9)) /
  1e18;

const signer = { address: SIGNER, nonce: CHAIN_NONCE };

beforeAll(() => {
  loginAction({ address: SIGNER, providerType: 'metamask' } as any);
  setAccount({
    address: SIGNER,
    nonce: CHAIN_NONCE,
    balance: '1000000000000000000',
    isGuarded: false
  } as any);
  setAccountProvider(new DappProvider(rawProvider as any));
});

beforeEach(() => {
  network.sent = [];
  wallet.rewrite = (given) => given;
  setAccountNonce(CHAIN_NONCE);
});

test('control: the gas that was built comes back, and that is sent', async () => {
  await signAction(signer, SAFE, 7);
  expect(network.sent).toHaveLength(1);
  expect(network.sent[0].gasLimit).toBe(BUILT_GAS);
  expect(worstFee(network.sent[0])).toBeLessThan(0.001);
});

test("control: a guardian's 50,000 more is the wallet doing its work", async () => {
  wallet.rewrite = ([given]) => [withGas(given, given.gasLimit + GUARDIAN_GAS)];
  await signAction(signer, SAFE, 7);
  expect(network.sent).toHaveLength(1);
  expect(network.sent[0].gasLimit).toBe(BUILT_GAS + GUARDIAN_GAS);
});

test('control: ten times the price at the gas that was built stays near a thousandth of an EGLD', async () => {
  wallet.rewrite = ([given]) => [withGas(given, given.gasLimit, 10)];
  await signAction(signer, SAFE, 7);
  expect(network.sent).toHaveLength(1);
  expect(worstFee(network.sent[0])).toBeLessThan(0.002);
});

test("the network's maximum gas at the price that was built: nothing is sent, and the nonce goes back", async () => {
  wallet.rewrite = ([given]) => [withGas(given, MAX_GAS)];
  await expect(signAction(signer, SAFE, 7)).rejects.toThrow(/gas/i);
  expect(network.sent).toEqual([]);
  expect(getAccount().nonce).toBe(CHAIN_NONCE);
});

test('whatever a wallet returns, one signature cannot cost more than a hundredth of an EGLD', async () => {
  // The most signOnly lets through today: all the gas a transaction may have,
  // at ten times the price.
  wallet.rewrite = ([given]) => [withGas(given, MAX_GAS, 10)];
  await signAction(signer, SAFE, 7).catch(() => undefined);
  // Refused (nothing sent: 0), or sent at a cost near the thousandth the
  // ceiling was set for. In EGLD.
  const costliestSent = Math.max(0, ...network.sent.map(worstFee));
  expect(costliestSent).toBeLessThan(0.01);
});
