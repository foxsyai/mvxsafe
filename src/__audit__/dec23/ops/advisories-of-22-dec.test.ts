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
// the two domutils advisories were passed over in auditConfig until 24 Dec 2026,
// when pnpm-workspace.yaml took html-react-parser out of the tree
// (src/__audit__/dec24/ops). The last three tests fail the day anything asks for
// the parser again (review of PR #64: another dependent in the lockfile or the
// runtime entry of react-output-target starting to import it, which would now
// break the build).
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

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

// The parser chain that brings domutils. CHAIN_IMPORT: an import of any link or of
// the server-side entry of react-output-target (review of PR #64: the app could
// also import a link itself).
const PARSER_CHAIN = [
  'domutils',
  'htmlparser2',
  'html-dom-parser',
  'html-react-parser'
];
const CHAIN_IMPORT = new RegExp(
  `['"](${PARSER_CHAIN.join('|')}|@stencil/react-output-target/ssr)(/[^'"]*)?['"]`
);

// The packages whose locked dependencies name this package (the snapshots part
// of the lockfile: a key at two spaces, its dependencies at six).
const dependents = (name: string): string[] => {
  const found = new Set<string>();
  const lines = lockfile.slice(lockfile.indexOf('\nsnapshots:')).split('\n');
  let owner = '';
  for (const line of lines) {
    const key = line.match(/^ {2}'?(@?[^@'\s]+)@/);
    if (key) {
      owner = key[1];
    } else if (line.match(/^ {6}'?([^:']+)'?: /)?.[1] === name) {
      found.add(owner);
    }
  }
  return [...found].sort();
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
    expect(ui.filter((_, i) => CHAIN_IMPORT.test(text[i]))).toEqual([]);
    // The app's own code (the proofs under __audit__ name the parser on purpose).
    const app = readdirSync(join(root, 'src'), {
      recursive: true,
      encoding: 'utf8'
    })
      .filter((file) => /\.(c|m)?(j|t)sx?$/.test(file))
      .filter((file) => !file.includes('__audit__'))
      .filter((file) =>
        CHAIN_IMPORT.test(readFileSync(join(root, 'src', file), 'utf8'))
      );
    expect(app).toEqual([]);
  });

  it("never names a link of the parser chain among the app's own dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const named = [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies'
    ].flatMap((field) => Object.keys(pkg[field] ?? {}));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((name) => PARSER_CHAIN.includes(name))).toEqual([]);
  });

  it('locks no link of the parser chain and nothing that asks for one', () => {
    // Control: a package that is there has its dependents found.
    expect(dependents('@stencil/react-output-target')).toEqual([
      '@multiversx/sdk-dapp-ui'
    ]);
    for (const link of PARSER_CHAIN) {
      expect([link, resolved(link), dependents(link)]).toEqual([link, [], []]);
    }
  });

  it('never reaches the parser or ts-morph from the runtime entry of react-output-target or a file it imports', () => {
    // pnpm puts a package's dependencies next to it; react-output-target does
    // not export its package.json, so it is found there.
    const ui = realpathSync(join(root, 'node_modules/@multiversx/sdk-dapp-ui'));
    const dist = join(dirname(ui), '..', '@stencil/react-output-target/dist');
    const seen = new Set<string>();
    const queue = [join(dist, 'runtime.js'), join(dist, 'runtime.cjs')];
    while (queue.length) {
      const file = queue.shift() as string;
      if (seen.has(file)) {
        continue;
      }
      seen.add(file);
      const text = readFileSync(file, 'utf8');
      expect([file, /html-react-parser|ts-morph|\.\/ssr/.test(text)]).toEqual([
        file,
        false
      ]);
      for (const match of text.matchAll(
        /(?:from ?|import ?\(?|require\()['"](\.{1,2}\/[^'"]+)['"]/g
      )) {
        queue.push(join(dirname(file), match[1]));
      }
    }
    // Control: the entry and its chunk were read; the parser is in the
    // server-side entry and ts-morph in the code generator's (both out of the
    // tree since 24 Dec 2026), so the pattern is the right one.
    expect(seen.size).toBeGreaterThanOrEqual(4);
    expect(readFileSync(join(dist, 'ssr.js'), 'utf8')).toMatch(
      /html-react-parser/
    );
    expect(readFileSync(join(dist, 'index.js'), 'utf8')).toMatch(/ts-morph/);
  });
});
