import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  FEEDBACK_MAX_URL_LENGTH,
  FEEDBACK_TRUNCATION_NOTE,
  buildIssueUrl,
  diagnosticsText,
  runFeedbackCommand,
  scrubSensitive,
  type Diagnostics,
} from '../feedbackReport';
import { getLastErrorToast, noteToastForFeedback } from '../feedbackToastLog';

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
    assert.equal(scrubSensitive('fail token=abc123 and ghp_abcdefghijklmnopqrstuvwx'), 'fail token=<redacted> and <token>');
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
});
