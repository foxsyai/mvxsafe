// The safes a visitor has added, kept in their own browser. There is no
// account and no server here: the list belongs to whoever typed it and never
// leaves their machine.

import { Address } from '@multiversx/sdk-core';
import { KnownSafe } from 'config/safes';
import { getLabels, mergeLabels, safeLabel } from './addressBook';
import { normalizeBech32 } from './legacyCalls';

const STORAGE_KEY = 'mvxsafe.savedSafes';

/** More than anyone watches; a bigger import is cut here instead of freezing the tab. */
export const MAX_SAFES = 500;

/**
 * Room for a full list of safes and some 50,000 names: a bigger file is
 * refused before it is parsed, which froze the tab (X-c1db54d32a, 21 Dec
 * 2026). In characters, and in bytes for the file picker.
 */
export const MAX_IMPORT_SIZE = 5_000_000;

/**
 * An erd1 address with a valid checksum. The old pattern accepted any 58
 * lowercase characters, so a mistyped address was added and then simply never
 * loaded (web audit WEB-04, 7 Oct 2026).
 */
export const isValidSafeAddress = (address: string) => {
  const text = normalizeBech32(address);
  return /^erd1[02-9ac-hj-np-z]{58}$/.test(text) && Address.isValid(text);
};

// A safe's name follows the rule of every other name: it travels in the export
// file too, and slipped past it with direction overrides, zero-width
// characters and lookalikes (web audit BRW-06, 21 Oct 2026).
const NAME_LENGTH = 60;
const nameOf = (value: unknown) => safeLabel(value, NAME_LENGTH) || 'Safe';

/**
 * Only what a list of safes can contain: a name and a valid address, each once.
 * Storage is the visitor's own and can hold anything (another tab, an
 * extension, a hand edit), and one null in it used to take the page down (WEB-05).
 */
const clean = (value: unknown): KnownSafe[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const safes: KnownSafe[] = [];
  for (const entry of value) {
    const address =
      typeof entry?.address === 'string' ? normalizeBech32(entry.address) : '';
    if (!isValidSafeAddress(address) || seen.has(address)) continue;
    seen.add(address);
    safes.push({ name: nameOf(entry.name), address });
  }
  return safes;
};

const nameKey = (name: string) => name.toLowerCase().replace(/\s+/g, ' ');

/**
 * A name no safe in the list has. Two cards called Treasury differ only in a few
 * characters of an address, and the copy button on the wrong one copies a
 * stranger's safe (redteam RED-05, 1 Nov 2026). The mark goes inside the length a
 * name may have, or reading the list back would cut it off again.
 */
const freeName = (
  name: string,
  list: KnownSafe[],
  mark: (attempt: number) => string
): string => {
  const taken = new Set(list.map((safe) => nameKey(safe.name)));
  if (!taken.has(nameKey(name))) return name;
  for (let attempt = 1; ; attempt++) {
    const suffix = mark(attempt);
    const candidate = `${Array.from(name)
      .slice(0, NAME_LENGTH - suffix.length)
      .join('')
      .trimEnd()}${suffix}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
};

/** True when a safe in the list already goes by this name. */
export const nameInUse = (name: string) => {
  const key = nameKey(nameOf(name));
  return getAllSafes().some((safe) => nameKey(safe.name) === key);
};

const read = (): KnownSafe[] => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? clean(JSON.parse(raw)) : [];
  } catch {
    // Private windows and blocked storage throw rather than return null.
    return [];
  }
};

const write = (safes: KnownSafe[]) => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(safes));
  } catch {
    // Nothing to do: the list simply does not persist in this browser.
  }
};

export const getSavedSafes = (): KnownSafe[] => read();

/** Every visitor starts empty and adds their own safes: this is a public tool. */
export const getAllSafes = (): KnownSafe[] => read();

export const addSafe = (safe: KnownSafe) => {
  const saved = read();
  const address = normalizeBech32(safe.address);
  if (!isValidSafeAddress(address)) return;
  if (saved.some((entry) => entry.address === address)) return;
  const name = freeName(nameOf(safe.name), saved, (attempt) =>
    attempt === 1 ? ' (2)' : ` (${attempt + 1})`
  );
  write([...saved, { name, address }]);
};

export const removeSafe = (address: string) => {
  write(read().filter((safe) => safe.address !== address));
};

export const nameFor = (address: string) =>
  getAllSafes().find((safe) => safe.address === address)?.name ?? '';

/**
 * The list as a file, so it can move to another browser or another machine.
 * Plain JSON, name and address, readable and editable by hand: there is no
 * server to keep it on and nothing here is secret.
 */
export const exportSafes = (): string =>
  JSON.stringify(
    { app: 'mvxsafe', safes: getAllSafes(), labels: getLabels() },
    null,
    2
  );

/**
 * Adds the safes in an exported file. Read once, merged in memory, written
 * once: adding them one by one re-read and re-wrote the whole list each time,
 * and 6,000 entries took 13 seconds of frozen tab (WEB-09).
 */
export const importSafes = (
  text: string
): {
  added: number;
  skipped: number;
  renamed?: number;
  named?: number;
  namesMarked?: number;
  namesNotStored?: number;
} => {
  if (text.length > MAX_IMPORT_SIZE) {
    throw new Error('That file is too large to be a list of safes.');
  }
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('That file is not JSON.');
  }
  const incoming = Array.isArray(parsed) ? parsed : parsed?.safes;
  if (!Array.isArray(incoming)) {
    throw new Error('That file holds no list of safes.');
  }

  const list = read();
  const known = new Set(list.map((safe) => safe.address));
  let added = 0;
  let skipped = 0;
  let renamed = 0;
  for (const entry of incoming) {
    const address =
      typeof entry?.address === 'string' ? normalizeBech32(entry.address) : '';
    if (
      !isValidSafeAddress(address) ||
      known.has(address) ||
      list.length >= MAX_SAFES
    ) {
      skipped++;
      continue;
    }
    known.add(address);
    const wanted = nameOf(entry?.name);
    const name = freeName(wanted, list, (attempt) =>
      attempt === 1 ? ' (imported)' : ` (imported ${attempt})`
    );
    if (name !== wanted) renamed++;
    list.push({ name, address });
    added++;
  }
  // A name already on a safe is in use too, a safe of this same file
  // included (X-6338117a26, 21 Dec 2026, and the review of the merged
  // fixes).
  const names = mergeLabels(
    parsed?.labels,
    list.map((safe) => safe.name)
  );
  if (added > 0) write(list);
  return {
    added,
    skipped,
    ...(renamed > 0 ? { renamed } : {}),
    ...(names.added > 0 ? { named: names.added } : {}),
    ...(names.marked > 0 ? { namesMarked: names.marked } : {}),
    ...(names.notStored ? { namesNotStored: names.notStored } : {})
  };
};
