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

/** False when the browser refused to store them. */
const write = (labels: Labels): boolean => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(labels));
    return true;
  } catch {
    // A browser that refuses storage simply does not remember the names.
    return false;
  }
};

export const getLabels = (): Labels => read();

// The addresses whose name came from an import file and that the visitor has
// not saved as their own since. A name is shown in place of its address, so
// one written by whoever wrote the file says so beside it, clash or no clash
// (X-6338117a26, 21 Dec 2026). Kept apart from the names, so the export file
// and every reader of the names stay as they were; parsed once per stored
// text, like the names (BRW-04).
const IMPORTED_KEY = 'mvxsafe.importedLabels';
let importedParsed: { raw: string | null; set: Set<string> } | null = null;

/** The stored set, shared: not to be changed in place. */
const importedSet = (): Set<string> => {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(IMPORTED_KEY);
  } catch {
    return new Set();
  }
  if (importedParsed && importedParsed.raw === raw) return importedParsed.set;
  let set = new Set<string>();
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(value)) {
      set = new Set(
        value.filter(
          (address): address is string =>
            typeof address === 'string' && ADDRESS.test(address)
        )
      );
    }
  } catch {
    // Unreadable: no name is shown as imported.
  }
  importedParsed = { raw, set };
  return set;
};

/** False when the browser refused to store them. */
const writeImported = (set: Set<string>): boolean => {
  try {
    window.localStorage.setItem(IMPORTED_KEY, JSON.stringify([...set]));
    return true;
  } catch {
    // A browser that refuses storage does not remember the names either.
    return false;
  }
};

/** True when the address's name came from an import file, not the visitor. */
export const isImported = (address: string): boolean =>
  importedSet().has(address) && getLabel(address) !== '';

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
  const imported = importedSet();
  return Object.keys(labels).some(
    (other) =>
      other !== address &&
      !imported.has(other) &&
      nameKey(labels[other]) === key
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
  const labels = read();
  const shown = safeLabel(label);
  const imported = new Set(importedSet());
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
  // Saved by the visitor: the name is theirs now, wherever it came from.
  if (imported.delete(address)) writeImported(imported);
  // Components read this through a hook that listens for the event below, so a
  // name typed in one place appears everywhere at once.
  window.dispatchEvent(new CustomEvent('mvxsafe:labels'));
  return shown;
};

/** Why an import stored nothing. */
const NOT_STORED =
  'The names in that file could not be stored in this browser, which may be full, so nothing was imported.';

/**
 * Adds the names of an import file. A name is shown in place of its address,
 * so a name already in use for another address, here or earlier in the file,
 * is marked "(imported)", as a safe's name is (RED-05); without it two
 * addresses read the same on the page (FIN-WEB-03, 5 Dec 2026). A name the
 * visitor gave an address is never replaced. The names of the saved safes
 * (`alsoTaken`) count as in use too, and every name added is kept as imported
 * until the visitor saves it (X-6338117a26, 21 Dec 2026).
 *
 * The marks tried are remembered (freeName): trying them all again from the
 * first for every name made a file of n names that clash cost n * n / 2
 * tries and froze the tab (X-c1db54d32a, 21 Dec 2026).
 *
 * The marks are stored first, and the names only once they are: a file large
 * enough to fill the storage kept the names and lost the marks, so they read
 * as the visitor's own. When either cannot be stored nothing is, and this
 * throws (review of the merged fixes, 21 Dec 2026).
 */
export const mergeLabels = (
  incoming: unknown,
  alsoTaken: string[] = []
): { added: number; marked: number } => {
  const fresh = clean(incoming);
  const labels = read();
  const taken = new Set([...Object.values(labels), ...alsoTaken].map(nameKey));
  const imported = new Set(importedSet());
  const nextAttempt = new Map<string, number>();
  let added = 0;
  let marked = 0;
  for (const [address, wanted] of Object.entries(fresh)) {
    if (Object.prototype.hasOwnProperty.call(labels, address)) continue;
    const label = freeName(wanted, taken, nextAttempt);
    if (label !== wanted) marked++;
    labels[address] = label;
    imported.add(address);
    taken.add(nameKey(label));
    added++;
  }
  if (added > 0) {
    const before = importedSet();
    if (!writeImported(imported)) throw new Error(NOT_STORED);
    if (!write(labels)) {
      writeImported(before);
      throw new Error(NOT_STORED);
    }
  }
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
