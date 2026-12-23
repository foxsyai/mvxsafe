/**
 * @jest-environment node
 */
// The four high advisories published on 22 Dec 2026 in what ships, which turned
// `pnpm audit --prod --audit-level=high` red (the gate of CI and deploy.sh):
// - axios 1.20.0, GHSA-6746-99mh-37fc, fixed in 1.21.0;
// - es-toolkit 1.44.0 through WalletConnect, GHSA-mc5p-3gj7-h877, fixed in
//   1.53.1;
// - domutils 3.2.2, GHSA-42h4-gpjh-8xhf and GHSA-67qx-9g9r-35qr, fixed only in
//   4.1.0.
// axios and es-toolkit move to a fixed release. domutils is reached only through
// the server-side entry (ssr) of @stencil/react-output-target, which pulls in
// html-react-parser; sdk-dapp-ui imports its runtime entry alone, so no domutils
// code is in the bundle. htmlparser2 10 does not accept domutils 4 (ESM only)
// and html-react-parser 5, which react-output-target asks for, stays on it. So
// the two domutils advisories are passed over in auditConfig while that holds:
// the last test fails the day sdk-dapp-ui or the app reaches the parser.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const lockfile = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');

// Every version of the package the lockfile resolves.
const resolved = (name: string): string[] => {
  const found = new Set<string>();
  const key = new RegExp(`^ {2}${name}@(\\d+\\.\\d+\\.\\d+)[:(]`, 'gm');
  for (const match of lockfile.matchAll(key)) {
    found.add(match[1]);
  }
  return [...found];
};

const atLeast = (version: string, floor: string): boolean => {
  const a = version.split('.').map(Number);
  const b = floor.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) {
      return a[i] > b[i];
    }
  }
  return true;
};

const ignored = (): string[] => {
  const at = workspace.indexOf('ignoreGhsas:');
  if (at < 0) {
    return [];
  }
  return [...workspace.slice(at).matchAll(/^\s+- (GHSA-[\w-]+)/gm)].map(
    (match) => match[1]
  );
};

// The JavaScript and TypeScript files under a folder, at any depth (sdk-dapp-ui
// ships its React wrappers as TypeScript).
const sources = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(c|m)?(j|t)sx?$/.test(file))
    .map((file) => join(folder, file));

describe('the high advisories of 22 Dec 2026 in what ships', () => {
  it('locks axios at 1.21.0 or later (GHSA-6746-99mh-37fc)', () => {
    const versions = resolved('axios');
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.filter((v) => !atLeast(v, '1.21.0'))).toEqual([]);
  });

  it('locks es-toolkit at 1.53.1 or later (GHSA-mc5p-3gj7-h877)', () => {
    const versions = resolved('es-toolkit');
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.filter((v) => !atLeast(v, '1.53.1'))).toEqual([]);
  });

  it('passes over the two domutils advisories only while a domutils before 4.1.0 is locked', () => {
    const old = resolved('domutils').filter((v) => !atLeast(v, '4.1.0'));
    const domutils = ['GHSA-42h4-gpjh-8xhf', 'GHSA-67qx-9g9r-35qr'];
    if (old.length) {
      expect(ignored()).toEqual(expect.arrayContaining(domutils));
    } else {
      expect(ignored().filter((id) => domutils.includes(id))).toEqual([]);
    }
  });

  it('never reaches the parser that brings domutils: sdk-dapp-ui imports the runtime entry of react-output-target alone', () => {
    const ui = sources(join(root, 'node_modules/@multiversx/sdk-dapp-ui/dist'));
    const text = ui.map((file) => readFileSync(file, 'utf8'));
    // Control: the runtime entry is there, so the folder is the right one.
    expect(
      text.some((t) => t.includes('@stencil/react-output-target/runtime'))
    ).toBe(true);
    const parser = /@stencil\/react-output-target\/ssr|html-react-parser/;
    expect(ui.filter((_, i) => parser.test(text[i]))).toEqual([]);
    // The app's own code (the proofs under __audit__ name the parser on purpose).
    const app = readdirSync(join(root, 'src'), {
      recursive: true,
      encoding: 'utf8'
    })
      .filter((file) => /\.(c|m)?(j|t)sx?$/.test(file))
      .filter((file) => !file.includes('__audit__'))
      .filter((file) =>
        parser.test(readFileSync(join(root, 'src', file), 'utf8'))
      );
    expect(app).toEqual([]);
  });
});
