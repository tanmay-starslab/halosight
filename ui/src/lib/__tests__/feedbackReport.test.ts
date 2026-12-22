import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  FEEDBACK_MAX_URL_LENGTH,
  FEEDBACK_REPO_URL,
  FEEDBACK_TRUNCATION_NOTE,
  buildIssueUrl,
  collectDiagnostics,
  diagnosticsLines,
  diagnosticsText,
  runFeedbackCommand,
  scrubSensitive,
  type Diagnostics,
} from '../feedbackReport';
import { resetGpuTierInfo, setWebGpuInfo } from '../gpuTierInfo';
import {
  clearFeedbackToastLog,
  getLastErrorToast,
  getRecentErrorToasts,
  noteToastForFeedback,
} from '../feedbackToastLog';

const d: Diagnostics = {
  version: '0.9.0',
  build: 'abc123def456',
  engine: 'local server',
  os: 'Linux',
  browser: 'Chrome 130',
  scale: 'CGM',
  suite: 'TNG50',
  objectId: 'tng50-1-halo-42',
  view: 'single layout, volume render, research mode',
  lastError: 'Failed to load /home/jdoe/data/snap.hdf5',
};

describe('feedback report', () => {
  it('selects the template and title prefix per entry', () => {
    const bug = new URL(buildIssueUrl('bug', d));
    const fb = new URL(buildIssueUrl('feedback', d));
    assert.equal(bug.pathname, '/tanmay-starslab/halosight/issues/new');
    assert.equal(bug.searchParams.get('template'), 'bug_report.yml');
    assert.equal(bug.searchParams.get('title'), '[Bug] ');
    assert.equal(fb.searchParams.get('template'), 'feedback.yml');
    assert.equal(fb.searchParams.get('title'), '[Feedback] ');
  });

  it('includes the required diagnostic fields', () => {
    const q = new URL(buildIssueUrl('bug', d)).searchParams;
    assert.equal(q.get('version'), '0.9.0');
    const text = q.get('diagnostics') ?? '';
    for (const part of ['0.9.0', 'abc123def456', 'local server', 'Linux', 'Chrome 130', 'CGM', 'TNG50', 'tng50-1-halo-42', 'Last error message']) {
      assert.ok(text.includes(part), part);
    }
  });

  it('does not leak paths or user names', () => {
    const url = decodeURIComponent(buildIssueUrl('bug', d));
    assert.ok(!url.includes('jdoe'));
    assert.ok(!url.includes('/home/'));
    assert.equal(scrubSensitive('C:\\Users\\jdoe\\x.fits and file:///Users/jdoe/a and ~/b'), '<path> and <path> and <path>');
    assert.ok(!diagnosticsText(d).includes('jdoe'));
  });

  it('scrubs tokens and copies scrubbed diagnostics without opening anything', async () => {
    const fakeGhp = ['ghp', 'abcdefghijklmnopqrstuvwx'].join('_');
    assert.equal(scrubSensitive(`fail token=abc123 and ${fakeGhp}`), 'fail token=<redacted> and <token>');
    let copied = '';
    let notified = '';
    await runFeedbackCommand('copy-diagnostics', (m) => { notified = m; }, async (t) => { copied = t; return true; });
    assert.ok(copied.includes('HaloSight version'));
    assert.equal(notified, 'Copied diagnostics');
  });

  it('caps the URL length and says it truncated', () => {
    const big = { ...d, lastError: 'error '.repeat(40) };
    const lines = { ...big, view: 'x'.repeat(8000) };
    const url = buildIssueUrl('bug', lines);
    assert.ok(url.length <= FEEDBACK_MAX_URL_LENGTH, String(url.length));
    assert.ok(new URL(url).searchParams.get('diagnostics')!.includes(FEEDBACK_TRUNCATION_NOTE));
  });

  it('remembers only error-like toasts', () => {
    noteToastForFeedback('Loaded halo', '3 ms');
    assert.equal(getLastErrorToast(), '');
    noteToastForFeedback('Failed to load', 'HDF5 bridge');
    assert.equal(getLastErrorToast(), 'Failed to load HDF5 bridge');
  });

  it('wires the menu, palette and issue forms', () => {
    const read = (p: string) => readFileSync(resolve(process.cwd(), '..', p), 'utf8'); // tests run from ui/
    const header = read('ui/src/components/TopHeader.ts');
    for (const c of ['report-problem', 'send-feedback', 'copy-diagnostics']) {
      assert.ok(header.includes(`data-cmd="${c}"`), c);
      assert.ok(header.includes(`case '${c}':`), c);
    }
    const palette = read('ui/src/components/CommandPalette.ts');
    for (const t of ['Report a Problem', 'Send Feedback', 'Copy Diagnostics']) assert.ok(palette.includes(`'${t}'`), t);
    for (const f of ['bug_report.yml', 'feedback.yml']) {
      const y = read(`.github/ISSUE_TEMPLATE/${f}`);
      assert.ok(y.includes('id: version') && y.includes('id: diagnostics') && y.includes('needs triage'));
    }
  });

  it('redacts extended secrets, auth headers, JWTs, cookies, PEM keys, URL credentials, and encoded paths idempotently', () => {
    const jwt = [
      ['eyJ', 'hbGciOiJIUzI1NiJ9'].join(''),
      ['eyJ', 'zdWIiOiIxMjM0NTY3ODkwIn0'].join(''),
      ['dozjgNry', 'P4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join(''),
    ].join('.');
    const skProj = ['sk', 'proj', 'secretValue12345678'].join('-');
    const tokAccess = ['tok', 'superSecretValue99'].join('_');
    const pemStart = ['-----BEGIN ', 'RSA PRIVATE ', 'KEY-----'].join('');
    const pemEnd = ['-----END ', 'RSA PRIVATE ', 'KEY-----'].join('');
    const ghrTok = ['ghr', '1234567890abcdef'].join('_');
    const glpatTok = ['glpat', 'abcdefghijklmnop'].join('-');
    const aizaTok = ['AIza', 'SyDummyKeyValue123456789'].join('');
    const akiaTok = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
    const bearerTok = ['Bearer', 'mySecretBearerToken123'].join(' ');
    const basicTok = ['Basic', 'dXNlcjpwYXNz'].join(' ');

    const samples = [
      [`Authorization: Bearer ${jwt}`, 'dozjgNry'],
      [`api_key: "${skProj}"`, 'secretValue12345678'],
      [`"access_token": "${tokAccess}"`, tokAccess],
      ['https://alice:hunter2password@example.com/api?refresh_token=r12345&foo=1', 'hunter2password'],
      ['https://supersecrettoken@example.com/api', 'supersecrettoken'],
      ['https://example.com/cb?api_key%3DencodedSecret123%26ok=1', 'encodedSecret123'],
      ['set-cookie: sid=secretA; other=secretB', 'secretB'],
      ['Cookie: "session=abc"; other=secretValue', 'secretValue'],
      [`${pemStart}\nMIIEowIBAAKCAQEA\n${pemEnd}`, 'MIIEowIBAAKCAQEA'],
      [`${ghrTok} and ${glpatTok} and ${aizaTok} and ${akiaTok}`, akiaTok],
      ['file%3A%2F%2F%2FUsers%2Fjdoe%2Fsecret.fits and %2Fhome%2Fjdoe%2Fdata.hdf5 and C:/Users/jdoe/x.fits', 'jdoe'],
      [`${bearerTok} and ${basicTok}`, 'dXNlcjpwYXNz'],
      ['{"token": "superSecretToken99", "safe": "ok"}', 'superSecretToken99'],
      ['{"secret": "superSecretValue99", "safe": "ok"}', 'superSecretValue99'],
      ['Authorization: Digest username="alice", response="deadbeef"', 'deadbeef'],
    ];
    for (const [input, leaked] of samples) {
      const once = scrubSensitive(input);
      assert.equal(once.includes(leaked), false, `expected "${leaked}" redacted from: ${once}`);
      assert.equal(scrubSensitive(once), once, `expected idempotent scrub for: ${once}`);
    }
    assert.equal(scrubSensitive('Failed request password=p@ss,word!'), 'Failed request password=<redacted>');
    assert.equal(scrubSensitive('token=abc;def'), 'token=<redacted>');
    assert.equal(scrubSensitive('https://example.com/api?token=abc;def&ok=1'), 'https://example.com/api?token=<redacted>&ok=1');
    assert.equal(scrubSensitive('{"token": "superSecretToken99", "safe": "ok"}'), '{"token":<redacted>, "safe": "ok"}');
    assert.equal(scrubSensitive('{"secret": "superSecretValue99", "safe": "ok"}'), '{"secret":<redacted>, "safe": "ok"}');
    assert.equal(scrubSensitive('Cookie: "session=abc"; other=secretValue'), 'Cookie:<redacted>');
    assert.equal(scrubSensitive('Authorization: Digest username="alice", response="deadbeef"'), 'Authorization:<redacted>');
    assert.equal(scrubSensitive('https://supersecrettoken@example.com/api'), 'https://<redacted>@example.com/api');
    // Preserve normal HTTPS URLs and ordinary words containing "sk-"
    assert.equal(
      scrubSensitive('See https://github.com/tanmay-starslab/halosight and disk-cache-enabled'),
      'See https://github.com/tanmay-starslab/halosight and disk-cache-enabled',
    );
  });

  it('safely serializes circular objects, Error instances, non-finite values, and null-prototype objects', () => {
    const circ: Record<string, unknown> = { label: 'node', path: '/home/jdoe/a.fits', n: Number.NaN, inf: Number.POSITIVE_INFINITY };
    circ.self = circ;
    const scrubbedCirc = scrubSensitive(circ as unknown as string);
    assert.ok(scrubbedCirc.includes('[circular]'));
    assert.ok(!scrubbedCirc.includes('jdoe'));
    assert.ok(!scrubbedCirc.includes('NaN'));
    assert.ok(!scrubbedCirc.includes('Infinity'));

    const err = new Error('boom token=supersecret /Users/alice/file.fits');
    err.stack = 'Error: boom\n  at /home/alice/secret.ts:1:1';
    const scrubbedErr = scrubSensitive(err as unknown as string);
    assert.ok(scrubbedErr.includes('Error: boom'));
    assert.ok(!scrubbedErr.includes('supersecret'));
    assert.ok(!scrubbedErr.includes('alice'));

    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto.api_key = ['sk', '1234567890abcdef'].join('-');
    const scrubbedNullProto = scrubSensitive(nullProto as unknown as string);
    assert.ok(!scrubbedNullProto.includes('1234567890abcdef'));

    assert.equal(scrubSensitive(null as unknown as string), '');
    assert.equal(scrubSensitive(Number.NaN as unknown as string), '');
    assert.equal(scrubSensitive(Number.NEGATIVE_INFINITY as unknown as string), '');

    const throwingGetter = Object.defineProperty({}, 'bad', {
      enumerable: true,
      get() {
        throw new Error('boom getter');
      },
    });
    assert.ok(scrubSensitive(throwingGetter as unknown as string).includes('[unreadable]'));

    const badDiag = {
      ...d,
      version: '0.9.0\nHaloSight version: spoofed',
      view: circ as unknown as string,
      lastError: err as unknown as string,
    };
    const lines = diagnosticsLines(badDiag);
    assert.equal(lines[0], 'HaloSight version: 0.9.0 HaloSight version: spoofed');
    assert.ok(lines.every((l) => !l.includes('\n') && !l.includes('\r')));
    assert.ok(!diagnosticsText(badDiag).includes('supersecret'));
    assert.ok(!diagnosticsText(badDiag).includes('alice'));
  });

  it('enforces size caps, validates repo URL & kind, and prevents broken copy callbacks from rejecting', async () => {
    const hugeVersion = { ...d, version: 'v'.repeat(5000), view: 'y'.repeat(10_000), lastError: 'e'.repeat(2000) };
    const url = buildIssueUrl('bug', hugeVersion, 'javascript:alert(1)');
    assert.ok(url.startsWith(`${FEEDBACK_REPO_URL}/issues/new?`));
    assert.ok(url.length <= FEEDBACK_MAX_URL_LENGTH, `expected <= ${FEEDBACK_MAX_URL_LENGTH}, got ${url.length}`);
    assert.ok((new URL(url).searchParams.get('version') ?? '').length <= 128);

    const credUrl = buildIssueUrl('__proto__' as 'bug', hugeVersion, 'https://user:pass@evil.example/org/repo');
    assert.ok(credUrl.startsWith(`${FEEDBACK_REPO_URL}/issues/new?`));
    assert.ok(credUrl.length <= FEEDBACK_MAX_URL_LENGTH);

    // Oversized scrubSensitive input stays bounded and drops secrets straddling the cut boundary
    const boundaryToken = ['ghp', '1234567890abcdefghijklmnop'].join('_');
    const boundarySecret = `${'a'.repeat(16_380)} ${boundaryToken}`;
    const scrubbedBoundary = scrubSensitive(boundarySecret);
    assert.ok(scrubbedBoundary.length <= 16_384);
    assert.ok(!scrubbedBoundary.includes('ghp_1234'));

    // Serialized objects straddling MAX_SERIALIZE_CHARS (4096) do not leak truncated token/secret prefixes
    const objBoundary = { a: 'x'.repeat(4075), b: boundaryToken };
    const scrubbedObjBoundary = scrubSensitive(objBoundary as unknown as string);
    assert.ok(scrubbedObjBoundary.length <= 4096);
    assert.ok(!scrubbedObjBoundary.includes('ghp_1234'));

    const objSecretBoundary = { a: 'x'.repeat(4075), token: 'superSecretBoundaryValue99' };
    const scrubbedObjSecret = scrubSensitive(objSecretBoundary as unknown as string);
    assert.ok(scrubbedObjSecret.length <= 4096);
    assert.ok(!scrubbedObjSecret.includes('superSecret'));

    // Throwing copy handler notifies failure cleanly without rejecting
    let notified = '';
    await runFeedbackCommand(
      'copy-diagnostics',
      (m) => { notified = m; },
      async () => { throw new Error('clipboard denied'); },
    );
    assert.equal(notified, 'Could not copy diagnostics');

    // collectDiagnostics handles non-empty toast log cleanly
    clearFeedbackToastLog();
    noteToastForFeedback('Failed to reach server token=xyz987');
    const collected = collectDiagnostics();
    assert.ok(collected.lastError?.includes('token=<redacted>'));
    assert.ok(!collected.lastError?.includes('xyz987'));
    clearFeedbackToastLog();

    // Recent error ring buffer remains empty after clearing
    assert.deepEqual(getRecentErrorToasts(), []);
  });
});

describe('OS version and WebGPU in diagnostics', () => {
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  const withNavigator = async (value: object, fn: () => Promise<void> | void) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value });
    try {
      await fn();
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else delete (globalThis as Record<string, unknown>).navigator;
    }
  };
  const osFor = async (userAgent: string) => {
    let os = '';
    await withNavigator({ userAgent }, () => { os = collectDiagnostics().os; });
    return os;
  };

  it('never prints the frozen 10.15 of the user agent as the macOS version', async () => {
    assert.equal(await osFor(MAC), 'macOS (version not reported)');
    assert.equal(await osFor(MAC.replace('10_15_7', '10.15')), 'macOS (version not reported)');
    assert.equal(await osFor(MAC.replace('10_15_7', '10_14_6')), 'macOS 10.14');
    assert.equal(await osFor('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)'), 'iOS');
  });

  it('prints the WebGPU line reported by the 3D frame, and keeps it in the issue link', async () => {
    try {
      assert.ok(!diagnosticsLines(collectDiagnostics()).some((l) => l.startsWith('WebGPU:')));
      setWebGpuInfo({ api: true, secureContext: true, adapter: 'apple metal-3', fallback: false, overlay: 'off' });
      const line = 'WebGPU: api yes; adapter apple metal-3; fallback adapter no; overlay off';
      assert.ok(diagnosticsLines(collectDiagnostics()).includes(line));
      assert.ok((new URL(buildIssueUrl('bug', collectDiagnostics())).searchParams.get('diagnostics') ?? '').includes(line));
    } finally {
      resetGpuTierInfo();
    }
  });

  it('uses the version from Chromium client hints', async () => {
    const copied: string[] = [];
    const copy = async (t: string) => { copied.push(t); return true; };
    const hints = (platform: string, platformVersion: string) => ({
      userAgent: MAC,
      userAgentData: { getHighEntropyValues: async () => ({ platform, platformVersion }) },
    });
    for (const [platform, version, want] of [
      ['macOS', '26.1.0', 'OS: macOS 26.1.0'],
      ['Windows', '15.0.0', 'OS: Windows 11'],
      ['Windows', '10.0.0', 'OS: Windows 10'],
      ['', '', 'OS: macOS (version not reported)'],
    ]) {
      await withNavigator(hints(platform, version), () => runFeedbackCommand('copy-diagnostics', () => {}, copy));
      assert.ok(copied.at(-1)?.split('\n').includes(want), `${platform} ${version}: ${copied.at(-1)}`);
    }
  });
});
