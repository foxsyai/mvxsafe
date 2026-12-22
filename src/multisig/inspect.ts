// What a signer needs to see next to an action's sentence before signing it,
// read from the chain at that moment: for an upgrade, the code it brings in,
// the code it replaces, the shard rule and the metadata; for a call, whether
// it works when the safe sends it; and for both, the gas that carrying it out
// will be given. Everything here is a read. Nothing signs.

import { Address } from '@multiversx/sdk-core';
import { AccountFacts, readAccountFacts } from './accountFacts';
import {
  bytesOf,
  DELEGATION_MANAGER_SC,
  describeMetadata,
  ESDT_SYSTEM_SC,
  formatUnits,
  metadataChanges,
  metadataOf,
  plainOrQuoted,
  quoted,
  readTokenOperation,
  toBigInt,
  TOKEN_READS_LIMIT,
  tokenInCall,
  unreadTokensOf,
  visible
} from './describe';
import {
  GasError,
  MAX_GAS,
  measureCall,
  MeasuredHow,
  performPlan,
  PerformPlan,
  TRANSFER_EXECUTE_DATA_LIMIT
} from './gas';
import {
  ENDPOINT,
  isSystemContract,
  normalizeCodeHash,
  PROTOCOL_BUILTINS,
  shardOf
} from './legacyCalls';
import { api, cached, chainId, networkProvider } from './network';
import { textOf } from './text';
import { beyondU64, u64Of } from './u64';
import { readVestingCall } from './vesting';
import {
  inspectVesting,
  keyLeavingChecks,
  VestingDetails,
  VestingInspection
} from './vestingCard';
import { callAfterTransfer, WireCall, wireCall } from './wireCall';

export type Tone = 'ok' | 'warn' | 'bad';

/** One line under an action: green for a check that passed, red for one that did not. */
export interface Check {
  tone: Tone;
  text: string;
  /** Red but allowed: said loudly, and not a reason to refuse the proposal. */
  advisory?: boolean;
  /** Worked out from the other pending actions, and worked out again as more are read. */
  aboutSeats?: boolean;
}

// Moved to accountFacts.ts, still exported from here for what imports it here.
export type { AccountFacts };
export { readAccountFacts };

const asAddress = (value: any): string => {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value.toBech32 === 'function') return value.toBech32();
  const bytes = bytesOf(value);
  return bytes?.length === 32 ? new Address(bytes).toBech32() : '';
};

const hexOf = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** The facts about an upgrade the card shows beside the code hashes. */
export interface UpgradeFacts {
  target: string;
  source: string;
  /**
   * Null when the source holds no code, and when its code was not seen: the
   * read failed, the API stated a hash without returning the code, or what it
   * returned is not wasm (sourceUnread). Only a hash of the code itself is shown
   * or compared.
   */
  sourceHash: string | null;
  targetHash: string | null;
  sourceUnread?: boolean;
  targetUnread?: boolean;
  /** The source's code was read and has no upgrade function: the upgrade cannot succeed. */
  noUpgradeFunction?: boolean;
  sourceShard: number;
  safeShard: number;
}

export interface Inspection {
  checks: Check[];
  upgrade?: UpgradeFacts;
  perform: PerformPlan;
  /** The checks could not be run: the card says so and holds Sign. */
  failed?: boolean;
  /** A check found what no board should sign: Sign and Carry it out stay held. */
  hold?: boolean;
  /**
   * The accounts besides the safe whose code and owner the checks read, for
   * the page to let go of when it checks again (review of the merged fixes,
   * X-c274e131f8, 21 Dec 2026).
   */
  accountsRead?: string[];
  /** For a vesting action: every vesting it creates, or the key it cancels with. */
  vesting?: VestingDetails;
  /**
   * For a batch of vestings: the same card at another second, worked out from
   * what was read, when a date on it passes (VEST-02, VEST-03).
   */
  at?: (now: number) => Inspection;
}

/** What a card gets when its checks could not be run: never an empty list. */
export const uncheckedAction = (): Inspection => ({
  checks: [
    {
      tone: 'bad',
      text: 'The checks of this action could not be run, so it cannot be signed or carried out until they have been.'
    }
  ],
  perform: { simulate: true },
  failed: true
});

// --- upgrades ----------------------------------------------------------------

/**
 * A source with no code. Carried out as it is, it fails; but a contract's
 * address follows from its deployer and nonce, so whoever controls that
 * deployer can put any code there after the signatures and the upgrade or
 * deploy copies it. Held, not only red (audit of 21 Dec 2026, X-8945beec61).
 */
const NO_SOURCE_CODE =
  'The source holds no code. Carried out as it is now, this would fail after the signatures and use the action up; but whoever can deploy at that address can put any code there before it is carried out and this would copy that code. Sign and Carry it out are held.';

/**
 * Everything that decides whether an upgrade will do what it says, as a
 * list a signer reads before signing. The rules are the propose form's, so an
 * upgrade proposed some other way is held to them too.
 */
export const inspectUpgrade = async (
  fields: any[],
  safe: string
): Promise<Inspection> => {
  const [targetValue, , sourceValue, metadataValue, argValues] = fields;
  const target = asAddress(targetValue);
  const source = asAddress(sourceValue);
  const flags = metadataOf(metadataValue);
  const safeShard = shardOf(safe);
  const sourceShard = source ? shardOf(source) : -1;
  const checks: Check[] = [];

  // The builder refuses it, but another tool can propose it (audit UPG-02).
  if (target === safe) {
    checks.push({
      tone: 'bad',
      text: 'This replaces the code of THIS SAFE, the multisig the board signs with. mvxsafe never proposes that; do not sign it unless every board member has checked the new code.'
    });
  }

  // The shard rule needs no network: it follows from the addresses.
  checks.push(
    sourceShard === safeShard
      ? {
          tone: 'ok',
          text: `The source is in shard ${sourceShard}, the safe's own shard.`
        }
      : {
          tone: 'bad',
          text: `The source is in shard ${sourceShard} and the safe in shard ${safeShard}. Carrying this out will fail after the signatures and use the action up. Do not sign it; propose it again with a source in shard ${safeShard}.`
        }
  );

  // Each on its own: one that fails does not blank the other, and a read that
  // failed leaves the code as unseen as one the API did not return, so it holds
  // the signature the same way (redteam RED-04, 1 Nov 2026).
  const [sourceRead, targetRead] = await Promise.allSettled([
    readAccountFacts(source),
    readAccountFacts(target)
  ]);
  const sourceFacts =
    sourceRead.status === 'fulfilled' ? sourceRead.value : null;
  const targetFacts =
    targetRead.status === 'fulfilled' ? targetRead.value : null;
  if (!sourceFacts || !targetFacts) {
    checks.push({
      tone: 'bad',
      text:
        !sourceFacts && !targetFacts
          ? 'The source and the contract could not be read just now, so their code is not shown. Refresh before signing.'
          : !sourceFacts
            ? 'The source could not be read just now, so its code is not shown. Refresh before signing.'
            : 'The contract to upgrade could not be read just now, so the code it runs today is not shown. Refresh before signing.'
    });
  }

  for (const [facts, which] of [
    [sourceFacts, 'the source'],
    [targetFacts, 'the contract to upgrade']
  ] as const) {
    if (facts?.codeHashMismatch) {
      checks.push({
        tone: 'bad',
        text: `The code hash the network's API states for ${which} does not match the code it returned. The hash shown is the code's own. Check both on another explorer before signing.`
      });
    }
  }
  // Blocking, not advisory: the hash would be the API's word alone, and the
  // source's size, which the upgrade's gas is worked out from, unknown.
  if (sourceFacts?.codeUnread) {
    checks.push({
      tone: 'bad',
      text: "The network's API did not return the source's code, so its hash and size (and the upgrade's gas) are unknown. Refresh and try again before signing."
    });
  }
  if (targetFacts?.codeUnread) {
    checks.push({
      tone: 'bad',
      text: "The network's API did not return the code of the contract to upgrade, so the code it runs today is unknown. Refresh and try again before signing."
    });
  }

  // The code was returned and hashed, but its exports cannot be told: unread.
  const sourceMalformed = Boolean(
    sourceFacts?.codeHash &&
    !sourceFacts.codeUnread &&
    sourceFacts.exportsUpgrade === null
  );
  if (sourceMalformed) {
    checks.push({
      tone: 'bad',
      text: "The source's code could not be read as a contract's code: it is not well-formed wasm, or the API returned it cut off. Refresh and try again before signing."
    });
  }
  if (sourceFacts?.exportsUpgrade === false) {
    checks.push({
      tone: 'bad',
      text: "The source's code has no upgrade function. The network runs the new code's upgrade function and fails without one, so carrying this out would fail after the signatures and use the action up. Do not sign it; propose it again with a source that has one."
    });
  }

  if (sourceFacts) {
    if (!sourceFacts.codeHash) {
      checks.push({
        tone: 'bad',
        text: NO_SOURCE_CODE
      });
    } else if (!sourceFacts.metadata && sourceFacts.ownerAddress !== safe) {
      checks.push({
        tone: 'warn',
        text: `The network's API does not say whether the source is upgradeable. If it is, its owner ${sourceFacts.ownerAddress || '(unknown)'} can replace its code before this is carried out. Check it on another explorer before signing.`
      });
    } else if (
      sourceFacts.metadata?.upgradeable &&
      sourceFacts.ownerAddress !== safe
    ) {
      checks.push({
        tone: 'bad',
        text: `The source is upgradeable: its owner ${sourceFacts.ownerAddress || '(unknown)'} can replace its code before this is carried out. The upgrade would copy whatever is there then. A source should be deployed not upgradeable.`
      });
    }
  }

  if (targetFacts) {
    if (!targetFacts.codeHash) {
      checks.push({
        tone: 'bad',
        text: 'The contract to upgrade holds no code.'
      });
    } else {
      checks.push(
        targetFacts.ownerAddress === safe
          ? {
              tone: 'ok',
              text: 'The safe owns the contract, so it may upgrade it.'
            }
          : {
              tone: 'bad',
              text: `The safe does not own this contract (its owner is ${targetFacts.ownerAddress || 'unknown'}), so the network will refuse the upgrade.`
            }
      );
      if (targetFacts.metadata && !targetFacts.metadata.upgradeable) {
        checks.push({
          tone: 'bad',
          text: 'The contract is not upgradeable today. Nobody can change its code.'
        });
      }
    }
  }

  if (!flags) {
    checks.push({
      tone: 'bad',
      text: 'The new code metadata could not be read.'
    });
  } else if (!flags.upgradeable) {
    checks.push({
      tone: 'bad',
      text: 'After this the contract is NOT upgradeable: it can never be changed again, by anyone, this board included.'
    });
  } else if (targetFacts?.codeHash && !targetFacts.metadata) {
    checks.push({
      tone: 'warn',
      text: `The network's API does not say whether the contract is upgradeable today, so the new metadata (${describeMetadata(flags)}) cannot be compared with its current one. Check it on another explorer before signing.`
    });
  } else if (targetFacts?.metadata) {
    const changes = metadataChanges(targetFacts.metadata, flags);
    checks.push(
      changes.length === 0
        ? {
            tone: 'ok',
            text: `The metadata stays as it is: ${describeMetadata(flags)}.`
          }
        : {
            tone: 'bad',
            advisory: true,
            text: `The metadata changes: the contract ${changes.join(', ')}. Today it is ${describeMetadata(targetFacts.metadata)}.`
          }
    );
  }

  if (
    sourceFacts?.codeHash &&
    targetFacts?.codeHash &&
    !sourceFacts.codeUnread &&
    !targetFacts.codeUnread &&
    sourceFacts.exportsUpgrade === true &&
    sourceFacts.codeHash === targetFacts.codeHash
  ) {
    checks.push({
      tone: 'warn',
      text: "The source runs the same code as the contract today: the upgrade changes no code, it only runs that code's upgrade function."
    });
  }

  // The code travels as the call's data, charged in the safe's shard since VM
  // hardening v1 (3 Dec 2026): a source too large for one transaction can no
  // longer be upgraded to from a safe.
  const upgradePlan = performPlan({
    name: 'SCUpgradeFromSource',
    codeBytes: sourceFacts?.codeBytes || undefined,
    metadataBytes: bytesOf(metadataValue)?.length ?? 2,
    argBytes: (argValues ?? []).map((arg: any) => bytesOf(arg)?.length ?? 0)
  });
  if (!upgradePlan.simulate && upgradePlan.gasLimit > MAX_GAS) {
    checks.push({
      tone: 'bad',
      text: `The source's code is too large to upgrade to from a safe: the network charges the safe for every byte of it, and carrying this out would need ${upgradePlan.gasLimit.toLocaleString('en-US')} gas, more than one transaction may use. Do not sign it.`
    });
  }
  const sourceEmpty = Boolean(sourceFacts && !sourceFacts.codeHash);
  return {
    checks,
    ...(sourceEmpty ? { hold: true } : {}),
    accountsRead: [target, source].filter(Boolean),
    upgrade: {
      target,
      source,
      sourceHash:
        sourceFacts?.codeUnread || sourceMalformed
          ? null
          : (sourceFacts?.codeHash ?? null),
      targetHash: targetFacts?.codeUnread
        ? null
        : (targetFacts?.codeHash ?? null),
      sourceUnread: !sourceFacts || sourceFacts.codeUnread || sourceMalformed,
      targetUnread: !targetFacts || targetFacts.codeUnread,
      noUpgradeFunction: sourceFacts?.exportsUpgrade === false,
      sourceShard,
      safeShard
    },
    perform: upgradePlan
  };
};

/**
 * A deploy from a source: the network copies the source's code as it is when
 * this is carried out, and runs its init with the EGLD it carries. So the
 * source is checked as an upgrade's source is (audit FIN-SGN-03, 5 Dec 2026).
 * mvxsafe never proposes one: it comes from another tool.
 */
export const inspectDeploy = async (
  fields: any[],
  safe: string
): Promise<Inspection> => {
  const [amountValue, sourceValue] = fields;
  const source = asAddress(sourceValue);
  const egld = toBigInt(amountValue) ?? 0n;
  const safeShard = shardOf(safe);
  const sourceShard = source ? shardOf(source) : -1;
  const perform = performPlan({ name: 'SCDeployFromSource' });
  const accountsRead = source ? [source] : [];
  const checks: Check[] = [
    sourceShard === safeShard
      ? {
          tone: 'ok',
          text: `The source is in shard ${sourceShard}, the safe's own shard.`
        }
      : {
          tone: 'bad',
          text: `The source is in shard ${sourceShard} and the safe in shard ${safeShard}. Carrying this out will fail after the signatures and use the action up. Do not sign it.`
        }
  ];

  let facts: AccountFacts | null = null;
  try {
    facts = await readAccountFacts(source);
  } catch {
    // Said below, and held until it is read.
  }
  if (!facts || facts.codeUnread) {
    checks.push({
      tone: 'bad',
      text: "The source's code could not be read just now, so what the new contract would run is not shown. Check again before signing."
    });
    return { checks, perform, failed: true, accountsRead };
  }
  if (facts.codeHashMismatch) {
    checks.push({
      tone: 'bad',
      text: "The code hash the network's API states for the source does not match the code it returned. Check it on another explorer before signing."
    });
  }
  const paid =
    egld > 0n
      ? `, and its init would run with the ${formatUnits(egld, 18)} EGLD this sends`
      : '';
  if (!facts.codeHash) {
    checks.push({
      tone: 'bad',
      text: NO_SOURCE_CODE
    });
  } else if (!facts.metadata && facts.ownerAddress !== safe) {
    checks.push({
      tone: 'warn',
      text: `The network's API does not say whether the source is upgradeable. If it is, its owner ${facts.ownerAddress || '(unknown)'} can replace its code before this is carried out. Check it on another explorer before signing.`
    });
  } else if (facts.metadata?.upgradeable && facts.ownerAddress !== safe) {
    checks.push({
      tone: 'bad',
      text: `The source is upgradeable: its owner ${facts.ownerAddress || '(unknown)'} can replace its code before this is carried out. The new contract would get whatever code is there then${paid}. A source should be deployed not upgradeable.`
    });
  } else {
    checks.push({
      tone: 'ok',
      text: `The new contract gets the source's code, hash ${facts.codeHash}, which ${facts.ownerAddress === safe ? 'only this board can change' : 'nobody can change: the source is not upgradeable'}.`
    });
  }
  return {
    checks,
    perform,
    ...(facts.codeHash ? {} : { hold: true }),
    accountsRead
  };
};

// --- calls -------------------------------------------------------------------

/** "setFee@2386f26fc10000": the call as the safe will send it. */
export const callData = (endpoint: Uint8Array, args: Uint8Array[]) =>
  [textOf(endpoint), ...args.map(hexOf)].join('@');

/** A call tried as the safe: what it needs, how that was found, or why it fails. */
export type Trial =
  | { need: bigint | null; how: MeasuredHow }
  | { need: null; how: 'refused'; error: GasError };

/**
 * The call tried as the SAFE sends it, owner checks included (measureCall in
 * gas.js). Kept with the rest of what is read about this safe, so a
 * transaction to it drops this too.
 */
export const trialAsSafe = async (
  safe: string,
  to: string,
  egld: bigint,
  data: string
): Promise<Trial> => {
  try {
    return await cached(`trial:${safe}:${to}:${egld}:${data}`, async () => {
      const trial = await measureCall(networkProvider, {
        chainId,
        safe,
        to,
        egld,
        data
      }).catch((error) => {
        // Refused in the called contract's words: an answer, which the queue
        // must not read as the network's (22 Dec 2026).
        if (error instanceof GasError && error.refused)
          Object.assign(error, { answered: true });
        throw error;
      });
      // No answer is not an answer to keep: it held the default on the card
      // for two minutes after the API was back (audit TXB-01, 1 Nov 2026).
      if (trial.how === 'offline') throw new GasError('no answer', false);
      return trial;
    });
  } catch (error) {
    if (error instanceof GasError && error.refused)
      return { need: null, how: 'refused', error };
    return { need: null, how: 'offline' };
  }
};

/**
 * The network answered with no real figure. For a contract in another shard
 * that is what it always does; for one in the safe's own shard, or the safe
 * itself, "it runs in another shard" would be false (redteam RED-02, 1 Nov
 * 2026). A system contract lives in the metachain, whatever its address looks
 * like to shardOf.
 */
const unmeasuredText = (where?: { to: string; safe: string }) => {
  if (where && where.to === where.safe) {
    return 'Tried as the safe would send it, on the safe itself, the network gave no real figure, only its maximum. That says nothing about whether it works. The gas below is a default.';
  }
  if (
    where &&
    !isSystemContract(where.to) &&
    shardOf(where.to) === shardOf(where.safe)
  ) {
    return "The network gave no real figure for it, only its maximum, though the contract is in the safe's own shard. That says nothing about whether it works. The gas below is a default.";
  }
  return 'The network could not try it in advance: it runs in another shard. The gas below is a default.';
};

/** The most characters of a contract's error message a check line repeats. */
const MESSAGE_LIMIT = 200;

/**
 * The error message of a refused trial, which the contract called writes. It
 * goes through visible() and is cut to MESSAGE_LIMIT characters. The line
 * puts it between quotes, so its own quotes become apostrophes: it cannot
 * close them and go on in words that read as mvxsafe's (audit of 21 Dec 2026,
 * F-e44e97d0ec).
 */
const networkWords = (message: string): string => {
  const chars = Array.from(String(message ?? ''));
  const cut =
    chars.length > MESSAGE_LIMIT
      ? `${chars.slice(0, MESSAGE_LIMIT).join('')}...`
      : chars.join('');
  return visible(cut).replace(/["\u201c\u201d]/g, "'");
};

/** What a trial means for a signer, in one line. */
export const trialCheck = (
  trial: Trial,
  where?: { to: string; safe: string }
): Check => {
  switch (trial.how) {
    case 'tried':
      return {
        tone: 'ok',
        text: `Tried just now as the safe would send it: it works and needs ${trial.need?.toLocaleString('en-US')} gas.`
      };
    case 'token':
      return {
        tone: 'ok',
        text: `A token transfer: the network's fixed cost for it is ${trial.need?.toLocaleString('en-US')} gas.`
      };
    case 'unmeasured':
      return {
        tone: 'warn',
        text: unmeasuredText(where)
      };
    case 'fee':
      return {
        tone: 'warn',
        text: 'It could not be tried in advance: the network wants the safe to hold about 0.0061 EGLD to try a call; it holds less. The gas below is a default.'
      };
    case 'refused':
      // Red, but advisory on a pending card: the contract's state can change
      // between the proposal and the perform. The propose form refuses it outright.
      return {
        tone: 'bad',
        advisory: true,
        text: `Tried just now as the safe would send it, the call FAILS with the network's answer "${networkWords(trial.error.message)}". Carried out like this, it would use the action up.`
      };
    default:
      return {
        tone: 'warn',
        text: 'It could not be tried in advance just now (the network did not answer). The gas below is a default; Refresh to try again.'
      };
  }
};

/** The built-ins a safe uses every day: a token sent, and its own tokens moved, minted or burnt. */
const TOKEN_MOVES_ON_ITSELF = new Set([
  'ESDTNFTTransfer',
  'MultiESDTNFTTransfer',
  'ESDTLocalMint',
  'ESDTLocalBurn'
]);

/**
 * Red checks for what a call does outside a contract's own functions: a
 * built-in of the network, or a system contract. Said loudly, since a
 * compromised signer can use them to replace an owned contract's code, hand
 * it away, or change a token's roles (audit UPG-01 and mvxvest's audit,
 * 14 Oct 2026).
 */
export const builtInChecks = (
  name: string,
  to: string,
  safe: string
): Check[] => {
  const checks: Check[] = [];
  if (name === 'upgradeContract' || name === 'upgrade') {
    checks.push({
      tone: 'bad',
      text: 'This replaces the contract\'s code with code carried in the proposal itself, not copied from a source. Its code hash is in the sentence above; a large code cannot be carried out at all. mvxsafe proposes upgrades only through "Upgrade a contract".'
    });
  } else if (name === 'deleteContract') {
    checks.push({
      tone: 'bad',
      text: `This destroys ${to === safe ? 'THIS SAFE' : 'the contract'} for good: the network deletes its code and storage, and whatever it still holds may be lost with it. It cannot be undone. mvxsafe never proposes it.`
    });
  } else if (name === 'ChangeOwnerAddress') {
    checks.push({
      tone: 'bad',
      text: `This hands ${to === safe ? 'THIS SAFE' : 'the contract'} to a new owner. Afterwards the board can no longer change its code or call its owner functions. It cannot undo this.`
    });
  } else if (
    PROTOCOL_BUILTINS.has(name) &&
    name !== 'ESDTTransfer' &&
    name !== 'ClaimDeveloperRewards' &&
    !(to === safe && TOKEN_MOVES_ON_ITSELF.has(name))
  ) {
    checks.push({
      tone: 'bad',
      text: `${name} is a built-in function of the network, not a function of the contract: it acts on the account it is sent to. mvxsafe never proposes it. Check it in the explorer with every board member before signing.`
    });
  }
  if (to && isSystemContract(to)) {
    checks.push({
      tone: 'bad',
      text: 'This calls a system contract of the network (tokens, staking, governance). It can change who may mint, burn, freeze or own a token. It can also move stake. Check every argument against what the board agreed.'
    });
  }
  return checks;
};

/**
 * Any call on the safe itself is red: the caller is the safe, which owns itself
 * and may hold a seat on its own board, so the call acts with the board's
 * authority, and mvxsafe never proposes one. Only the token moves a safe uses
 * every day stay out of it, with the real recipient in their sentence, and the
 * built-ins that are red already (audits RED-02 and RED-06, 1 Nov 2026).
 */
export const selfCallChecks = (name: string, egld: bigint): Check[] => {
  if (TOKEN_MOVES_ON_ITSELF.has(name)) return [];
  if (name === 'dnsRegister') {
    return [
      {
        tone: 'bad',
        text: `${egld > 0n ? 'dnsRegister forwards the EGLD it is given to its first argument, and here the safe pays it: this is a payment out of the safe, whatever else it looks like' : "dnsRegister calls its first argument in the safe's name. This one carries no EGLD"}. mvxsafe never proposes it. Check it with every board member before signing.`
      }
    ];
  }
  if (
    PROTOCOL_BUILTINS.has(name) &&
    name !== 'ESDTTransfer' &&
    name !== 'ClaimDeveloperRewards'
  )
    return [];
  return [
    {
      tone: 'bad',
      text: `${name ? `A call on the safe itself: the safe calls its own ${plainOrQuoted(name)}, with its own authority${egld > 0n ? ', paying with its own EGLD' : ''}` : `A call on the safe itself that names no function${egld > 0n ? ', sending the safe its own EGLD' : ''}`}. mvxsafe never proposes it. Check it with every board member before signing.`
    }
  ];
};

/**
 * The call after a token transfer as a node can split it at "@" or null when
 * the transfer calls nothing after it (audit of 21 Dec 2026, F-9d54bfbae7).
 */
const wireAfterTransfer = (
  name: string,
  args: Uint8Array[]
): WireCall | null => {
  const after = callAfterTransfer(name, args);
  return after ? wireCall(after.endpoint, after.args) : null;
};

/**
 * A built-in named AFTER a token transfer runs on the receiver with the safe as
 * the caller: ESDTTransfer(token, amount, ChangeOwnerAddress, someone) sent to
 * a contract the safe owns hands it away. As red as the same built-in named
 * on its own (audit SEE-03, 21 Oct 2026). A name with "@" in it is compared
 * by its part before the "@", which is what a node can split it into (audit
 * of 21 Dec 2026, F-18fd23f2eb and X-0cb9bb7a81).
 */
export const nestedBuiltInChecks = (
  name: string,
  args: Uint8Array[]
): Check[] => {
  const stored = callAfterTransfer(name, args);
  if (!stored) return [];
  const wire = wireCall(stored.endpoint, stored.args);
  const after = textOf(wire.endpoint);
  if (
    !after ||
    !PROTOCOL_BUILTINS.has(after) ||
    after === 'ClaimDeveloperRewards'
  )
    return [];
  return [
    {
      tone: 'bad',
      text:
        wire.carried > 0
          ? `After the token transfer it names ${quoted(textOf(stored.endpoint))}: split at "@", as a node can split it, that names ${after}, a built-in function of the network, with the safe as the caller. mvxsafe never proposes that. Check it in the explorer with every board member before signing.`
          : `After the token transfer it calls ${after}, a built-in function of the network, on the receiving account with the safe as the caller. mvxsafe never proposes that. Check it in the explorer with every board member before signing.`
    }
  ];
};

/** A function name as a check line shows it: bare when a contract can have it, quoted otherwise. */
const shownName = (name: string) => (ENDPOINT.test(name) ? name : quoted(name));

/**
 * The function named after a token transfer with "@" in it or a name no
 * contract can have. The node builds the call after the transfer as that raw
 * name, "@" and hex arguments and on the same-shard path splits it at "@"
 * again, so the call it makes is not the one the name shows (audit of 21 Dec
 * 2026, F-9d54bfbae7, X-0cb9bb7a81 and X-d24830a698). mvxsafe never proposes
 * either and the card holds Sign, as it does for the action's own name.
 */
export const nestedNameChecks = (name: string, args: Uint8Array[]): Check[] => {
  const wire = wireAfterTransfer(name, args);
  if (!wire) return [];
  if (wire.carried > 0) {
    const count = `${wire.carried} argument${wire.carried === 1 ? '' : 's'}`;
    return [
      {
        tone: 'bad',
        text: wire.unreadable
          ? `The function it names after the token transfer has "@" in it, followed by ${count} that no node can read. It would fail or do what nobody can tell from here. mvxsafe never proposes such a name. Sign and Carry it out are held.`
          : `The function it names after the token transfer has "@" in it: a node can split it there and call ${shownName(textOf(wire.endpoint))} with ${count} hidden in the name, as the sentence above says, not the name shown. mvxsafe never proposes such a name. Sign and Carry it out are held.`
      }
    ];
  }
  const after = textOf(wire.endpoint);
  if (!after || ENDPOINT.test(after)) return [];
  return [
    {
      tone: 'bad',
      text: `The function it names after the token transfer, ${quoted(after)}, is not one a contract can have: the sentence above shows it between quotes. mvxsafe never proposes such a name. Sign and Carry it out are held.`
    }
  ];
};

/**
 * The bytes the safe stores for a call action and reads back when it is carried
 * out: its receiver, its EGLD, then the function and each argument with its
 * 4-byte length.
 */
const storedActionBytes = (
  endpoint: Uint8Array,
  args: Uint8Array[],
  egld: bigint
) => {
  let egldBytes = 0;
  for (let rest = egld; rest > 0n; rest >>= 8n) egldBytes++;
  return (
    32 +
    4 +
    egldBytes +
    4 +
    endpoint.length +
    args.reduce((sum, arg) => sum + 4 + arg.length, 0)
  );
};

/**
 * A function name with "@" in it. The receiving node reads what follows the
 * "@" as arguments, so the call it runs is not the one the name shows: a
 * built-in can hide there and send the safe's tokens (audit FIN-CAL-01,
 * 5 Dec 2026). mvxsafe's form never proposes one, and the card holds Sign.
 */
const hiddenArgumentsCheck = (wire: WireCall): Check => {
  const called = visible(textOf(wire.endpoint));
  const count = `${wire.carried} argument${wire.carried === 1 ? '' : 's'}`;
  if (wire.unreadable) {
    return {
      tone: 'bad',
      text: `Its function name has "@" in it, followed by ${count} that no node can read${called ? '' : ', and names no function'}. It would fail, or do what nobody can tell from here. mvxsafe never proposes such a name. Sign and Carry it out are held.`
    };
  }
  const builtIn = PROTOCOL_BUILTINS.has(called)
    ? ` ${called} is a built-in function of the network.`
    : '';
  return {
    tone: 'bad',
    text: `Its function name hides ${count} after "@". The network runs ${plainOrQuoted(textOf(wire.endpoint))} with them, as the sentence above says, not the name shown.${builtIn} mvxsafe never proposes such a name. Sign and Carry it out are held.`
  };
};

/**
 * The account the tokens go to that ESDTNFTTransfer and MultiESDTNFTTransfer
 * carry in their arguments or '' for any other call or one that does not
 * name it as an address.
 */
const receiverInArgs = (called: string, args: Uint8Array[]): string => {
  const inArgs =
    called === 'ESDTNFTTransfer'
      ? args[3]
      : called === 'MultiESDTNFTTransfer'
        ? args[0]
        : undefined;
  return inArgs?.length === 32 ? new Address(inArgs).toBech32() : '';
};

/**
 * A function called on a wallet: no code there runs it. Only a built-in of the
 * network, a token sent, does something at a wallet. After a token transfer
 * it is the function named after it, at the account the tokens go to, which
 * ESDTNFTTransfer and MultiESDTNFTTransfer carry in their arguments (audit of
 * 21 Dec 2026, X-e6b386f494).
 */
const walletCallChecks = (
  to: string,
  called: string,
  args: Uint8Array[],
  egld: bigint
): Check[] => {
  let receiver = to;
  let named = called;
  const after = callAfterTransfer(called, args);
  if (after) {
    named = textOf(wireCall(after.endpoint, after.args).endpoint);
    receiver = receiverInArgs(called, args) || receiver;
  } else if (PROTOCOL_BUILTINS.has(called)) return [];
  if (!named || Address.newFromBech32(receiver).isSmartContract()) return [];
  const paid =
    egld > 0n && receiver === to
      ? ` and the ${formatUnits(egld, 18)} EGLD goes to that wallet`
      : '';
  return [
    {
      tone: 'warn',
      text: `${receiver} is a wallet, not a contract: it has no code, so no function ${quoted(named)} runs there${after ? ' after the tokens it receives' : ''}${paid}. Check with every board member who this pays.`
    }
  ];
};

/**
 * A function name no contract can have: mvxsafe's form refuses it, so it comes
 * from a proposer's own tool and spaces, parentheses or dots in it can make
 * the sentence read as another call (audit of 21 Dec 2026, F-af8e6d50ed and
 * X-e6b386f494). The card holds Sign. An empty name is a plain transfer and
 * a name with "@" in it has its own line.
 */
export const functionNameChecks = (wire: WireCall): Check[] => {
  const called = textOf(wire.endpoint);
  if (wire.unreadable || !called || ENDPOINT.test(called)) return [];
  return [
    {
      tone: 'bad',
      text: `Its function name, ${quoted(called)}, is not one a contract can have: the sentence above shows it between quotes. mvxsafe never proposes such a name. Sign and Carry it out are held.`
    }
  ];
};

/**
 * A nonce or a token count written as more than a 64-bit number (audits
 * FIN-SGN-02 and FIN-CAL-03, 5 Dec 2026). The network reads a nonce's last 8
 * bytes, so the sentence names the nonce that moves; it refuses such a count
 * today. mvxsafe never writes either that way, and the card holds Sign.
 */
const beyondU64Checks = (name: string, args: Uint8Array[]): Check[] => {
  const checks: Check[] = [];
  const nonces: Uint8Array[] = [];
  if (name === 'ESDTNFTTransfer' && args.length >= 2) nonces.push(args[1]);
  if (name === 'MultiESDTNFTTransfer' && args.length >= 2) {
    if (beyondU64(args[1])) {
      checks.push({
        tone: 'bad',
        text: `The number of tokens it sends is written as more than a 64-bit number. The network refuses such a count today; older versions of its code read only the last 8 bytes, ${u64Of(args[1])}. mvxsafe never writes a count that way. Sign and Carry it out are held.`
      });
    }
    const count = u64Of(args[1]);
    for (let at = 0n; at < count && 3 + Number(at) * 3 < args.length; at++) {
      nonces.push(args[3 + Number(at) * 3]);
    }
  }
  for (const nonce of nonces.filter(beyondU64)) {
    checks.push({
      tone: 'bad',
      text: `A nonce is written as more than a 64-bit number. The network reads only its last 8 bytes, so it moves nonce ${u64Of(nonce)}, as the sentence says, not the number written. mvxsafe never writes a nonce that way. Sign and Carry it out are held.`
    });
  }
  return checks;
};

/**
 * A call that leaves the safe: whom it goes to, whether it works when the safe
 * sends it, and the gas a perform gets from that.
 */
export const inspectCall = async (
  name: string,
  data: any,
  safe: string
): Promise<Inspection> => {
  const to = asAddress(data?.to);
  const egld = toBigInt(data?.egld_amount) ?? 0n;
  const endpoint = bytesOf(data?.endpoint_name) ?? new Uint8Array(0);
  const storedArgs: Uint8Array[] = (data?.arguments ?? []).map(
    (arg: any) => bytesOf(arg) ?? new Uint8Array(0)
  );
  const hasFunction = endpoint.length > 0;
  const checks: Check[] = [];

  // What the network runs, which is what every check below reads: a stored
  // name with "@" in it carries arguments of its own (FIN-CAL-01, 5 Dec 2026).
  const wire = wireCall(endpoint, storedArgs);
  const args = wire.args;
  if (wire.carried > 0) checks.push(hiddenArgumentsCheck(wire));
  const badName = functionNameChecks(wire);
  checks.push(...badName);
  const badAfter = nestedNameChecks(textOf(wire.endpoint), args);
  checks.push(...badAfter);
  const tooLong = beyondU64Checks(textOf(wire.endpoint), args);
  checks.push(...tooLong);
  // "upgrade" replaces the code as upgradeContract does, under a name a
  // contract's own function could seem to have; the trial can call it a
  // failure (audit of 21 Dec 2026, X-322b711ba0). mvxsafe proposes neither:
  // its upgrades copy the code from a source the board can check, so both
  // hold Sign.
  let held =
    wire.carried > 0 ||
    badName.length > 0 ||
    badAfter.length > 0 ||
    tooLong.length > 0 ||
    textOf(wire.endpoint) === 'upgrade' ||
    textOf(wire.endpoint) === 'upgradeContract';

  // A plain EGLD transfer: nothing to try, a wallet runs nothing.
  if (name === 'SendTransferExecute' && !hasFunction) {
    return { checks, perform: performPlan({ name, hasFunction }) };
  }

  // What the call carries out of the safe: its function and each argument as
  // "@" and hex, as the contract sends them. Charged by the byte since VM
  // hardening v1 (3 Dec 2026).
  const dataBytes =
    endpoint.length +
    storedArgs.reduce((sum, arg) => sum + 1 + 2 * arg.length, 0);
  if (
    name === 'SendTransferExecute' &&
    to &&
    shardOf(to) !== shardOf(safe) &&
    dataBytes > TRANSFER_EXECUTE_DATA_LIMIT
  ) {
    checks.push({
      tone: 'warn',
      text: `Proposed as a transfer with a call (proposeTransferExecute) to a contract in another shard, with ${dataBytes.toLocaleString('en-US')} bytes of call data. Since 3 Dec 2026 the network charges the safe for each byte of it out of the 0.3M the safe keeps for itself, so carrying it out will most likely fail whatever gas it is given. Nothing leaves the safe and the action stays. A call proposed under Call a contract does not have this limit.`
    });
  }

  // A code replacement dressed as a call (audit UPG-01, 14 Oct 2026). Its code
  // cannot be checked against a release here, and a large one cannot even be
  // carried out: the stored action is too big ("storage decode error").
  const called = textOf(wire.endpoint);
  checks.push(...builtInChecks(called, to, safe));
  checks.push(...nestedBuiltInChecks(called, args));
  if (to === safe) checks.push(...selfCallChecks(called, egld));

  // A vesting: createBatch or create paid by the safe, or a cancel key sent
  // back with cancel() (brief of 6 Nov 2026). Its own checks, and its own gas,
  // since the network cannot try it as a safe in another shard.
  const vestingCall = to
    ? readVestingCall({ to, egld, endpoint: called, args, safe })
    : null;
  const vesting = vestingCall
    ? await inspectVesting(vestingCall, safe, undefined, {
        egld,
        actionBytes: storedActionBytes(endpoint, storedArgs, egld)
      })
    : null;
  const pinnedVesting = Boolean(vesting?.details);

  let callNeed: bigint | null = null;
  if (to && hasFunction) {
    const trial = await trialAsSafe(
      safe,
      to,
      egld,
      callData(endpoint, storedArgs)
    );
    if (pinnedVesting && trial.how === 'unmeasured') {
      checks.push({
        tone: 'ok',
        text: `The network cannot try it as the safe from another shard. Carrying it out is given what devnet measured for vestings of these sizes, ${(Number(vesting!.need) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1 })}M, plus a fifth.`
      });
    } else {
      checks.push(trialCheck(trial, { to, safe }));
    }
    callNeed = trial.need;
  }
  // A key of mvxvest sent away by any other call (review of PR #26).
  if (!pinnedVesting)
    checks.push(
      ...(await keyLeavingChecks({ to, endpoint: called, args, safe }))
    );
  const vestingFrom = checks.length;
  if (vesting) {
    checks.push(...vesting.checks);
    // Never less than devnet measured: a trial from the safe's shard can see
    // only the part that runs there.
    if (vesting.need > (callNeed ?? 0n)) callNeed = vesting.need;
  }

  if (to && isSystemContract(to)) {
    checks.push(...(await tokenOperationChecks(to, called, args, safe)));
  }

  if (to && !wire.unreadable)
    checks.push(...walletCallChecks(to, called, args, egld));

  // The sentence reads the decimals of the first tokens only: a decimal not
  // read can change the amount a signer reads (audit of 21 Dec 2026,
  // F-a168150fbe).
  const unreadTokens = to === safe ? unreadTokensOf(called, args) : 0;
  if (unreadTokens > 0) {
    checks.push({
      tone: 'warn',
      text: `It sends more than ${TOKEN_READS_LIMIT} tokens: the decimals of the last ${unreadTokens} were not read, so the sentence gives their amounts in base units. mvxsafe never proposes that many. Sign and Carry it out are held.`
    });
    held = true;
  }

  // Who owns a contract it calls, which is what makes an owner's endpoint work.
  // Where a function runs, one that could not be read is red and held, as an
  // upgrade's is and the card offers to check it again (review of the merged
  // fixes, 21 Dec 2026). Tokens with nothing after them, as Send token
  // proposes, run nothing there: a payment, as plain EGLD is (re-review).
  const afterSent = wireAfterTransfer(called, args);
  const runsThere =
    called === 'ESDTTransfer'
      ? Boolean(afterSent && textOf(afterSent.endpoint))
      : Boolean(called);
  let unread = false;
  const accountsRead: string[] = [];
  if (
    to &&
    !pinnedVesting &&
    Address.newFromBech32(to).isSmartContract() &&
    to !== safe &&
    !isSystemContract(to)
  ) {
    accountsRead.push(to);
    let facts: AccountFacts | null = null;
    try {
      facts = await readAccountFacts(to);
    } catch {
      // Said below: neither the code nor the owner is known.
    }
    if (!facts && !runsThere) {
      checks.push({
        tone: 'warn',
        text: 'The contract it pays could not be read just now: who owns it is not known. Refresh before signing.'
      });
    } else if (!facts) {
      checks.push({
        tone: 'bad',
        text: 'The contract it calls could not be read just now: whether it holds code and who owns it is not known. Check again before signing.'
      });
      held = true;
      unread = true;
    } else if (!facts.codeHash && !runsThere) {
      // A payment: nothing to run there, nothing to say.
    } else if (!facts.codeHash) {
      // The form refuses it (CallForm noCode). A contract's address follows
      // from its deployer and nonce, so code can be put there after the
      // signatures and the call then runs it (audit of 21 Dec 2026,
      // X-1a24c64c4c).
      checks.push({
        tone: 'bad',
        text: `There is no contract at ${to}: it holds no code today. Whoever can deploy at that address can put any code there before this is carried out and the call would run it. mvxsafe never proposes such a call. Sign and Carry it out are held.`
      });
      held = true;
    } else {
      checks.push(
        facts.ownerAddress === safe
          ? { tone: 'ok', text: 'The safe owns the contract it calls.' }
          : {
              tone: 'warn',
              text: `The safe does not own the contract it calls; its owner is ${facts.ownerAddress || 'unknown'}. Owner-only functions will refuse it.`
            }
      );
    }
  }

  // ESDTNFTTransfer and MultiESDTNFTTransfer, which the safe runs on itself,
  // carry the account the tokens go to in their arguments and a function
  // named after the tokens runs there: at an address with no code, whatever is
  // deployed there before this is carried out. Tokens with no function after
  // them are a payment, as plain EGLD to such an address is (review of the
  // merged fixes, X-1a24c64c4c, 21 Dec 2026).
  const receiver =
    to === safe && !pinnedVesting ? receiverInArgs(called, args) : '';
  const afterTokens = receiver ? wireAfterTransfer(called, args) : null;
  if (
    receiver &&
    afterTokens &&
    textOf(afterTokens.endpoint) &&
    receiver !== safe &&
    Address.newFromBech32(receiver).isSmartContract() &&
    !isSystemContract(receiver)
  ) {
    accountsRead.push(receiver);
    let facts: AccountFacts | null = null;
    try {
      facts = await readAccountFacts(receiver);
    } catch {
      // Said below: whether it holds code is not known.
    }
    if (!facts) {
      checks.push({
        tone: 'bad',
        text: `The contract the tokens go to, ${receiver}, could not be read just now: whether it holds code is not known. Check again before signing.`
      });
      held = true;
      unread = true;
    } else if (!facts.codeHash) {
      checks.push({
        tone: 'bad',
        text: `There is no contract at ${receiver}: it holds no code today. Whoever can deploy at that address can put any code there before this is carried out and the function called after the tokens would run it. mvxsafe never proposes such a call. Sign and Carry it out are held.`
      });
      held = true;
    }
  }

  // Measured on the ESDT system contract (TXB-01). The network charges the
  // delegation manager the same 50M to create a contract, and 500M to convert a
  // validator. A delegation contract is charged 1M. So only the first two are told
  // this need, and the rest are not stopped from going lower (review of PR #20).
  const systemCall =
    to === ESDT_SYSTEM_SC ||
    (to === DELEGATION_MANAGER_SC && called === 'createNewDelegationContract');
  const perform = performPlan({
    name,
    callNeed,
    hasFunction,
    systemCall,
    dataBytes
  });
  if (systemCall && !perform.simulate && !perform.known) {
    const contract =
      to === ESDT_SYSTEM_SC
        ? 'the ESDT system contract'
        : 'the delegation manager';
    checks.push({
      tone: 'warn',
      text: `A call to ${contract} needs about ${(Number(perform.need) / 1e6).toLocaleString('en-US')}M gas where it runs, so carrying this out is given that contract's default, ${perform.gasLimit.toLocaleString('en-US')}. With much less it runs out and the action is used up.`
    });
  }
  if (!vesting?.details)
    return {
      checks,
      perform,
      ...(held ? { hold: true } : {}),
      ...(unread ? { failed: true } : {}),
      ...(accountsRead.length ? { accountsRead } : {})
    };
  // A vesting action's own lines are the only ones that change with the time.
  const before = checks.slice(0, vestingFrom);
  const after = checks.slice(vestingFrom + vesting.checks.length);
  const composed = (part: VestingInspection): Inspection => {
    const again = part.at;
    return {
      checks: [...before, ...part.checks, ...after],
      perform,
      vesting: part.details,
      ...(held || part.hold ? { hold: true } : {}),
      ...(again ? { at: (now: number) => composed(again(now)) } : {})
    };
  };
  return composed(vesting);
};

/**
 * On a token's system contract, what counts is who owns the TOKEN. The contract
 * itself reports as its own owner, so asking who owns it told a signer that a
 * call that works would be refused (audit SGN-02, 1 Nov 2026).
 */
const tokenOwnerCheck = async (token: string, safe: string): Promise<Check> => {
  let owner = '';
  try {
    owner = (await api<{ owner?: string }>(`/tokens/${token}`))?.owner ?? '';
  } catch {
    // Not a fungible token, or no answer: an NFT, SFT or MetaESDT is a collection.
  }
  if (!owner) {
    try {
      owner =
        (await api<{ owner?: string }>(`/collections/${token}`))?.owner ?? '';
    } catch {
      // Said below.
    }
  }
  if (!owner) {
    return {
      tone: 'warn',
      text: `Whether the safe owns ${token} could not be read just now. Only the owner of a token can do this. Refresh to read it again.`
    };
  }
  return owner === safe
    ? {
        tone: 'ok',
        text: `The safe owns ${token}, and only the owner of a token can do this.`
      }
    : {
        tone: 'warn',
        text: `The safe does not own ${token}; its owner is ${owner}. Only the owner of a token can do this.`
      };
};

/** What a call on the token system contract does, and who owns that token. */
export const tokenOperationChecks = async (
  to: string,
  name: string,
  args: Uint8Array[],
  safe: string
): Promise<Check[]> => {
  const token = tokenInCall(to, args);
  if (!token) return [];
  return [
    ...(readTokenOperation(to, name, args)?.notes ?? []),
    await tokenOwnerCheck(token, safe)
  ];
};

/** A seat for something that is not a person's wallet (redteam RED-06, 1 Nov 2026). */
const boardSeatChecks = (value: any, safe: string): Check[] => {
  const who = asAddress(value);
  if (who === safe) {
    return [
      {
        tone: 'bad',
        text: "This gives THIS SAFE a seat on its own board. From then on, a call on the safe itself can sign, carry out and propose in the board's name, and counts as one signature of the quorum. Do not sign it unless every board member has agreed."
      }
    ];
  }
  return who && Address.newFromBech32(who).isSmartContract()
    ? [
        {
          tone: 'warn',
          text: 'This gives a contract a seat on the board. It signs only through its own code, so whoever can change that code holds this seat.'
        }
      ]
    : [];
};

/**
 * The checks and the perform plan for one pending action. Never throws: what
 * could not be read is said as a check, and the gas falls back to a default
 * the performer sees.
 */
export const inspectAction = async (
  action: any,
  safe: string
): Promise<Inspection> => {
  const name = String(action?.name ?? action?.type ?? '');
  const fields = action?.fields ?? [];
  try {
    switch (name) {
      case 'SCUpgradeFromSource':
        return await inspectUpgrade(fields, safe);
      case 'SCDeployFromSource':
        return await inspectDeploy(fields, safe);
      case 'SendAsyncCall':
      case 'SendTransferExecute':
        return await inspectCall(name, fields[0], safe);
      case 'AddBoardMember':
        return {
          checks: boardSeatChecks(fields[0], safe),
          perform: performPlan({ name })
        };
      case 'ChangeQuorum': {
        // The contract accepts a quorum of 0 (audit SC-02, 21 Oct 2026).
        const next = toBigInt(fields[0]) ?? 0n;
        return {
          checks:
            next < 1n
              ? [
                  {
                    tone: 'bad',
                    text: "A quorum of 0: after this no action needs any signature, so any single board member or proposer could carry out anything, the safe's funds included. Do not sign it."
                  }
                ]
              : [],
          perform: performPlan({ name })
        };
      }
      default:
        return { checks: [], perform: performPlan({ name }) };
    }
  } catch {
    return uncheckedAction();
  }
};

/** The hex a signer pasted, compared with the code the upgrade brings in. */
export const expectedHashCheck = (
  pasted: string,
  actual: string | null,
  /** What is compared: the source on chain, or the file before it is deployed. */
  what: 'the source' | 'the file' = 'the source',
  /** The API stated a hash for it but did not return the code (codeUnread). */
  unread = false
): Check | null => {
  if (!pasted.trim()) return null;
  const expected = normalizeCodeHash(pasted);
  if (!expected)
    return { tone: 'bad', text: 'That is not a code hash: 64 hex characters.' };
  if (unread) {
    return {
      tone: 'bad',
      text: `The code of ${what} could not be read just now, so its hash cannot be checked. Refresh and try again.`
    };
  }
  if (!actual) {
    return {
      tone: 'bad',
      text: `${what === 'the file' ? 'The file' : 'The source'} has no code hash to compare with.`
    };
  }
  return expected === actual
    ? { tone: 'ok', text: `Matches the code hash of ${what}.` }
    : {
        tone: 'bad',
        text: `Does NOT match the code hash of ${what}. Do not ${what === 'the file' ? 'deploy it' : 'sign'}.`
      };
};

export { hexOf };
