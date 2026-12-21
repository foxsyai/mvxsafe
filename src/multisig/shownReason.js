// A reason as a person may be shown it. Plain JavaScript, like gas.js, which
// the devnet rehearsal imports and which uses it.

/** The most of a contract's words a toast's title or a refusal repeats. */
export const REASON_MAX = 200;

/**
 * A called contract chooses these words, so no control or format character
 * (U+202E turns the text after it around) and at most REASON_MAX characters,
 * whichever path they came by: a toast (F-fe2bfa5e53, 21 Dec 2026) or a trial
 * before signing (review of the merged fixes). Undefined when nothing is left.
 */
export const shownReason = (said) => {
  const clean = String(said ?? '')
    .replace(/[\p{Cc}\p{Cf}\uFFFD]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, REASON_MAX)
    .trim();
  return clean || undefined;
};
