// Names for addresses. An erd1 address tells you nothing about whose it is, and
// a board of four is four strings that differ in the middle. So each address can
// carry a label.
//
// Two sources, in this order:
//   1. a label you typed, kept in this browser,
//   2. the account's herotag, if it has one, which the chain already knows.
//
// Labels live in local storage beside the safes and travel with them in the
// export file, because they are the only thing in this app a person actually
// authors.

import { api } from './network';

const STORAGE_KEY = 'mvxsafe.labels';

type Labels = Record<string, string>;

const ADDRESS = /^erd1[02-9ac-hj-np-z]{58}$/;

// What a name may not carry. A name travels in the export file, so whoever
// imports one gets it as it was written (open since 7 Oct, closed 11 Oct):
// - characters that take no space or turn the text around: controls, format
//   characters (zero-width, direction marks and overrides) and the blank
//   letters used to fake an empty name, and every other code point Unicode
//   says to draw as nothing (Default_Ignorable_Code_Point): the variation
//   selectors and the combining grapheme joiner made "Alice" and a copy of it
//   two different names (F-fd1a7cf494, 21 Dec 2026);
// - anything that passes for an address;
// - a word mixing letters of two alphabets, the lookalike trick ("Pаypal" with
//   a Cyrillic а). A name written wholly in one alphabet is fine.
const INVISIBLE =
  /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u115F\u1160\u3164\uFFA0\u2800]/gu;
const LOOKS_LIKE_ADDRESS = /erd1[02-9ac-hj-np-z]{3}/i;
const ALPHABETS = [
  /\p{Script=Latin}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u
];

/** The name as it may be shown, or '' when it may not be shown at all. */
export const safeLabel = (raw: unknown, max = 40): string => {
  if (typeof raw !== 'string') return '';
  // NFKC folds wide and other compatibility lookalikes into ordinary letters.
  // Again once the invisible characters are out: one of them between a letter
  // and its accent kept the two apart through the first pass, and the name
  // read the same as the one-letter spelling but compared as another.
  const text = raw
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text || LOOKS_LIKE_ADDRESS.test(text)) return '';
  for (const word of text.split(' ')) {
    if (ALPHABETS.filter((alphabet) => alphabet.test(word)).length > 1)
      return '';
  }
  return Array.from(text).slice(0, max).join('').trim();
};

/**
 * Only string labels for erd1 keys, in an object with no prototype. A plain
 * object answered getLabel('__proto__') with Object.prototype, and React then
 * unmounted the whole app on /safe/__proto__ (web audit WEB-03 and WEB-05).
 */
const clean = (value: unknown): Labels => {
  const labels: Labels = Object.create(null);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return labels;
  for (const [address, label] of Object.entries(
    value as Record<string, unknown>
  )) {
    const shown = safeLabel(label);
    if (ADDRESS.test(address) && shown) labels[address] = shown;
  }
  return labels;
};

// The labels as last parsed, with the text they were parsed from. Every
// address on a page looks its label up, and parsing and checking the whole
// stored set each time froze the page for seconds after a large import (web
// audit BRW-04, 21 Oct 2026). Keyed on the stored text, so a change from any
// tab or any module is still seen.
let parsed: { raw: string | null; labels: Labels } | null = null;

/** The stored labels, shared: not to be changed in place. */
const lookup = (): Labels => {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return clean({});
  }
  if (parsed && parsed.raw === raw) return parsed.labels;
  let labels: Labels;
  try {
    labels = clean(raw ? JSON.parse(raw) : {});
  } catch {
    labels = clean({});
  }
  parsed = { raw, labels };
  return labels;
};

/** A copy of the stored labels, to change and write back. */
const read = (): Labels => Object.assign(Object.create(null), lookup());

const write = (labels: Labels) => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(labels));
  } catch {
    // A browser that refuses storage simply does not remember the names.
  }
};

export const getLabels = (): Labels => read();

// The addresses whose name the visitor saved. Every other name came from an
// import file and says so beside it, clash or no clash (X-6338117a26, 21 Dec
// 2026). Kept this way round so that the mark fails closed: a write that is
// lost leaves a name marked imported, never a name from a file read as the
// visitor's own. A list of the imported names, written after them, was lost
// when a large file filled the storage, and every name in it read as the
// visitor's (review of the merged fixes, 21 Dec 2026). Kept apart from the
// names, so the export file and every reader of the names stay as they were;
// parsed once per stored text, like the names (BRW-04).
const OWN_KEY = 'mvxsafe.ownLabels';
// The list of imported names the first version kept: read once, to tell which
// names stored before were the visitor's own, then removed.
const OLD_IMPORTED_KEY = 'mvxsafe.importedLabels';
let ownParsed: { raw: string; set: Set<string> } | null = null;
// The set worked out before one was stored, with the names and the old list
// it came from, when the browser refused to store it: it is not worked out and
// written again on every lookup, only when names are imported (re-review of
// the merged fixes, 21 Dec 2026).
type Seed = { names: string | null; old: string | null; set: Set<string> };
let seed: Seed | null = null;

const addressesIn = (raw: string | null): Set<string> => {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(value)) {
      return new Set(
        value.filter(
          (address): address is string =>
            typeof address === 'string' && ADDRESS.test(address)
        )
      );
    }
  } catch {
    // Unreadable: no name is the visitor's own.
  }
  return new Set();
};

/** False when the browser refused to store it. */
const writeOwn = (set: Set<string>): boolean => {
  try {
    window.localStorage.setItem(OWN_KEY, JSON.stringify([...set]));
    return true;
  } catch {
    return false;
  }
};

/**
 * The stored set, shared: not to be changed in place. Before there is one,
 * every name already stored is the visitor's own unless the old list of
 * imported names has it; that set is stored, and the old list removed.
 */
/** Stores the set worked out first, and drops the old list once it is. */
const storeSeed = (seeded: Set<string>): boolean => {
  if (!writeOwn(seeded)) return false;
  seed = null;
  try {
    window.localStorage.removeItem(OLD_IMPORTED_KEY);
  } catch {
    // Not read again once the set is stored.
  }
  return true;
};

const ownSet = (): Set<string> => {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(OWN_KEY);
  } catch {
    return new Set();
  }
  if (raw === null) {
    let names: string | null = null;
    let old: string | null = null;
    try {
      names = window.localStorage.getItem(STORAGE_KEY);
      old = window.localStorage.getItem(OLD_IMPORTED_KEY);
    } catch {
      // Read as no old list.
    }
    if (seed && seed.names === names && seed.old === old) return seed.set;
    const imported = addressesIn(old);
    const seeded = new Set(
      Object.keys(lookup()).filter((address) => !imported.has(address))
    );
    if (!storeSeed(seeded)) seed = { names, old, set: seeded };
    return seeded;
  }
  if (ownParsed && ownParsed.raw === raw) return ownParsed.set;
  const set = addressesIn(raw);
  ownParsed = { raw, set };
  return set;
};

/**
 * The stored set, or null when there is none and it cannot be stored. Names
 * from a file are stored only beside a stored set: without one, the next read
 * would take every name there for the visitor's own.
 */
const storedOwnSet = (): Set<string> | null => {
  const own = ownSet();
  try {
    if (window.localStorage.getItem(OWN_KEY) !== null) return own;
  } catch {
    return null;
  }
  // Refused before: tried once more, as names are about to be stored.
  return storeSeed(own) ? own : null;
};

/** True when the address's name came from an import file, not the visitor. */
export const isImported = (address: string): boolean =>
  getLabel(address) !== '' && !ownSet().has(address);

export const getLabel = (address: string): string => {
  const labels = lookup();
  return Object.prototype.hasOwnProperty.call(labels, address)
    ? labels[address]
    : '';
};

/** Two names a reader takes for one: case, spacing and composition aside. */
const nameKey = (name: string) =>
  name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const LABEL_LENGTH = 40;

/**
 * The name, or the name marked "(imported)", "(imported 2)" and so on: the
 * first that is not taken. `nextAttempt` remembers, per mark length and per
 * the first characters the mark is put on, the next mark worth trying: every
 * one before it is taken, and taken only grows (X-c1db54d32a).
 */
const freeName = (
  wanted: string,
  taken: Set<string>,
  nextAttempt: Map<string, number>
): string => {
  let label = wanted;
  for (let attempt = 1; taken.has(nameKey(label));) {
    const suffix = attempt === 1 ? ' (imported)' : ` (imported ${attempt})`;
    const stem = Array.from(wanted)
      .slice(0, LABEL_LENGTH - suffix.length)
      .join('')
      .trimEnd();
    const stemKey = `${suffix.length} ${nameKey(stem)}`;
    const known = nextAttempt.get(stemKey) ?? attempt;
    if (known > attempt) {
      attempt = known;
      continue;
    }
    label = `${stem}${suffix}`;
    attempt++;
    nextAttempt.set(stemKey, attempt);
  }
  return label;
};

/**
 * True when the visitor already gave this name to another address. A name
 * that came from a file and was not saved since does not count: it is the
 * one marked instead (X-3b9255b5bc).
 */
export const labelInUse = (address: string, label: string): boolean => {
  const key = nameKey(safeLabel(label));
  if (!key) return false;
  const labels = lookup();
  const own = ownSet();
  return Object.keys(labels).some(
    (other) =>
      other !== address && own.has(other) && nameKey(labels[other]) === key
  );
};

/**
 * Saves a typed name and returns it as stored: '' when it was refused. A name
 * is shown in place of its address, so one the visitor already gave another
 * address is refused, as a safe's name in use is; and one that came from a
 * file for another address is marked "(imported)" there. Without it a name
 * imported first and typed later read the same on two addresses
 * (X-3b9255b5bc, 21 Dec 2026).
 */
export const setLabel = (address: string, label: string): string => {
  if (!ADDRESS.test(address)) return '';
  const own = new Set(ownSet());
  const labels = read();
  const shown = safeLabel(label);
  if (shown) {
    if (labelInUse(address, shown)) return '';
    const key = nameKey(shown);
    const taken = new Set([...Object.values(labels), shown].map(nameKey));
    const nextAttempt = new Map<string, number>();
    for (const other of Object.keys(labels)) {
      if (other === address || nameKey(labels[other]) !== key) continue;
      labels[other] = freeName(labels[other], taken, nextAttempt);
      taken.add(nameKey(labels[other]));
    }
    labels[address] = shown;
  } else delete labels[address];
  write(labels);
  // Saved by the visitor: the name is theirs now, wherever it came from, once
  // it is stored: a name refused leaves the one before marked as it was. A
  // write of the list refused leaves it marked imported, the safe side.
  if (
    getLabel(address) === shown &&
    (shown ? !own.has(address) : own.has(address))
  ) {
    if (shown) own.add(address);
    else own.delete(address);
    writeOwn(own);
  }
  // Components read this through a hook that listens for the event below, so a
  // name typed in one place appears everywhere at once.
  window.dispatchEvent(new CustomEvent('mvxsafe:labels'));
  return shown;
};

/**
 * Adds the names of an import file. A name is shown in place of its address,
 * so a name already in use for another address, here or earlier in the file,
 * is marked "(imported)", as a safe's name is (RED-05); without it two
 * addresses read the same on the page (FIN-WEB-03, 5 Dec 2026). A name the
 * visitor gave an address is never replaced. The names of the saved safes
 * (`alsoTaken`) count as in use too, and every name added reads as imported
 * until the visitor saves it (X-6338117a26, 21 Dec 2026): only the visitor's
 * own are listed, so nothing is written for a name from a file but the name.
 *
 * The marks tried are remembered (freeName): trying them all again from the
 * first for every name made a file of n names that clash cost n * n / 2
 * tries and froze the tab (X-c1db54d32a, 21 Dec 2026).
 */
export const mergeLabels = (
  incoming: unknown,
  alsoTaken: string[] = []
): { added: number; marked: number; notStored?: number } => {
  const fresh = clean(incoming);
  const labels = read();
  // Without a stored own list no name is stored, and the import says so
  // (re-review of the merged fixes, 21 Dec 2026).
  const notStored = Object.keys(fresh).filter(
    (address) => !Object.prototype.hasOwnProperty.call(labels, address)
  ).length;
  const refused = () => ({
    added: 0,
    marked: 0,
    ...(notStored ? { notStored } : {})
  });
  const stored = storedOwnSet();
  if (!stored) return refused();
  const own = new Set(stored);
  const taken = new Set([...Object.values(labels), ...alsoTaken].map(nameKey));
  const nextAttempt = new Map<string, number>();
  let added = 0;
  let marked = 0;
  for (const [address, wanted] of Object.entries(fresh)) {
    if (Object.prototype.hasOwnProperty.call(labels, address)) continue;
    const label = freeName(wanted, taken, nextAttempt);
    if (label !== wanted) marked++;
    labels[address] = label;
    own.delete(address);
    taken.add(nameKey(label));
    added++;
  }
  // An address the visitor once named, whose name is gone, is not theirs to
  // name any more: taken off first, or nothing is stored.
  if (own.size !== stored.size && !writeOwn(own)) return refused();
  write(labels);
  window.dispatchEvent(new CustomEvent('mvxsafe:labels'));
  return { added, marked };
};

/**
 * The account's herotag, which is a name registered on chain. Read once per
 * address and kept, because it changes about never.
 */
export const readHerotag = async (address: string): Promise<string> => {
  try {
    // api() queues and caches by itself; wrapping it in cached() again held a
    // queue slot while waiting for another, which deadlocked a list of eight.
    const account = await api<{ username?: string }>(
      `/accounts/${address}?fields=username`
    );
    return safeLabel(account?.username ?? '');
  } catch {
    return '';
  }
};
