// The vestings-from-a-safe rehearsal on devnet (brief of 6 Nov 2026), with
// throwaway keys and the SAME builders, checks and gas rules the app ships
// (src/multisig/vesting.js, gas.js, legacyCalls.js). Only the signer differs:
// in the app a wallet signs, here a devnet test key does.
//
//   node scripts/devnet/vest.mjs <step>
//
//   create     the rehearsal safe (2-of-3, shard 1) creates two cancelable
//              tranche vestings on the PINNED devnet mvxvest, paying its fees
//   claim      a beneficiary claims a vested tranche
//   cancel     the safe cancels one vesting with its cancel key
//   big        the largest batch the form allows, on a zero-fee copy of
//              mvxvest v4 in shard 0: read back from the safe, then carried out
//              with the gas the app gives it
//   feechange  a batch signed at one fee and carried out after the fee
//              changed: it must fail, and the tokens come back to the safe
//   status     what the safe and the beneficiaries hold
//
// Past tranche dates (brief of 8 Dec 2026), in this order, on the PINNED
// devnet mvxvest:
//   pastpropose  one batch with (a) a six-monthly vesting whose first tranche
//                has passed and (b) a monthly one whose first two have,
//                proposed with the tick and signed, left pending so its card
//                can be read in the app (vest-cards.mjs)
//   pastperform  carried out: the keys arrive, and what mvxvest says each
//                vesting can claim is exactly what the form and card said
//   pastclaim    each beneficiary claims at once and gets exactly that; a
//                second claim is refused and nothing more vests before the
//                next date
//   pastcancel   the safe cancels both with its cancel keys: the unvested
//                rest comes back to it
//
// mvxvest version 5 (23 Dec 2026), on the PINNED devnet mvxvest:
//   v5         one cancelable vesting, its first tranche a day old: created
//              with the gas the card gives, the first tranche claimed, the
//              rest cancelled back to the safe, every amount exact. Run again,
//              it skips the parts vest-state.json says are done. Stopped in the
//              middle of one, finish that part by hand first.
//
// State and every hash: scripts/devnet/vest-state.json. Results:
// docs/vestings-from-a-safe.md.
import { blake2b } from '@noble/hashes/blake2b';
import { Abi, Address, SmartContractTransactionsFactory, Token, TokenTransfer, TransactionsFactoryConfig } from '@multiversx/sdk-core';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { performPlan } from '../../src/multisig/gas.js';
import {
  batchBudget,
  buildProposeCancelVesting,
  buildProposeVestings,
  CANCEL_GAS_NEED,
  cancelGasNeed,
  mvxvestFor,
  pastKeyOf,
  trancheSchedule,
  vestedAtCreation,
  vestingGasNeed,
  vestingPayment,
  vestingProblem
} from '../../src/multisig/vesting.js';
import { big, CHAIN, getJson, load, perform, propose, query, send, sign, sleep, text } from './chain.mjs';

const STATE_FILE = 'scripts/devnet/vest-state.json';
const SAFE = 'erd1qqqqqqqqqqqqqpgqa36jq897x6drcq8arsumtw7tns8f98t3xezs2vdjvf';
const TOKEN = 'TSAFED-e52b18';
const UNIT = 10n ** 18n;
const DAY = 86400;
const V4 = '0e9ebff7c674c9fa4fb7c950a6edfb239a63ba688e88663b2f606ab45db04246';
const PINNED = mvxvestFor('devnet');
// The probe's zero-fee copy in shard 0 (carol owns it): a safe in another
// shard, the layout where the network cannot simulate the call as the safe.
const COPY = {
  address: 'erd1qqqqqqqqqqqqqpgq47urq5rmd2x54tp638hejcm5uyn9t6ymaujqqxf98a',
  codeHashes: [V4],
  claimKey: 'VESTKEY-2a3443',
  cancelKey: 'VESTCANCEL-2affd9'
};

const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : { hashes: [] };
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
const log = {
  push(entry) {
    state.hashes.push(entry);
    save();
  }
};
const vestAbi = Abi.create(JSON.parse(readFileSync('src/abi/mvxvest.abi.json', 'utf8')));
const vestFactory = new SmartContractTransactionsFactory({ config: new TransactionsFactoryConfig({ chainID: CHAIN }), abi: vestAbi });

/** What the app reads before proposing (vestingReads.ts), read the same way here. */
const readFacts = async (pin, token) => {
  const contract = await getJson(`/accounts/${pin.address}`);
  const code = typeof contract?.code === 'string' ? Buffer.from(contract.code, 'hex') : null;
  const [[paused], [claim], [cancel], [fee], [bps]] = await Promise.all(
    ['isCreationPaused', 'getClaimKeyCollection', 'getCancelKeyCollection', 'getFee', 'getTokenFee'].map((fn) => query(pin.address, fn))
  );
  const account = await getJson(`/accounts/${SAFE}`);
  const holding = token ? await getJson(`/accounts/${SAFE}/tokens/${token}`) : null;
  return {
    codeHash: code?.length ? Buffer.from(blake2b(code, { dkLen: 32 })).toString('hex') : null,
    creationPaused: paused === '01',
    claimKeyIssued: Boolean(claim),
    cancelKeyIssued: Boolean(cancel),
    claimKeyCollection: text(claim) || undefined,
    cancelKeyCollection: text(cancel) || undefined,
    fee: big(fee),
    tokenFeeBps: Number(big(bps)),
    safePayableBySc: Boolean(account.isPayableBySmartContract),
    safeBalance: holding ? BigInt(holding.balance) : 0n,
    safeEgld: BigInt(account.balance)
  };
};

const heldKeys = async (collection, address = SAFE) =>
  (await getJson(`/accounts/${address}/nfts?collections=${collection}&size=100`)) ?? [];
const tokenBalance = async (address) => BigInt((await getJson(`/accounts/${address}/tokens/${TOKEN}`))?.balance ?? '0');
const shown = (raw) => `${Number(raw) / 1e18}`;
/** A number as a view argument: hex of even length ("1bb" is read wrongly). */
const hexArg = (value) => {
  const hex = BigInt(value).toString(16);
  return hex.length % 2 ? `0${hex}` : hex;
};

/** Proposes the batch, signs it and carries it out with the gas the app would give it. */
const createOn = async (pin, label, entries, { cancelable = true, beforePerform, expectFailure = false } = {}) => {
  const [alice, bob] = ['alice', 'bob'].map(load);
  const facts = await readFacts(pin, TOKEN);
  const problem = vestingProblem({ pin, facts, safe: SAFE, token: TOKEN, cancelable, label, entries, decimals: 18 });
  if (problem) throw new Error(`refused before proposing: ${problem}`);
  const payment = vestingPayment(entries, facts);
  console.log(`       fees ${shown(facts.fee)} EGLD a vesting + ${facts.tokenFeeBps} bps: pays ${shown(payment.tokenAmount)} ${TOKEN} and ${shown(payment.egldFee)} EGLD`);
  const id = await propose(
    SAFE,
    (context) => buildProposeVestings(context, { pin, facts, token: TOKEN, cancelable, label, entries, decimals: 18 }),
    alice,
    label,
    log
  );
  await sign(SAFE, id, bob, label, log);
  if (beforePerform) await beforePerform(id);
  const need = vestingGasNeed({ entries, cancelable, feesPaid: payment.tokenFee > 0n || payment.egldFee > 0n });
  const plan = performPlan({ name: 'SendAsyncCall', callNeed: need });
  console.log(`       perform budget ${plan.gasLimit.toLocaleString('en-US')} (need ${need.toLocaleString('en-US')} plus a fifth, 7.5M safe, 7M callback)`);
  const result = await perform(SAFE, id, alice, label, plan.gasLimit, log, { expectFailure });
  return { id, result, payment, gasLimit: plan.gasLimit };
};

const steps = {
  async create() {
    if (state.created) return console.log(`already created: action #${state.created.action}`);
    const [erin, frank] = ['erin', 'frank'].map(load);
    const first = Math.floor(Date.now() / 1000) + 10 * 60;
    const entries = [
      { beneficiary: erin.address.toBech32(), schedule: trancheSchedule([{ time: first, amount: 4n * UNIT }, { time: first + 2 * DAY, amount: 6n * UNIT }]) },
      { beneficiary: frank.address.toBech32(), schedule: trancheSchedule([{ time: first, amount: 2n * UNIT }, { time: first + 3 * DAY, amount: 4n * UNIT }]) }
    ];
    const keysBefore = new Set((await heldKeys(PINNED.cancelKey)).map((nft) => nft.identifier));
    const egldBefore = BigInt((await getJson(`/accounts/${SAFE}`)).balance);
    const tokensBefore = await tokenBalance(SAFE);
    const { id, payment } = await createOn(PINNED, 'mvxsafe rehearsal', entries);
    await sleep(8000);
    const keys = (await heldKeys(PINNED.cancelKey)).filter((nft) => !keysBefore.has(nft.identifier));
    const egldAfter = BigInt((await getJson(`/accounts/${SAFE}`)).balance);
    const tokensAfter = await tokenBalance(SAFE);
    state.created = { action: id, first, keys: keys.map((nft) => ({ identifier: nft.identifier, nonce: nft.nonce })) };
    save();
    console.log(`       the safe paid ${shown(tokensBefore - tokensAfter)} ${TOKEN} (expected ${shown(payment.tokenAmount)}) and ${shown(egldBefore - egldAfter)} EGLD (expected ${shown(payment.egldFee)})`);
    console.log(`       cancel keys that arrived in the safe: ${keys.map((nft) => nft.identifier).join(', ') || 'NONE'}`);
    if (keys.length !== 2) throw new Error('expected two cancel keys in the safe');
  },

  async claim() {
    const erin = load('erin');
    const wait = state.created.first + 10 - Math.floor(Date.now() / 1000);
    if (wait > 0) {
      console.log(`       the first tranche vests in ${wait}s; waiting`);
      await sleep(wait * 1000);
    }
    const before = await tokenBalance(erin.address.toBech32());
    const mine = await heldKeys(PINNED.claimKey, erin.address.toBech32());
    // erin's key for this rehearsal's vesting: the newest.
    const key = mine.sort((a, b) => b.nonce - a.nonce)[0];
    const transaction = await vestFactory.createTransactionForExecute(erin.address, {
      contract: Address.newFromBech32(PINNED.address),
      function: 'claim',
      gasLimit: 0n,
      arguments: [],
      tokenTransfers: [new TokenTransfer({ token: new Token({ identifier: PINNED.claimKey, nonce: BigInt(key.nonce) }), amount: 1n })]
    });
    await send(transaction, erin, `erin claims with ${key.identifier}`, { log });
    await sleep(6000);
    console.log(`       erin received ${shown((await tokenBalance(erin.address.toBech32())) - before)} ${TOKEN}`);
  },

  async cancel() {
    const [alice, bob, erin] = ['alice', 'bob', 'erin'].map(load);
    const facts = await readFacts(PINNED);
    let chosen;
    for (const key of state.created.keys) {
      const [id] = await query(PINNED.address, 'getVestingByCancelNonce', [hexArg(key.nonce)]);
      const [view] = await query(PINNED.address, 'getVesting', [id]);
      if (view.includes(erin.address.toHex())) chosen = { ...key, vesting: Number(big(id)) };
    }
    console.log(`       cancelling vesting #${chosen.vesting} with ${chosen.identifier}`);
    const before = await tokenBalance(SAFE);
    const label = `cancel vesting ${chosen.vesting}`;
    const id = await propose(
      SAFE,
      (context) => buildProposeCancelVesting(context, { pin: PINNED, facts, collection: PINNED.cancelKey, nonce: chosen.nonce }),
      alice,
      label,
      log
    );
    await sign(SAFE, id, bob, label, log);
    const plan = performPlan({ name: 'SendAsyncCall', callNeed: CANCEL_GAS_NEED });
    await perform(SAFE, id, alice, label, plan.gasLimit, log);
    await sleep(8000);
    state.cancelled = { action: id, vesting: chosen.vesting, key: chosen.identifier };
    save();
    console.log(`       the safe got back ${shown((await tokenBalance(SAFE)) - before)} ${TOKEN}; it still holds ${chosen.identifier}: ${(await heldKeys(PINNED.cancelKey)).some((nft) => nft.identifier === chosen.identifier)}`);
  },

  async big() {
    const carol = load('carol');
    await zeroFees(carol);
    const people = ['erin', 'frank', 'dave', 'bob', 'carol', 'alice'].map((name) => load(name).address.toBech32());
    const first = Math.floor(Date.now() / 1000) + 30 * DAY;
    // Ten half-yearly tranches of an 8-byte amount, and as many vestings as
    // the form allows: the batch the size cap stops at.
    const entryAt = (at) => ({
      beneficiary: people[at % people.length],
      schedule: trancheSchedule(Array.from({ length: 10 }, (_, k) => ({ time: first + k * 182 * DAY, amount: 10n ** 17n + BigInt(at) })))
    });
    const facts = await readFacts(COPY, TOKEN);
    let count = 32;
    while (count > 0 && vestingProblem({ pin: COPY, facts, safe: SAFE, token: TOKEN, cancelable: true, label: 'mvxsafe largest batch', entries: Array.from({ length: count }, (_, at) => entryAt(at)) })) count--;
    const entries = Array.from({ length: count }, (_, at) => entryAt(at));
    console.log(`       the form allows ${count} cancelable vestings of 10 tranches here`);
    const keysBefore = (await heldKeys(COPY.cancelKey)).length;
    const { id } = await createOn(COPY, 'mvxsafe largest batch', entries, {
      beforePerform: async (action) => {
        // The safe can still return it, alone and in the full pending list (SC-01).
        const data = await query(SAFE, 'getActionData', [hexArg(action)]);
        const pending = await query(SAFE, 'getPendingActionFullInfo');
        console.log(`       read back: getActionData ${data[0].length / 2} bytes; getPendingActionFullInfo answered ${pending.length} item(s)`);
      }
    });
    await sleep(10000);
    const keysAfter = (await heldKeys(COPY.cancelKey)).length;
    state.big = { action: id, count, keysArrived: keysAfter - keysBefore };
    save();
    console.log(`       cancel keys that arrived: ${keysAfter - keysBefore} of ${count}`);
  },

  async feechange() {
    const carol = load('carol');
    await zeroFees(carol);
    const erin = load('erin');
    const first = Math.floor(Date.now() / 1000) + 30 * DAY;
    const entries = [{ beneficiary: erin.address.toBech32(), schedule: trancheSchedule([{ time: first, amount: UNIT }]) }];
    const before = await tokenBalance(SAFE);
    const { id } = await createOn(COPY, 'mvxsafe fee change', entries, {
      expectFailure: true,
      beforePerform: async () => {
        // The owner changes the fee after the board signed.
        await setFees(carol, 10n ** 15n, 0);
      }
    });
    await sleep(10000);
    const after = await tokenBalance(SAFE);
    const left = await query(SAFE, 'getActionData', [hexArg(id)]).catch((error) => [String(error.message)]);
    state.feechange = { action: id, safeBefore: before, safeAfter: after };
    save();
    console.log(`       the safe holds ${shown(after)} ${TOKEN}, ${shown(before)} before: ${after === before ? 'everything came back' : 'NOT the same'}`);
    console.log(`       the action now reads: ${left[0] === '' || left[0] === '00' ? 'Nothing (used up)' : left[0].slice(0, 40)}`);
    await zeroFees(carol);
  },

  /** Two actions left pending for the cards to be read in the app: a batch and a cancel. */
  async pending() {
    const [alice, erin, frank] = ['alice', 'erin', 'frank'].map(load);
    const first = Math.floor(Date.now() / 1000) + 60 * DAY;
    const entries = [
      { beneficiary: erin.address.toBech32(), schedule: trancheSchedule([{ time: first, amount: 5n * UNIT }, { time: first + 182 * DAY, amount: 5n * UNIT }]) },
      { beneficiary: frank.address.toBech32(), schedule: trancheSchedule([{ time: first, amount: 3n * UNIT }]) }
    ];
    const facts = await readFacts(PINNED, TOKEN);
    const batch = await propose(
      SAFE,
      (context) => buildProposeVestings(context, { pin: PINNED, facts, token: TOKEN, cancelable: true, label: 'card check', entries, decimals: 18 }),
      alice,
      'a batch left pending',
      log
    );
    const key = state.created.keys.find((held) => held.identifier !== state.cancelled.key);
    const cancel = await propose(
      SAFE,
      (context) => buildProposeCancelVesting(context, { pin: PINNED, facts, collection: PINNED.cancelKey, nonce: key.nonce }),
      alice,
      `a cancel of ${key.identifier} left pending`,
      log
    );
    state.pending = { batch, cancel, key: key.identifier };
    save();
    console.log(`       pending: #${batch} (batch), #${cancel} (cancel ${key.identifier})`);
  },

  async pastpropose() {
    if (state.past) return console.log(`already proposed: action #${state.past.action}`);
    const [alice, bob, erin, frank] = ['alice', 'bob', 'erin', 'frank'].map(load);
    const at = (y, m, d) => Date.UTC(y, m - 1, d) / 1000;
    // (a) six-monthly: the first tranche passed.
    const sixMonthly = [at(2026, 11, 9), at(2027, 5, 9), at(2027, 11, 9), at(2028, 5, 9), at(2028, 11, 9), at(2029, 5, 9)].map((time) => ({
      time,
      amount: 2n * UNIT
    }));
    // (b) monthly, 36 tranches: the first two passed, the next on 20 Dec.
    const monthly = Array.from({ length: 36 }, (_, k) => ({ time: at(2026, 10 + k, 20), amount: UNIT / 2n }));
    const entries = [
      { beneficiary: erin.address.toBech32(), schedule: trancheSchedule(sixMonthly) },
      { beneficiary: frank.address.toBech32(), schedule: trancheSchedule(monthly) }
    ];
    const label = 'mvxsafe past tranches';
    const facts = await readFacts(PINNED, TOKEN);
    const input = { pin: PINNED, facts, safe: SAFE, token: TOKEN, cancelable: true, label, entries, decimals: 18 };
    // Without the tick it is refused, as in the form; with it, taken.
    const unticked = vestingProblem(input);
    console.log(`       without the tick: ${unticked}`);
    if (!/Tick the box/.test(unticked)) throw new Error('expected the batch to wait for the tick');
    // The tick is what was ticked, as the form keeps it (since the review of
    // PR #47; the rehearsal of 8 Dec ran with the yes it replaced).
    const ticked = () => pastKeyOf(entries, Math.floor(Date.now() / 1000), TOKEN);
    const problem = vestingProblem({ ...input, pastTicked: ticked() });
    if (problem) throw new Error(`refused before proposing: ${problem}`);
    const now = Math.floor(Date.now() / 1000);
    for (const [k, entry] of entries.entries()) {
      const share = vestedAtCreation(entry, now);
      console.log(`       vesting ${k + 1}: claimable as soon as it is created ${shown(share.amount)} ${TOKEN} (${share.tranches} tranches)`);
    }
    const payment = vestingPayment(entries, facts);
    console.log(`       fees ${shown(facts.fee)} EGLD a vesting + ${facts.tokenFeeBps} bps: pays ${shown(payment.tokenAmount)} ${TOKEN} and ${shown(payment.egldFee)} EGLD`);
    const id = await propose(
      SAFE,
      (context) => buildProposeVestings(context, { pin: PINNED, facts, token: TOKEN, cancelable: true, label, entries, decimals: 18, pastTicked: ticked() }),
      alice,
      label,
      log
    );
    await sign(SAFE, id, bob, label, log);
    state.past = { action: id, label, entries };
    save();
    console.log(`       #${id} proposed and signed; read its card, then run pastperform`);
  },

  async pastperform() {
    const past = state.past;
    if (past.performed) return console.log(`already carried out: #${past.action}`);
    const alice = load('alice');
    const entries = past.entries.map((entry) => ({ beneficiary: entry.beneficiary, schedule: trancheSchedule(entry.schedule.curve.tranches) }));
    const facts = await readFacts(PINNED, TOKEN);
    const payment = vestingPayment(entries, facts);
    const beneficiaries = ['erin', 'frank'].map((name) => load(name).address.toBech32());
    const claimBefore = await Promise.all(beneficiaries.map(async (address) => new Set((await heldKeys(PINNED.claimKey, address)).map((nft) => nft.identifier))));
    const keysBefore = new Set((await heldKeys(PINNED.cancelKey)).map((nft) => nft.identifier));
    const tokensBefore = await tokenBalance(SAFE);
    const need = vestingGasNeed({ entries, cancelable: true, feesPaid: payment.tokenFee > 0n || payment.egldFee > 0n });
    const plan = performPlan({ name: 'SendAsyncCall', callNeed: need });
    console.log(`       perform budget ${plan.gasLimit.toLocaleString('en-US')} (need ${need.toLocaleString('en-US')} plus a fifth)`);
    const { onNetwork } = await perform(SAFE, past.action, alice, past.label, plan.gasLimit, log);
    await sleep(10000);
    const cancelKeys = (await heldKeys(PINNED.cancelKey)).filter((nft) => !keysBefore.has(nft.identifier));
    if (cancelKeys.length !== 2) throw new Error(`expected two cancel keys in the safe, found ${cancelKeys.length}`);
    const vestings = [];
    for (const [k, address] of beneficiaries.entries()) {
      const key = (await heldKeys(PINNED.claimKey, address)).find((nft) => !claimBefore[k].has(nft.identifier));
      const [id] = await query(PINNED.address, 'getVestingByClaimNonce', [hexArg(key.nonce)]);
      const vesting = Number(big(id));
      const cancel = [];
      for (const held of cancelKeys) {
        const [of] = await query(PINNED.address, 'getVestingByCancelNonce', [hexArg(held.nonce)]);
        if (Number(big(of)) === vesting) cancel.push(held);
      }
      const [claimable] = await query(PINNED.address, 'getClaimable', [hexArg(vesting)]);
      const expected = vestedAtCreation(entries[k], Math.floor(Date.now() / 1000)).amount;
      const total = entries[k].schedule.curve.tranches.reduce((sum, tranche) => sum + tranche.amount, 0n);
      console.log(
        `       vesting #${vesting} to ${address.slice(0, 12)}…: claim key ${key.identifier}, cancel key ${cancel[0]?.identifier}; mvxvest says claimable ${shown(big(claimable))}, the form said ${shown(expected)}: ${big(claimable) === expected ? 'SAME' : 'DIFFERENT'}`
      );
      if (big(claimable) !== expected || cancel.length !== 1) throw new Error('claimable at creation differs from what was shown');
      vestings.push({ vesting, beneficiary: address, claimKey: key.identifier, claimNonce: key.nonce, cancelKey: cancel[0].identifier, cancelNonce: cancel[0].nonce, atCreation: expected, total });
    }
    past.performed = { hash: onNetwork.txHash, paid: tokensBefore - (await tokenBalance(SAFE)), expectedPaid: payment.tokenAmount };
    past.vestings = vestings;
    save();
    console.log(`       the safe paid ${shown(past.performed.paid)} ${TOKEN} (expected ${shown(payment.tokenAmount)})`);
  },

  async pastclaim() {
    const past = state.past;
    for (const [k, name] of ['erin', 'frank'].entries()) {
      const account = load(name);
      const v = past.vestings[k];
      const claim = (gasLimit = 0n) =>
        vestFactory.createTransactionForExecute(account.address, {
          contract: Address.newFromBech32(PINNED.address),
          function: 'claim',
          gasLimit,
          arguments: [],
          tokenTransfers: [new TokenTransfer({ token: new Token({ identifier: PINNED.claimKey, nonce: BigInt(v.claimNonce) }), amount: 1n })]
        });
      if (!v.claimed) {
        const before = await tokenBalance(account.address.toBech32());
        await send(await claim(), account, `${name} claims with ${v.claimKey}`, { log });
        let received = 0n;
        for (let at = 0; at < 12 && received === 0n; at++) {
          await sleep(3000);
          received = (await tokenBalance(account.address.toBech32())) - before;
        }
        console.log(`       ${name} received ${shown(received)} ${TOKEN}; claimable at creation was ${shown(BigInt(v.atCreation))}: ${received === BigInt(v.atCreation) ? 'EXACT' : 'DIFFERENT'}`);
        if (received !== BigInt(v.atCreation)) throw new Error('the claim paid something else');
        v.claimed = received.toString();
        save();
      }
      if (v.nothingMore) continue;
      const [left] = await query(PINNED.address, 'getClaimable', [hexArg(v.vesting)]);
      const tranches = past.entries[k].schedule.curve.tranches.map((tranche) => ({ time: Number(tranche.time), amount: BigInt(tranche.amount) }));
      const next = tranches.find((tranche) => tranche.time > Math.floor(Date.now() / 1000));
      const [justBefore] = await query(PINNED.address, 'getVestedAt', [hexArg(v.vesting), hexArg(next.time - 1)]);
      const [atNext] = await query(PINNED.address, 'getVestedAt', [hexArg(v.vesting), hexArg(next.time)]);
      console.log(
        `       ${name}: now claimable ${shown(big(left))}; vested one second before the next date (${new Date(next.time * 1000).toISOString().slice(0, 10)}) ${shown(big(justBefore))}, at it ${shown(big(atNext))}`
      );
      if (big(left) !== 0n || big(justBefore) !== BigInt(v.atCreation) || big(atNext) !== BigInt(v.atCreation) + next.amount)
        throw new Error('more than the past tranches is claimable before the next date');
      // The key came back with the claim. A second claim now fails on chain
      // (a fixed gas limit, so it is sent rather than refused in advance).
      const again = await send(await claim(15_000_000n), account, `${name} claims again at once (nothing to claim)`, { log, expectFailure: true });
      const said = again.events
        .filter((event) => event.identifier === 'signalError')
        .map((event) => Buffer.from(event.topics?.[1] ?? '', 'base64').toString())
        .join('; ');
      console.log(`       the second claim failed: ${said || 'failed'}`);
      v.nothingMore = { hash: again.onNetwork?.txHash, said };
      save();
    }
  },

  async pastcancel() {
    const past = state.past;
    const [alice, bob] = ['alice', 'bob'].map(load);
    for (const [k, v] of past.vestings.entries()) {
      if (v.cancelled) {
        console.log(`       vesting #${v.vesting} already cancelled`);
        continue;
      }
      const label = `cancel vesting ${v.vesting} (past tranches)`;
      if (!v.cancelPending) {
        const facts = await readFacts(PINNED);
        const id = await propose(
          SAFE,
          (context) => buildProposeCancelVesting(context, { pin: PINNED, facts, collection: PINNED.cancelKey, nonce: v.cancelNonce }),
          alice,
          label,
          log
        );
        await sign(SAFE, id, bob, label, log);
        v.cancelPending = id;
        save();
        if (process.env.CARD_FIRST) {
          console.log(`       #${id} proposed and signed; read its card, then run pastcancel again`);
          return;
        }
      }
      // The gas the card gives: mvxvest loads the whole vesting to cancel it,
      // so it grows with the tranches (cancelGasNeed, audit VBD-04).
      const tranches = past.entries[k].schedule.curve.tranches.length;
      const plan = performPlan({ name: 'SendAsyncCall', callNeed: cancelGasNeed(tranches) });
      console.log(`       ${tranches} tranches: perform budget ${plan.gasLimit.toLocaleString('en-US')}`);
      const before = await tokenBalance(SAFE);
      await perform(SAFE, v.cancelPending, alice, label, plan.gasLimit, log);
      let back = 0n;
      for (let at = 0; at < 12 && back === 0n; at++) {
        await sleep(3000);
        back = (await tokenBalance(SAFE)) - before;
      }
      const rest = BigInt(v.total) - BigInt(v.atCreation);
      console.log(`       the safe got back ${shown(back)} ${TOKEN}; the unvested rest was ${shown(rest)}: ${back === rest ? 'EXACT' : 'DIFFERENT'}`);
      if (back !== rest) throw new Error('the cancel returned something else');
      const stillHeld = (await heldKeys(PINNED.cancelKey)).some((nft) => nft.identifier === v.cancelKey);
      v.cancelled = { action: v.cancelPending, back: back.toString(), keyBurned: !stillHeld };
      delete v.cancelPending;
      save();
    }
  },

  async v5() {
    const [alice, bob, erin] = ['alice', 'bob', 'erin'].map(load);
    const beneficiary = erin.address.toBech32();
    const label = 'mvxsafe on version 5';
    const run = (state.v5 ??= { first: Math.floor(Date.now() / 1000) - DAY });
    const tranches = [
      { time: run.first, amount: 2n * UNIT },
      { time: run.first + 180 * DAY, amount: 3n * UNIT }
    ];
    const entries = [{ beneficiary, schedule: trancheSchedule(tranches) }];
    const facts = await readFacts(PINNED, TOKEN);
    console.log(`       mvxvest runs ${facts.codeHash}`);
    /** What a balance moved by, once it has moved. */
    const moved = async (address, before) => {
      for (let at = 0; at < 12; at++) {
        await sleep(3000);
        const change = (await tokenBalance(address)) - before;
        if (change !== 0n) return change;
      }
      return 0n;
    };
    const exact = (what, got, wanted) => {
      console.log(`       ${what}: ${shown(got)} ${TOKEN}, expected ${shown(wanted)}: ${got === wanted ? 'EXACT' : 'DIFFERENT'}`);
      if (got !== wanted) throw new Error(`${what}: not what was expected`);
    };

    if (!run.created) {
      const payment = vestingPayment(entries, facts);
      const input = { pin: PINNED, facts, safe: SAFE, token: TOKEN, cancelable: true, label, entries, decimals: 18 };
      const ticked = pastKeyOf(entries, Math.floor(Date.now() / 1000), TOKEN);
      const problem = vestingProblem({ ...input, pastTicked: ticked });
      if (problem) throw new Error(`refused before proposing: ${problem}`);
      if (run.action === undefined) {
        run.action = await propose(SAFE, (context) => buildProposeVestings(context, { ...input, pastTicked: ticked }), alice, label, log);
        save();
        await sign(SAFE, run.action, bob, label, log);
      }
      const keysOf = async (collection, address) => new Set((await heldKeys(collection, address)).map((nft) => nft.nonce));
      const [cancelBefore, claimBefore] = await Promise.all([keysOf(PINNED.cancelKey, SAFE), keysOf(PINNED.claimKey, beneficiary)]);
      const before = await tokenBalance(SAFE);
      await perform(SAFE, run.action, alice, label, batchBudget(input), log);
      exact('the safe paid', -(await moved(SAFE, before)), payment.tokenAmount);
      await sleep(6000);
      const cancelKey = (await heldKeys(PINNED.cancelKey)).find((nft) => !cancelBefore.has(nft.nonce));
      const claimKey = (await heldKeys(PINNED.claimKey, beneficiary)).find((nft) => !claimBefore.has(nft.nonce));
      if (!cancelKey || !claimKey) throw new Error('a key did not arrive');
      run.created = { cancelKey: cancelKey.identifier, cancelNonce: cancelKey.nonce, claimKey: claimKey.identifier, claimNonce: claimKey.nonce };
      save();
      console.log(`       keys: ${cancelKey.identifier} in the safe, ${claimKey.identifier} with erin`);
    }

    if (!run.claimed) {
      const before = await tokenBalance(beneficiary);
      const claim = await vestFactory.createTransactionForExecute(erin.address, {
        contract: Address.newFromBech32(PINNED.address),
        function: 'claim',
        gasLimit: 0n,
        arguments: [],
        tokenTransfers: [new TokenTransfer({ token: new Token({ identifier: PINNED.claimKey, nonce: BigInt(run.created.claimNonce) }), amount: 1n })]
      });
      await send(claim, erin, `erin claims with ${run.created.claimKey}`, { log });
      exact('erin received', await moved(beneficiary, before), tranches[0].amount);
      run.claimed = true;
      save();
    }

    if (!run.cancelled) {
      const cancelLabel = `cancel ${run.created.cancelKey}`;
      if (run.cancelAction === undefined) {
        run.cancelAction = await propose(
          SAFE,
          (context) => buildProposeCancelVesting(context, { pin: PINNED, facts, collection: PINNED.cancelKey, nonce: run.created.cancelNonce }),
          alice,
          cancelLabel,
          log
        );
        save();
        await sign(SAFE, run.cancelAction, bob, cancelLabel, log);
      }
      const before = await tokenBalance(SAFE);
      const plan = performPlan({ name: 'SendAsyncCall', callNeed: cancelGasNeed(tranches.length) });
      await perform(SAFE, run.cancelAction, alice, cancelLabel, plan.gasLimit, log);
      exact('the safe got back', await moved(SAFE, before), tranches[1].amount);
      run.cancelled = true;
      save();
    }
  },

  async status() {
    for (const [name, address] of [['safe', SAFE], ['erin', load('erin').address.toBech32()], ['frank', load('frank').address.toBech32()]]) {
      const keys = [...(await heldKeys(PINNED.cancelKey, address)), ...(await heldKeys(PINNED.claimKey, address))];
      console.log(`${name.padEnd(6)} ${shown(await tokenBalance(address))} ${TOKEN}; keys ${keys.map((nft) => nft.identifier).join(', ') || 'none'}`);
    }
  }
};

const setFees = async (owner, egld, bps) => {
  for (const [fn, value] of [['setFee', egld], ['setTokenFee', bps]]) {
    const transaction = await vestFactory.createTransactionForExecute(owner.address, {
      contract: Address.newFromBech32(COPY.address),
      function: fn,
      gasLimit: 0n,
      arguments: [value]
    });
    await send(transaction, owner, `${fn} ${value} on the copy`, { log });
  }
};
const zeroFees = async (owner) => {
  const [[fee], [bps]] = await Promise.all([query(COPY.address, 'getFee'), query(COPY.address, 'getTokenFee')]);
  if (big(fee) !== 0n || big(bps) !== 0n) await setFees(owner, 0n, 0);
};

const step = process.argv[2];
if (!steps[step]) {
  console.error(`Steps: ${Object.keys(steps).join(', ')}`);
  process.exit(1);
}
await steps[step]();
