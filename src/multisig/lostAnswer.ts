/**
 * The words of a request that ended without the network's answer, which is no
 * answer at all: a timeout, a dropped connection, or a 5xx from something in
 * front of the API, which may have passed the transaction on before it
 * (FIN-TXB-06, 5 Dec 2026). sdk-dapp throws the API's own message when there
 * is one, so the network's refusals come in its own words, and a 5xx as axios
 * words it or as its reason.
 */
export const LOST_ANSWER =
  /timeout|timed out|network ?error|failed to fetch|socket hang up|ECONN|status code 5\d\d|bad gateway|service unavailable|gateway time-?out|internal server error/i;
