// From lib's own modules, not its index: tests stand in for the index.
import { Address, Message, MessageComputer, UserVerifier } from 'lib/sdkCore';
import {
  getAccount,
  getAccountProvider,
  getLoginInfo,
  getStore,
  logoutAction,
  ToastManager
} from 'lib/sdkDapp/sdkDapp.helpers';

// A wallet's answer to a sign-in names the address the app then acts as, and
// sdk-dapp takes it at its word: it never checks the signature, and it puts a
// `multisig` or `impersonate` address from the answer in place of the key that
// signed (audit of 6 Nov 2026, SIN-01). So after every sign-in the app checks
// it itself: the session's address must be the key whose signature is over
// `address + login token`, the message wallets sign for native auth, or
// `address + login token + "{}"`, which is what a Ledger signs: sdk-dapp's Ledger
// login hands the device the token with "{}" appended (review of PR #25). These
// two forms, and no other, are what sdk-native-auth-server accepts.

/** How long the wallet's own logout is waited for before the session is cleared here. */
export const LOGOUT_WAIT_MS = 5000;

/** What is wrong with the sign-in this tab holds, or '' when it is proven. */
export const signInProblem = async (): Promise<string> => {
  const { address } = getAccount();
  const { tokenLogin } = getLoginInfo();
  if (!address || !tokenLogin?.loginToken || !tokenLogin.signature) {
    return 'your wallet did not prove this address';
  }
  try {
    const verifier = UserVerifier.fromAddress(new Address(address));
    const signature = Buffer.from(tokenLogin.signature, 'hex');
    for (const signedText of [
      `${address}${tokenLogin.loginToken}`,
      `${address}${tokenLogin.loginToken}{}`
    ]) {
      const message = new Message({
        address: new Address(address),
        data: Buffer.from(signedText)
      });
      const bytes = new MessageComputer().computeBytesForVerifying(message);
      if (await verifier.verify(bytes, signature)) {
        return '';
      }
    }
    return 'the sign-in signature is not this address';
  } catch {
    return 'the sign-in signature could not be read';
  }
};

/** The check under way, and for which address: run once for both callers. */
let underWay: { address: string; result: Promise<string> } | null = null;

/**
 * Called when a wallet has signed in: an unproven session is ended at once and
 * the signer is told why. The unlock panel swallows what a handler throws, so
 * this logs out itself. The panel's handler and the watch on the store below
 * both call it for one sign-in, and the check runs once for them.
 */
export const afterSignIn = async () => {
  const { address } = getAccount();
  // No session: nothing to prove, and nothing to end, unless a refusal is
  // still on its way to the signer (the session ends before it is told).
  if (!address) {
    return underWay ? underWay.result : '';
  }
  if (underWay?.address === address) {
    return underWay.result;
  }
  const result = refuseUnproven();
  underWay = { address, result };
  try {
    return await result;
  } finally {
    if (underWay?.result === result) {
      underWay = null;
    }
  }
};

const refuseUnproven = async () => {
  const problem = await signInProblem();
  if (!problem) {
    return '';
  }
  // The wallet is told, but the session ends whatever it answers: a logout that
  // fails or never returns would leave the unproven address signed in. A
  // provider not set yet throws rather than rejects.
  await Promise.race([
    Promise.resolve()
      .then(() => getAccountProvider().logout())
      .catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, LOGOUT_WAIT_MS))
  ]);
  if (getAccount().address) {
    logoutAction();
  }
  await ToastManager.getInstance()
    .createCustomToast({
      toastId: 'mvxsafe-sign-in-refused',
      title: 'Sign-in refused',
      message: `mvxsafe disconnected your wallet: ${problem}. Nothing was signed or sent.`,
      hasCloseButton: true
    })
    .catch(() => undefined);
  return problem;
};

/**
 * Every session this tab holds is checked, however it came (FIN-WEB-01, 5 Dec
 * 2026). sdk-dapp's login routine writes the session to the store, and to this
 * tab's storage, before it calls the panel's handler, and in between it waits
 * on reads that may never answer. So the store is watched, and each new
 * address is checked the moment it is there: the signed token is stored before
 * it. A session restored from storage when the page loads is checked before
 * anything is shown. Called once, after initApp.
 */
export const watchSignIn = async () => {
  let seen = getAccount().address;
  getStore().subscribe(() => {
    const { address } = getAccount();
    if (address === seen) {
      return;
    }
    seen = address;
    if (address) {
      afterSignIn().catch(() => undefined);
    }
  });
  if (seen) {
    await afterSignIn();
  }
};
