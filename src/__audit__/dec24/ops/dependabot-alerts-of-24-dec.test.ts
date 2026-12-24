/**
 * @jest-environment node
 */
// The alerts left open on 23 Dec 2026, each with a fixed release:
// - domutils 3.2.2, six advisories (two high), fixed in 4.1.0. It came through
//   html-react-parser, which only the server-side entry (ssr) of
//   @stencil/react-output-target imports;
// - minimatch 10.2.5, GHSA-g3hv-75wg-m249 and GHSA-c859-jr93-m5j4, fixed in
//   11.0.8. One copy came through ts-morph, which only the code generator of
//   react-output-target imports, the other belongs to the TypeScript ESLint
//   parser;
// - uuid 8.3.2, GHSA-w5hq-g745-h8pq, fixed in 11.1.1. sdk-core calls v4() alone.
// The app uses the runtime entry of react-output-target and nothing else of it,
// so pnpm-workspace.yaml takes html-react-parser and ts-morph out of the tree
// and moves the other two to a fixed release. With them the audit gate has
// nothing left to pass over: its last exception, braces (GHSA-vfj7-8cjw-p6xm),
// was withdrawn on 23 Oct 2026.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const lockfile = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');

// Every version of the package the lockfile holds.
const held = (name: string): string[] => [
  ...new Set(
    [
      ...lockfile.matchAll(
        new RegExp(`^ {2}'?${name}@(\\d+\\.\\d+\\.\\d+)[:(']`, 'gm')
      )
    ].map((match) => match[1])
  )
];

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

describe('the alerts left open on 23 Dec 2026', () => {
  it('control: the lockfile is read, with react-output-target in it', () => {
    expect(held('@stencil/react-output-target').length).toBeGreaterThan(0);
  });

  it.each([
    'domutils',
    'htmlparser2',
    'html-dom-parser',
    'html-react-parser',
    'ts-morph',
    '@ts-morph/common'
  ])('%s is not in the tree', (name) => {
    expect(held(name)).toEqual([]);
  });

  it('no minimatch from 7.0.0 up to 11.0.7 is locked', () => {
    const versions = held('minimatch');
    expect(versions.length).toBeGreaterThan(0);
    expect(
      versions.filter((v) => atLeast(v, '7.0.0') && !atLeast(v, '11.0.8'))
    ).toEqual([]);
  });

  it('every uuid locked is 11.1.1 or later', () => {
    const versions = held('uuid');
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.filter((v) => !atLeast(v, '11.1.1'))).toEqual([]);
  });

  it('the audit gate passes over nothing', () => {
    // pnpm reads auditConfig from either file, in any YAML style, so no
    // auditConfig at all is allowed outside a comment (review of PR #79).
    const settings = workspace
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    expect(settings).toMatch(/^overrides:/m);
    expect(settings).not.toMatch(/auditConfig|ignoreGhsas|ignoreCves/);
    const pkg = readFileSync(join(root, 'package.json'), 'utf8');
    expect(pkg).not.toMatch(/auditConfig|ignoreGhsas|ignoreCves/);
  });
});

describe('what the removed packages leave behind', () => {
  it('sdk-core still makes a version 4 id with the uuid it gets', () => {
    // The one call it makes, v4({ random }), through its own copy of uuid.
    const core = realpathSync(
      join(root, 'node_modules/@multiversx/sdk-core/package.json')
    );
    const { v4 } = jest.requireActual(
      require.resolve('uuid', { paths: [dirname(core)] })
    );
    const random = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
    // The value uuid 8.3.2 gives for these bytes.
    expect(v4({ random })).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
  });
});
