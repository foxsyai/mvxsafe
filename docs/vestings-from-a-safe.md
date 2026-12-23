# Creating and cancelling mvxvest vestings from a safe

What mvxsafe does when a safe creates vestings on mvxvest itself, the rules it enforces, the gas it
gives every carry-out and the devnet runs that prove it. Written 6 November 2026.

In mvxvest the cancel key (VESTCANCEL) goes to whoever calls `createBatch` or `create`. A cancel pays
what has not vested back to whoever sends that key. So when the safe is the caller, the keys stay
with the safe. So does every refund. No token passes through a signer's own wallet.

## What a board member can do

Two new tabs under **Propose an action**, shown only where the network pins an mvxvest (mainnet
and devnet):

- **Create vestings.**
  - **What is typed:** the token, cancelable or not, a label (64 bytes at most) and one line per
    tranche: `beneficiary, date (UTC), amount`. Each beneficiary gets one vesting, with all of
    their lines as its tranches.
  - **Pasting:** lines paste straight from a spreadsheet, with commas, semicolons or tabs between
    the values.
  - **A schedule for one person** can write their lines: equal tranches every N months, with the
    rounding remainder in the last one.
  - **What the signers will see** is shown before anything is proposed: every vesting with its
    dates and amounts, what the safe pays, mvxvest's fees and the gas the carry-out will be given.
  - **The fees are read again at Propose.** If they changed since the form showed them, nothing
    reaches the wallet.
- **Cancel a vesting.** The form lists the cancel keys the safe holds. Next to each key it shows the
  vesting it stops and what stopping it now would do: what has vested stays the beneficiary's
  and the rest comes back to the safe.

The safe's **holdings** list its mvxvest cancel keys, each with its vesting.

## The rules

What the form refuses, the builder (`src/multisig/vesting.js`) refuses too. They check against
what was read on chain at that moment:

- **The contract:**
  - only the network's pinned mvxvest, which must run a release mvxsafe accepts (version 5, code
    hash `4271ff128e5657a4d4065d3add7aebe9386b5cfd95aa44248bca85bcc4bc6a70`, hashed from the code
    itself). An upgrade of mvxvest therefore needs a release of mvxsafe first: until it is live,
    every create and cancel is refused;
  - its key collections must be the pinned ones;
  - creation must not be paused;
  - the safe must be payable by smart contracts. Otherwise the keys and refunds could not reach it.
    Every safe made with mvxsafe is.
- **The vestings:**
  - one fungible token, never EGLD;
  - at most 32 vestings when cancelable, 48 when not. mvxvest takes 49, but each vesting mints and
    sends a key, a built-in call each. The network allows 100 in a transaction. From a safe in
    mvxvest's shard the safe's own transfer counts too, so 49 with a token fee would be exactly 100;
  - at most 120 tranches each, every one more than zero;
  - a total of at most 100 bytes each, which is less than 2^800 units. No real token comes near it.
    mvxvest refuses a longer one since version 5, because one transfer could not carry it;
  - dates in whole seconds, strictly increasing, the last within 30 years;
  - a tranche dated at or before now only as a choice. Since 8 December 2026 mvxsafe takes one,
    because an agreement can date a tranche before the vesting is created. mvxvest takes it too:
    it vests at creation, claimable at once. The form then says what each vesting and the batch
    can claim as soon as it is created. It proposes only once the proposer ticks "Some tranches are
    in the past. They can be claimed as soon as the vesting is created." The box is there only
    beside those amounts, once mvxvest has been read. The tick stands for exactly what vests at
    creation in that token: a change to the rows or the token that alters it unticks it. So does a
    date that passes before the proposal is built, which the builder checks again;
  - no tranche more than 400 days in the past, ticked or not: a date that far back is taken for a
    typing mistake, such as a wrong year;
  - each schedule starts at its first tranche and ends at its last, with nothing released at a
    cliff on top of the tranches;
  - no beneficiary that is the safe itself, mvxvest or the zero address;
  - a beneficiary that is a contract only when the network says it accepts tokens from contracts.
    Otherwise mvxvest's claim key fails or is stranded where only mvxvest's owner can move it. Even
    then the form warns that a contract can claim only if its own code can send the key back to
    mvxvest: a safe made with mvxsafe cannot.
- **The payment:**
  - mvxvest wants it exactly: the sum of the vestings, plus each vesting's token fee in the token,
    plus each vesting's EGLD fee in EGLD;
  - the safe must hold both.
- **The size:** at most 8,000 bytes stored in the safe, counting each argument's length prefix. A
  larger action could not be read back. It would hide every other pending action (audit SC-01).
  With eight half-yearly tranches of a real amount, that is about 30 vestings a proposal.
- **The gas:** the carry-out's gas must fit in one transaction.

**Fees.** mvxvest's owner can charge a share of each vesting in its own token (`setTokenFee`, at most
2%) and an EGLD fee per vesting (`setFee`, at most 1 EGLD). Both go to mvxvest's owner. The safe pays
whatever they read:

- **Both read zero:** the action is the safe's own token transfer, `ESDTTransfer`, with
  `createBatch` after it, sent to mvxvest.
- **The EGLD fee is above zero:** the safe pays the token and EGLD together. A contract sends two
  payments by running `MultiESDTNFTTransfer` on its own account, so this action is a call to the
  safe itself.

To create without fees, mvxvest's owner sets both to zero first, with **Call a contract**
(`setFee 0`, `setTokenFee 0`). Then propose. While they read zero, nobody pays them.

**A cancel** is a call to the safe itself: `ESDTNFTTransfer` of the key, with `cancel` after it on
the pinned mvxvest. That is how a contract sends an NFT.

**The call form** keeps refusing every token transfer and every other built-in function (audits
UPG-01, SEE-01 and TXN-04). Only these two narrow actions build them. They build them only for
the pinned contract.

## On the card

A vesting action is **green only when** it goes to the pinned mvxvest running an accepted release
**and** pays exactly what mvxvest wants **now**. The card shows:

- one sentence: how many vestings of what in all, the label, the fees on top and whether the
  cancel keys come to the safe;
- every vesting with each date and amount;
- what the action pays;
- the checks:
  - the code hash;
  - the payment against mvxvest's fees now. A fee changed since the proposal is **red**: carried
    out, mvxvest refuses it, the tokens come back and the action is used up (#35 below). Not every
    failed carry-out is a refusal: when the safe's call goes through and a later step fails, what
    it sent is gone. The notice and the history say which it was;
  - the safe's balances and whether it can receive the keys;
  - tranches dated in the past, in **amber**, as information: they vest at creation. The list
    marks each one "vests at creation" and says what each vesting can claim as soon as it is
    created. One line says it for the whole batch. Every batch says the minute it was worked out
    as of. A tranche whose date passes before the action is carried out vests at creation too.
    When a date on the card passes while it is open, the card is worked out again from the batch
    it already holds, with no new read, by itself at most every ten seconds. A press on Sign or
    Carry it out on a card that no longer says what would vest sends nothing and works it out
    again too, whatever the curve. On a batch built by hand, what a cliff release or a linear or
    stepped schedule releases at once counts as well: a stepped share at each step, a linear share
    as of the second the card was worked out, taken as it stands for a minute. A cliff after the
    first tranche is named with its date and what it holds back. A tranche more than 400 days back
    is **red**: mvxsafe never proposes it;
  - the clock: mvxvest goes by the time of the block that creates the vesting. The form and the
    card judge the dates on the later of this computer's clock and the network's, read from its
    latest block (believed up to a day ahead). A computer more than a minute behind is told so on
    the card, in **amber**. So is a network clock that could not be read, on the card and in the
    form. Clocks more than a day apart are **red**: Sign, Carry it out and Propose are held, also
    when the read at Propose is the first to find them apart. Either clock can be the wrong one:
    the line asks to check this computer's clock and says that when it is right, the time the
    MultiversX API gives is off. A computer that slept or had its clock set while the page was
    open reads the network's clock again before a press goes through and when the page is shown
    again;
  - a batch that cannot be cancelled, in **amber**;
  - in **red**, every rule of the form a batch built by hand breaks: a release at a cliff on top of
    the tranches (also listed as a line of its own), another curve, a label, limit, date or total
    mvxvest refuses, a beneficiary that is a contract not known to accept the key;
  - in **red**, EGLD stored next to the call: the network refuses a token transfer that carries
    EGLD, so it fails and the action is used up;
  - in **red**, a payment in any other shape than one transfer of one token plus one of EGLD for
    the fee. The payments are added up per token, as mvxvest adds them;
  - in **amber**, a beneficiary that is a contract: it can claim only if its own code can send the
    key back (in **red** when the batch cannot be cancelled);
- for a cancel: the key, the vesting it stops, what has vested and stays the beneficiary's and what
  comes back to the safe, as of the minute the card was worked out. mvxsafe works them out from the
  vesting's schedule as mvxvest does; a count that is not mvxvest's is **red**, shows mvxvest's own
  figure and holds Sign and Carry it out. A cancel has no cautious side, so it is judged on the
  network's clock, not the later of the two: a computer ahead of the network is told so in
  **amber**, as one behind it is. The block time mvxvest gives with the vesting moves the network's
  clock forward when it is later and stands for it when it cannot be read. A later read of the API's
  latest block does not take the clock below it. A card worked out before the second of mvxvest's
  own figures is **red** and held. A clock lost later (a computer that slept, then a read that
  failed) leaves the card with no figure of mvxsafe's: it is **red** and held until the page is
  loaded again. When a date of the vesting passes, the card is worked out again with no new read. A
  press on a card that no longer says what the cancel pays back sends nothing and works it out
  again, as on a batch's card; so does a press on a card that, worked out at that moment, would be
  held. A stepped share with steps of a minute or less stands a minute, as a linear one does;
- **red** for the same call to any other contract;
- **red** for one of mvxvest's keys leaving the safe any other way than its own cancel on mvxvest:
  whoever holds a cancel key can cancel that vesting and take what has not vested. The card says
  how much that is now. A claim key the safe holds is red too;
- **red** for the same cancel key twice in one action.

The sentence is used only for the shapes mvxsafe proposes. With EGLD next to it, a payment in other
transfers or a key of another collection, the card keeps the plain sentence, which names everything
the call sends.

![A batch and a cancel pending on the devnet rehearsal safe](vestings-devnet.png)

## Gas

The network cannot simulate the call as a safe in another shard. So the carry-out gets what devnet
measured, plus a fifth, plus the safe's 7.5M and the callback's 7M. The card takes the larger of that
and a trial as the safe, when the network gives one.

Measured by simulation on 6 November (`scripts/devnet/vest-gas.mjs`) and by the audit:

- **A vesting's tranches cost more the more there are.** mvxvest decodes, checks, stores and logs the
  list as one value. On the pinned devnet mvxvest, with fees on, one cancelable vesting cost about
  16.8M + 0.34M × t + 0.0054M × t² for t tranches: 28.1M for 24, 69.3M for 72, 135.3M for 120.
  Measured again on version 5 on 23 December: 17.1M for one, 28.5M for 24, 70.6M for 72, within 2%
  of that. 120 was not measured again.
- **Each vesting:** 9.9M when cancelable, 6.8M when not. A fresh copy of the same code costs less.
- **The safe itself** reads the whole action back from its storage before the call leaves: about
  6,300 gas a byte (54.7M for a 7,827-byte batch).
- **A cancel** loads the whole vesting, schedule included: 6.2M for one tranche, 57.3M for 120.
- **Real carry-outs:**

| Carry-out | What it used | The formula's need |
| --- | --- | --- |
| #33, 2 vestings of 2 tranches, fees paid (pinned contract) | 25,076,346 in mvxvest | 38,821,600 |
| #34, 27 vestings of 10 tranches, no fees (copy) | 279,123,102 in mvxvest, 54.7M in the safe | more than one transaction may use: refused today |
| A batch of a 120-tranche and a 1-tranche vesting (copy, audit) | 130,308,151 | 206,778,200 |

**The formula** for a batch:

| Part | Gas |
| --- | --- |
| Base | 7M |
| Fees paid | +3M |
| Each vesting | 12M if cancelable, 8.5M if not |
| Each vesting's t tranches | +0.45M × t + 0.0072M × t² |
| Each byte of the stored action | +6,500 |

**A cancel** of a vesting of t tranches: 8M + 0.15M × t + 0.0045M × t².

Every part is rounded up by about a third. Too much costs about a thousandth of an EGLD. Too little
uses the action up. Since the batch must also fit in one transaction (600M), a proposal with eight
half-yearly tranches holds about 26 vestings.

## The devnet runs

**Keys.** All are throwaway devnet keys in `~/.mvxsafe-devnet`, never in git.

**The safe.** `erd1qqqqqqqqqqqqqpgqa36jq897x6drcq8arsumtw7tns8f98t3xezs2vdjvf`: 2-of-3 (alice, bob,
dave), shard 1. alice proposes and carries out, bob signs.

**The contracts:**

| Contract | Address | Shard | Notes |
| --- | --- | --- | --- |
| The pinned devnet mvxvest | `erd1qqqqqqqqqqqqqpgqak3uxq7z93x0rgjq5e47xvcmeuauukytf6cq26xfrp` | 0 | fees 0.1 EGLD + 10 bps |
| Copy 1 | `erd1qqqqqqqqqqqqqpgq47urq5rmd2x54tp638hejcm5uyn9t6ymaujqqxf98a` | 0 | carol's |
| Copy 2 | `erd1qqqqqqqqqqqqqpgqunhaauldrd4sr73ks7a93tmmkyuxaj0mmg8sshugvn` | 1 | frank's: the safe's own shard |

Both copies run version 4. Their fees are set as each test needs.

### The first question: can a safe hold the keys? (`scripts/devnet/vest-probe.mjs`)

**Yes**, with mvxvest in another shard and in the safe's own shard alike.

| Step | Action | Hash |
| --- | --- | --- |
| Copy 1: createBatch, 2 cancelable vestings (16 TSAFED); both cancel keys arrive in the safe | #28 | `f810104c570118f55368bab9d07e1491174b64e014654a9e9472c2a8e3e9d296` |
| erin claims her first tranche (4) | | `63e4f55e7ecb6c0ecb482ddf9ee85856f70048a488d69ec163a192c17c242b96` |
| The safe cancels erin's vesting; its 6 unvested come back | #29 | `6d4dee2e0c529cf7731a72f86be667cb8d80ce88fdebe6238ca12242ef5722a2` |
| createBatch paying both fees (2.002 TSAFED and 0.001 EGLD in one transfer); the key arrives | #30 | `26a7a8d9b9cb1fd0fa932a679ef9790ce28202bd962673fb15b8e61df6243ea6` |
| Copy 2, same shard: createBatch; both keys arrive | #31 | `56d485a3c51a7bc77342ad898cfc91576833f14ad93ae863e4234115a53422d7` |
| erin claims | | `155cfb07e65b9092605cbfe9d7f2616ecf5e5b4aed85ea772abe077d244463ab` |
| The safe cancels; its 6 unvested come back | #32 | `5d02330efc3f18e37d396b8ed5fe617b7177caca4915f94ec16281ce665e1284` |
| Copy 2, same shard, fees on: createBatch paying 2.002 TSAFED and 0.001 EGLD in one transfer to the safe itself; the key arrives | #39 | `083f89587ec2c7ca9b2987014d8ba67521eba1af07c84d242b836f9188e33558` |

The proposals of #28, #29 and #30 are rebuilt byte for byte by the shipped builders in
`src/multisig/tests/vesting.test.ts`.

### The rehearsal (`scripts/devnet/vest.mjs`, shipped builders)

| Step | Action | Hash |
| --- | --- | --- |
| On the pinned contract: 2 cancelable tranche vestings, paying exactly 16.016 TSAFED and 0.2 EGLD; both cancel keys (`VESTCANCEL-bd731d-01bb`, `-01bc`) arrive in the safe | #33 | `b663aa15fc7f17f8060d0d08d6ede73b5b5041ff67b089da616fe090239b6b80` |
| erin claims her first tranche (4) | | `7caac371747d1ade7276c4b3271398f775a1ea6b2e7464d07a3ff7139e04a9bb` |
| The safe cancels erin's vesting #744; its 6 unvested come back and the key is burned | #36 | `285f76a2311b2cc1a0dfe73d6cb606a194b20d0dbcd755dda008a3325936ad2c` |
| Copy 1: the largest batch the form allows, 27 cancelable vestings of 10 tranches. The safe returns it alone (7,827 bytes) and in its pending list; carried out, all 27 keys arrive | #34 | `29cd47b453abe79838c0cdd8df9bb56bd7b5187b750e55f29f5b1402ba4556f0` |
| Copy 1: a batch signed at zero fees; the owner then sets a fee; the carry-out fails ("EGLD sent must equal the fee"), the 1 TSAFED comes back and the action is used up | #35 | `8b972d4222f1ce3611dd0261ee140826fd4d76911d025493f229d2ce1e231a56` |

Every other hash, propose and sign included, is in `scripts/devnet/vest-state.json` and
`vest-probe-state.json`.

**The cards.** `scripts/devnet/vest-cards.mjs` reads them in a local devnet build, with no wallet.
Two actions were left pending on the safe:

- **#37, a batch:** the sentence; the list (erin 10 = 5 + 5, frank 3); "pays exactly what mvxvest
  wants now: 13 TSAFED for the vestings, 0.013 TSAFED of token fee (0.1% of each) and 0.2 EGLD of
  fee"; the code hash; "one cancel key per vesting, 2 in all".
- **#38, a cancel of `VESTCANCEL-bd731d-01bc`:** "cancels vesting #745 of frank ... Cancelled now:
  2 TSAFED has vested and stays theirs to claim. 4 TSAFED not yet vested comes back to this
  safe".

### Tranche dates in the past (8 December 2026, `vest.mjs pastpropose` to `pastcancel`)

One batch from the safe on the pinned contract, built by the shipped builder with the tick
(`pastConfirmed: true` at a00e971; since the review the builder takes what was ticked,
`pastTicked`). Without it, `vestingProblem` refused the batch with the form's words. Two
vestings, both cancelable:

- **(a) erin, six-monthly:** 6 tranches of 2 TSAFED from 9 November 2026, the first in the past;
- **(b) frank, monthly:** 36 tranches of 0.5 TSAFED from 20 October 2026, the first two in the past.

| Step | Action | Hash |
| --- | --- | --- |
| Proposed with the tick and signed. Its card, read in a local devnet build of this change, marks the 3 past tranches "(vests at creation)", gives each vesting's share (2 and 1) and the batch's (3 TSAFED, 3 tranches of 2 vestings), and says it once in amber | #55 | `9c89848d9aad83377b17ae80c6c6f5b8b68ef324baa6186b06b8519e093db2c9` |
| Carried out, paying exactly 30.03 TSAFED and 0.2 EGLD. Vestings #762 and #763; both cancel keys (`VESTCANCEL-bd731d-01c9`, `-01ca`) arrive in the safe. mvxvest's `getClaimable` reads 2 and 1, the amounts the form and the card gave | #55 | `3a1182cda645a6a95d580225ad9f705fcb8b007b6949976db91294c6ad4da04f` |
| erin claims at once with `VESTKEY-8f217c-02fa`: exactly 2 TSAFED | | `1b1324684ec258216d0f9a78cc15189f0c103b1e8ac3f873513622c73c002925` |
| erin claims again at once: fails, "nothing to claim yet". `getVestedAt` reads 2 one second before 9 May 2027 and 4 at it | | `582622d858a3fd2208025880543963c9bdf6b20248a5c01d3b71487627b957b0` |
| frank claims at once with `VESTKEY-8f217c-02fb`: exactly 1 TSAFED | | `07c160798eb8759ec432b8981cf950836456eeb513c1a1d364efca17390d1d1b` |
| frank claims again at once: fails, "nothing to claim yet". `getVestedAt` reads 1 one second before 20 December 2026 and 1.5 at it | | `7347c7d485b1399461738b0673fc14a3cd91ea2cd0598fc3c31c5211d8773496` |
| The safe cancels #762 with its key: the unvested 10 TSAFED come back, the key is burned | #56 | `62e60f3dd154452a7fd693214ebfd04cac152bbf75c97014bcb0f9d5bd9bbddf` |
| The safe cancels #763 with 24.3M gas: fails, "not enough gas" in mvxvest's `cancel`; the key comes back to the safe and the action is used up. The rehearsal script had given every cancel the one-tranche budget; the card gives `cancelGasNeed(tranches)` (audit VBD-04) | #57 | `f047e4edfa0561b1922d661a4270fa125a84eea898c8811f5e655737fcbface2` |
| Proposed again; its card reads "17 TSAFED not yet vested comes back to this safe". Carried out with the card's budget for 36 tranches, 37.6M: the unvested 17 TSAFED come back, the key is burned | #58 | `0761f1400e658fd4d47f8362a95deb1eb9b090488058705bef1213c11aec2abe` |

The card of #58 also said "Tried just now as the safe would send it: it works and needs 13,584,486
gas". That trial sees only the part that runs in the safe's shard, so the card gives the larger,
measured need (`inspect.ts`). #57 shows what the smaller figure would have done.

### mvxvest version 5 (23 December 2026, `vest.mjs v5`)

mvxvest was upgraded from version 4 to version 5 on both networks that day. mvxsafe accepted only
version 4, so it refused every create and cancel until its own release 1.0.7. The run below is on the
pinned devnet contract, code hash `4271ff12…`, with the shipped builders and the gas the card gives.
One cancelable vesting of 5 TSAFED for erin: 2 dated a day before, 3 dated 180 days later.

| Step | Action | Hash |
| --- | --- | --- |
| Carried out with 44.9M gas, paying exactly 5.005 TSAFED and 0.1 EGLD. The cancel key `VESTCANCEL-bd731d-01cb` arrives in the safe | #61 | `c91bfe33d9f24d7ea257182cce46656c6a5afb12c9cb8d21e5f9269ea86fa151` |
| erin claims at once with `VESTKEY-8f217c-02fe`: exactly 2 TSAFED | | `1c05c88ff3df76da2f96ae2b1f4a6c339c70556fbf635830cb01cf5859b83e1a` |
| The safe cancels with 24.5M gas: the unvested 3 TSAFED come back | #62 | `7597dc6ea8ffeb43a7d1c65df3650f42a50bdfbee4bcaee0c293fa03b12146a8` |

The limit on a total was tried by simulation against the same contract. A total of 2^800 units is
refused with "total too large for one transfer". One unit less passes that check and is refused only
because the trial did not pay for it.

## The audit of 6 November

Three adversarial auditors read this change before it was merged: the builders, the card and the
forms. They found no way to make tokens go anywhere but the pinned mvxvest. They found no way to
pay more than the vestings and fees. They found 15 things to fix, all fixed in this change, each with a test that
failed before the fix (`src/__audit__/nov06v/`):

- **Gas:** many tranches cost more than the old flat figure (a vesting of 70 or more would have been
  used up after its signatures); a cancel was given a flat 10M where 120 tranches need 57M.
- **The card:** a release at a cliff on top of the tranches was neither listed nor said; EGLD
  stored next to a vesting was said nowhere; a batch built by hand that mvxvest refuses could read
  green; a payment in several transfers was misread; a contract beneficiary got no word.
- **The rules:** none of these was refused: a contract beneficiary that cannot accept the key, a
  date that is not a whole second, a cancel from a safe that cannot receive the refund.
- **The forms:** only 100 cancel keys were listed; a key whose vesting could not be read was shown as
  having none; the keys' vestings were read in one burst; the guide's checklist left out the token
  and whether the batch can be cancelled.

## Not covered

- **A safe that is not payable by smart contracts** is refused, so what such a safe would do with
  the keys was not tried.
- **Vesting EGLD itself** is not proposed, nor is **a linear or stepped schedule**. A card still reads
  them and lists them, in amber for a schedule that is not tranches.
