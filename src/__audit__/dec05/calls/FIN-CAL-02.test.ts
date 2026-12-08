/**
 * @jest-environment node
 */
// FIN-CAL-02: a cancel key placed in a safe by a STRANGER is cancelled on an
// all-green card, and nothing tells the board the safe did not create the
// vesting behind it.
//
// mvxvest cancel keys are ordinary bearer NFTs: mvxvest mints one to whoever
// creates a cancelable vesting (keys.rs mint_key), and the holder can send it
// anywhere (the cancel action itself is an ESDTNFTTransfer of the key, so the
// safe transfers them -- they are transferable by construction). So ANYONE can
// create a cancelable vesting on the pinned mvxvest, with any beneficiary and
// any label they like, and send its cancel key to a target safe (a safe that
// is payableBySc, as mvxsafe requires for vestings, accepts it).
//
// The UI tells the signer these keys are the safe's own: HeldCancelKeys says
// "One for each cancelable vesting this safe created", and the cancel form says
// "It gets one for each cancelable vesting it creates." inspect never checks
// that. inspectCancel reads the vesting (readVestingOfCancelKey -> VestingState,
// which INCLUDES `creator`) but renders only an "ok" line naming the
// beneficiary and label; it never shows or checks `creator`. A departing
// beneficiary can mint a look-alike vesting (same beneficiary, same label) and
// drop its cancel key in the safe, so that when the board means to cancel the
// REAL vesting they can be led to cancel the decoy instead -- the decoy's
// unvested comes back (worthless/attacker-funded), the action is "used up", and
// the real vesting keeps vesting, while the card for both keys looks identical.
//
// Correct behaviour: the card must surface who created the vesting and warn
// when it was not this safe, so the board can tell a key it placed itself from
// one a stranger placed. The control (a vesting the safe really created) must
// get no such warning and still read green.
jest.mock('multisig/network', () => {
  const base =
    require('../../../multisig/tests/contractsMock').contractsNetworkMock;
  return {
    ...base,
    api: async (path: string) => {
      // The safe holds the key now (so the card is the clean, green case).
      if (/\/accounts\/[^/]+\/nfts\/[^/]+$/.test(path)) return { balance: '1' };
      return base.api(path);
    }
  };
});
jest.mock('multisig/vestingReads', () => ({
  ...jest.requireActual('multisig/vestingReads'),
  readVestingFacts: jest.fn(async () => mockFacts),
  readVestingOfCancelKey: jest.fn(async () => mockVesting.current)
}));

import { Address } from '@multiversx/sdk-core';
import { inspectAction } from 'multisig/inspect';
import { mvxvestFor, VestingFacts } from 'multisig/vesting';
import { VestingState } from 'multisig/vestingReads';
import { ALICE, CAROL, SAFE } from '../../display/fixtures';

const pin = mvxvestFor('devnet')!;
const UNIT = 10n ** 18n;
const TOKEN = 'GRANT-abcdef'; // a placeholder fungible token (not a real id)

const mockFacts: VestingFacts = {
  codeHash: pin.codeHashes[0],
  creationPaused: false,
  claimKeyIssued: true,
  cancelKeyIssued: true,
  claimKeyCollection: pin.claimKey,
  cancelKeyCollection: pin.cancelKey,
  fee: 0n,
  tokenFeeBps: 0,
  safePayableBySc: true,
  payableContracts: [],
  safeBalance: null,
  safeEgld: UNIT
};

// A running, cancelable vesting; `creator` is swapped per test.
const vestingBy = (creator: string): VestingState => ({
  id: 7,
  creator,
  beneficiary: ALICE,
  token: TOKEN,
  total: 100n * UNIT,
  // Linear from second 0 to second 5, so 40 of 100 at its timestamp 2, as
  // mvxvest would count it: a card now checks its count against mvxvest's
  // and says no figure of its own for a vesting counted otherwise (review of
  // PR #50).
  schedule: {
    start: 0,
    cliff: 0,
    cliffAmount: 0n,
    end: 5,
    curve: { kind: 'linear' }
  } as any,
  cancelable: true,
  createdAt: 1,
  claimNonce: 1,
  cancelNonce: 1,
  label: 'Team grant',
  claimed: 0n,
  cancelledAt: 0,
  vested: 40n * UNIT,
  claimable: 40n * UNIT,
  finalAmount: 100n * UNIT,
  refunded: 0n,
  timestamp: 2
});

const mockVesting: { current: VestingState } = { current: vestingBy(SAFE) };

// A cancel action: ESDTNFTTransfer of the cancel key, run on the safe itself,
// to the pinned mvxvest, calling cancel().
const u8 = (text: string) => Uint8Array.from(Buffer.from(text));
const pk = (bech32: string) => Address.newFromBech32(bech32).getPublicKey();
const cancelAction = () => ({
  name: 'SendTransferExecute',
  fields: [
    {
      to: SAFE,
      egld_amount: 0n,
      endpoint_name: u8('ESDTNFTTransfer'),
      arguments: [
        u8(pin.cancelKey), // the key's collection
        Uint8Array.of(1), // nonce 1
        Uint8Array.of(1), // one key
        pk(pin.address), // to mvxvest
        u8('cancel')
      ]
    }
  ]
});

const adverseCreator = (checks: { tone: string; text: string }[]) =>
  checks.some(
    (c) =>
      (c.tone === 'warn' || c.tone === 'bad') &&
      /creat|a stranger|placed (this|it)|did not|not .*own/i.test(c.text)
  );

describe('control: a cancel key for a vesting the safe really created', () => {
  beforeEach(() => {
    mockVesting.current = vestingBy(SAFE);
  });

  test('reads green and raises no "stranger created it" warning', async () => {
    const { checks } = await inspectAction(cancelAction(), SAFE);
    // The card otherwise works: the green cancel line is there.
    expect(
      checks.some((c) => c.tone === 'ok' && /cancels vesting #7/i.test(c.text))
    ).toBe(true);
    // Nothing adverse about the creator, because the safe is the creator.
    expect(adverseCreator(checks)).toBe(false);
  });
});

describe('a cancel key a stranger placed in the safe', () => {
  beforeEach(() => {
    mockVesting.current = vestingBy(CAROL); // created by someone else
  });

  test('the card must warn the safe did not create this vesting', async () => {
    const { checks } = await inspectAction(cancelAction(), SAFE);
    // Today: the card shows the same green "cancels vesting #7 of <ALICE>,
    // "Team grant"" line and says nothing about who created it.
    expect(adverseCreator(checks)).toBe(true);
  });
});
