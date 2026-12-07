/**
 * @jest-environment node
 */
// The release watch (release-watch.yml), once a day, asks what any visitor can
// ask from outside: does https://mvxsafe.io serve exactly the newest signed
// release, do the other addresses send a visitor there, and has every
// certificate 25 days or more left. When one of them fails, an issue says so.
// Each test runs the real step with stand-ins for curl, openssl and gh, or
// reads the workflow's own text; nothing calls the network, and every folder
// made here is removed again.
import { stepEnv } from '__audit__/dec05/ops/lib/reviewStep';
import {
  BOT,
  field,
  job as jobOf,
  permissionsOf,
  posts,
  readWorkflow,
  REPO,
  RUN,
  runReport,
  runWithStandIns
} from './lib/scheduledWorkflow';

// RELEASE_WATCH=<file> runs these tests against another copy of the workflow.
const watch = readWorkflow('release-watch.yml', process.env.RELEASE_WATCH);
const job = (name: string) => jobOf(watch, name);

const VERIFY = 'mvxsafe.io serves the newest signed release';
const NAMES = 'Every name answers as it should';
const CERTIFICATES = 'Every certificate has 25 days or more left';
const REPORT = 'Open an issue, or comment on the open one';
const TITLE = 'The daily release watch fails';

// A stand-in curl: it prints, as `-w` would, the answer answers.tsv gives for
// the address (the last argument), or fails as curl does for a name that does
// not answer.
const CURL = `#!/usr/bin/env bash
printf '%s\\0' "$@" > "$CALLS/$(date +%s%N).$$"
url=\${@: -1}
answer=$(awk -F'\\t' -v u="$url" '$1 == u { print $2 }' "$HERE/answers.tsv")
if [[ -z $answer ]]; then
  echo "curl: (6) Could not resolve host" >&2
  printf '000 '
  exit 6
fi
printf '%s' "$answer"
`;

// The answers of the live names on 7 Dec 2026.
const RIGHT: Record<string, string> = {
  'https://www.mvxsafe.io/guide?step=1': '301 https://mvxsafe.io/guide?step=1',
  'http://mvxsafe.io/': '301 https://mvxsafe.io/',
  'http://www.mvxsafe.io/': '301 https://mvxsafe.io/',
  'http://devnet.mvxsafe.io/': '301 https://devnet.mvxsafe.io/',
  'https://devnet.mvxsafe.io/': '200 '
};

const names = (answers: Record<string, string>) =>
  runWithStandIns(
    watch,
    NAMES,
    { curl: CURL },
    {
      'answers.tsv': Object.entries(answers)
        .map(([url, answer]) => `${url}\t${answer}\n`)
        .join('')
    }
  );

// A stand-in openssl: `s_client` hands the name it was asked for on to
// `x509`, which prints the end date certificates.tsv gives for that name, or
// fails as openssl does when no certificate came.
const OPENSSL = `#!/usr/bin/env bash
printf '%s\\0' "$@" > "$CALLS/$(date +%s%N).$$"
case $1 in
  s_client)
    while (($#)); do [[ $1 == -servername ]] && host=$2; shift; done
    cat > /dev/null
    echo "CERTIFICATE-OF:$host"
    ;;
  x509)
    host=$(sed -n 's/^CERTIFICATE-OF://p')
    end=$(awk -F'\\t' -v h="$host" '$1 == h { print $2 }' "$HERE/certificates.tsv")
    [[ -n $end ]] || { echo 'Could not find certificate from <stdin>' >&2; exit 1; }
    echo "notAfter=$end"
    ;;
esac
`;

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const pad = (n: number) => String(n).padStart(2, '0');
// An end date `days` from now, written as openssl writes it.
const endIn = (days: number) => {
  const d = new Date(Date.now() + days * 86400000 + 3600000);
  return (
    `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ` +
    `${d.getUTCFullYear()} GMT`
  );
};

const HOSTS = ['mvxsafe.io', 'www.mvxsafe.io', 'devnet.mvxsafe.io'];

const certificates = (ends: Record<string, string>) =>
  runWithStandIns(
    watch,
    CERTIFICATES,
    { openssl: OPENSSL },
    {
      'certificates.tsv': Object.entries(ends)
        .map(([host, end]) => `${host}\t${end}\n`)
        .join('')
    }
  );

describe('the site is the signed release', () => {
  it('runs the check anyone can run, against the newest release and its own site', () => {
    expect(job('verify')).toContain(
      `      - name: ${VERIFY}\n        run: node scripts/release/verify.mjs\n`
    );
  });

  it('only reads: no credentials kept, and Node.js 22 as the releases are built', () => {
    expect(permissionsOf(job('verify'))).toEqual(['contents: read']);
    expect(job('verify')).toMatch(/^\s+persist-credentials: false$/m);
    expect(job('verify')).toMatch(/^\s+node-version: 22$/m);
  });
});

describe('every name answers as it should', () => {
  it('passes when every address answers as the live names did on 7 Dec 2026', () => {
    const { status, output, calls } = names(RIGHT);
    expect({ status, output }).toEqual({
      status: 0,
      output: expect.anything()
    });
    expect(calls.map((c) => c[c.length - 1]).sort()).toEqual(
      Object.keys(RIGHT).sort()
    );
  });

  it.each([
    [
      'www sends a visitor somewhere else',
      'https://www.mvxsafe.io/guide?step=1',
      '301 https://look-alike.example/guide?step=1'
    ],
    [
      'www drops the path a link named',
      'https://www.mvxsafe.io/guide?step=1',
      '301 https://mvxsafe.io/'
    ],
    ['http serves the site unencrypted', 'http://mvxsafe.io/', '200 '],
    [
      'http sends a visitor to http',
      'http://www.mvxsafe.io/',
      '301 http://mvxsafe.io/'
    ],
    ['devnet does not answer', 'https://devnet.mvxsafe.io/', '']
  ])('fails when %s', (_, url, answer) => {
    const answers = { ...RIGHT, [url]: answer };
    if (!answer) {
      delete answers[url];
    }
    const { status, output } = names(answers);
    expect(status).not.toBe(0);
    expect(output).toContain(`::error::${url}`);
  });

  it('checks every address even after one fails', () => {
    const { calls } = names({ ...RIGHT, 'http://mvxsafe.io/': '200 ' });
    expect(calls).toHaveLength(Object.keys(RIGHT).length);
  });

  it('checks the certificate of each https address and waits at most 20 seconds', () => {
    const { calls } = names(RIGHT);
    calls.forEach((c) => {
      expect(c).not.toContain('-k');
      expect(c).not.toContain('--insecure');
      expect(c.join(' ')).toContain('--max-time 20');
    });
  });
});

describe('every certificate has 25 days or more left', () => {
  const fine = Object.fromEntries(HOSTS.map((h) => [h, endIn(90)]));

  it('passes when each of the three names has more than 25 days', () => {
    const { status, output, calls } = certificates(fine);
    expect(status).toBe(0);
    HOSTS.forEach((h) => expect(output).toContain(`${h}: ends`));
    const asked = calls
      .filter((c) => c[0] === 's_client')
      .map((c) => c[c.indexOf('-servername') + 1]);
    expect(asked).toEqual(HOSTS);
  });

  it('fails, naming the name, when a certificate ends in less than 25 days', () => {
    const { status, output } = certificates({
      ...fine,
      'www.mvxsafe.io': endIn(10)
    });
    expect(status).toBe(1);
    expect(output).toMatch(
      /::error::www\.mvxsafe\.io: the certificate ends in (9|10) days/
    );
  });

  it('fails when no certificate can be read, and still checks the other names', () => {
    const rest = { ...fine };
    delete rest['mvxsafe.io'];
    const { status, output } = certificates(rest);
    expect(status).toBe(1);
    expect(output).toContain(
      '::error::mvxsafe.io: no certificate could be read'
    );
    expect(output).toContain('www.mvxsafe.io: ends');
    expect(output).toContain('devnet.mvxsafe.io: ends');
  });
});

describe('when the watch fails, an issue says so', () => {
  it('opens an issue that links to the failed run when none is open', () => {
    const { status, calls } = runReport(watch, REPORT, []);
    expect(status).toBe(0);
    const sent = posts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`repos/${REPO}/issues`);
    expect(field(sent[0], 'title')).toBe(TITLE);
    expect(field(sent[0], 'body')).toContain(RUN);
  });

  it('comments on the issue it opened before, instead of opening another', () => {
    const { status, calls } = runReport(watch, REPORT, [
      { number: 7, title: TITLE, user: { login: BOT } }
    ]);
    expect(status).toBe(0);
    const sent = posts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`repos/${REPO}/issues/7/comments`);
  });

  it("does not take the audit's issue, or one with its title from someone else", () => {
    const { calls } = runReport(watch, REPORT, [
      {
        number: 3,
        title: 'The daily dependency audit fails',
        user: { login: BOT }
      },
      { number: 4, title: TITLE, user: { login: 'someone' } }
    ]);
    const sent = posts(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`repos/${REPO}/issues`);
    expect(field(sent[0], 'title')).toBe(TITLE);
  });

  it('says that a red run on a release day can be the window before the publish', () => {
    const { calls } = runReport(watch, REPORT, []);
    expect(field(posts(calls)[0], 'body')).toMatch(/release day/);
  });

  it('fails, so the run shows it, when GitHub refuses the issue', () => {
    const { status, output } = runReport(watch, REPORT, [], { REFUSE: '1' });
    expect(status).not.toBe(0);
    expect(output).toContain('HTTP 403');
  });
});

describe('the workflow', () => {
  it('runs every day and can be started by hand', () => {
    expect(watch).toMatch(/^ {4}- cron: '\d+ \d+ \* \* \*'$/m);
    expect(watch).toMatch(/^ {2}workflow_dispatch:$/m);
  });

  it('reports after both checks, and only when one failed', () => {
    expect(job('report')).toMatch(/^ {4}needs: \[verify, names\]$/m);
    expect(job('report')).toMatch(/^ {4}if: failure\(\)$/m);
  });

  it('holds one write permission, to issues, in the report job', () => {
    expect(watch).toMatch(/^permissions: \{\}$/m);
    expect(permissionsOf(job('report'))).toEqual(['issues: write']);
    expect(permissionsOf(job('names'))).toEqual([]);
    const writes = watch
      .split('\n')
      .filter((l) => /:\s*write\b/.test(l) && !l.trim().startsWith('#'));
    expect(writes).toEqual(['      issues: write']);
  });

  it('checks nothing out and runs no action where it does not read the code', () => {
    expect(job('names')).not.toMatch(/^\s+(- )?uses:/m);
    expect(job('report')).not.toMatch(/^\s+(- )?uses:/m);
  });

  it("uses the run's own token and no secret", () => {
    expect(stepEnv(REPORT, watch)).toEqual({
      GH_TOKEN: '${{ github.token }}',
      GH_REPO: '${{ github.repository }}',
      RUN_URL:
        '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}'
    });
    expect(watch).not.toMatch(/secrets\./);
  });
});
