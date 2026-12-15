/**
 * In-app "Report a problem" / "Send feedback".
 *
 * Builds a pre-filled GitHub issue-form URL and opens it in the browser (system browser on desktop).
 * Nothing is sent by the app: the user reviews the form on GitHub and presses Submit there.
 * Only the diagnostics listed in `Diagnostics` are included; paths and user names are scrubbed.
 */
import { openExternalHttpsUrl, isTauriRuntime } from '../api/coreClient';
import { gpuTierText } from './gpuTierInfo';
import { APP_VERSION } from '../data/catalog';
import { store } from '../state/store';
import { getLastErrorToast } from './feedbackToastLog';
import { collectRenderLines } from './renderInfo';

export const FEEDBACK_REPO_URL = 'https://github.com/tanmay-starslab/halosight';
/** GitHub rejects very long URLs (about 8 KB); stay well below. */
export const FEEDBACK_MAX_URL_LENGTH = 6000;
export const FEEDBACK_TRUNCATION_NOTE = '[diagnostics truncated, use Copy diagnostics in the Help menu]';

export type FeedbackKind = 'bug' | 'feedback';

export const FEEDBACK_KINDS: Record<FeedbackKind, { template: string; titlePrefix: string }> = {
  bug: { template: 'bug_report.yml', titlePrefix: '[Bug] ' },
  feedback: { template: 'feedback.yml', titlePrefix: '[Feedback] ' },
};

export interface Diagnostics {
  version: string;
  build?: string;
  engine: 'desktop' | 'local server' | 'browser';
  os: string;
  browser: string;
  scale: string;
  suite: string;
  objectId: string;
  view: string;
  /** 3D tier, GPU name, pixel ratio and why, as reported by the viewer (absent until a 3D view has loaded) */
  gpuTier?: string;
  lastError?: string;
  /** Render info lines (GPU strings, quality mode, decode paths); see renderInfo.ts. */
  render?: string[];
}

/** Remove home-directory paths, file URLs and drive paths so no user name or path leaves the app. */
export function scrubSensitive(text: string): string {
  return text
    .replace(/\b(?:ghp|gho|github_pat|sk|hf|xox[bap])[-_][A-Za-z0-9_-]{16,}/g, '<token>')
    .replace(/\b(token|key|secret|password|auth)=[^\s&"']+/gi, '$1=<redacted>')
    .replace(/file:\/\/\S*/gi, '<path>')
    .replace(/[A-Za-z]:\\[^\s"'<>|]*/g, '<path>')
    .replace(/\\\\[^\s"'<>|]+/g, '<path>')
    .replace(/(^|[\s"'(=:])\/(?:home|Users|root|scratch|data|tmp|var|mnt|opt|private)\/[^\s"')]*/g, '$1<path>')
    .replace(/(^|[\s"'(=:])~\/[^\s"')]*/g, '$1<path>');
}

function detectOs(ua: string): string {
  if (/Windows NT 10/.test(ua)) return 'Windows 10/11';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad/.test(ua)) return 'iOS';
  if (/Linux|X11/.test(ua)) return 'Linux';
  return 'unknown';
}

function detectBrowser(ua: string): string {
  const m =
    /(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/.exec(ua) ?? /(Safari)\/(\d+)/.exec(ua);
  if (!m) return 'unknown';
  const name = { Edg: 'Edge', OPR: 'Opera', Version: 'Safari' }[m[1]] ?? m[1];
  return `${name} ${m[2]}`;
}

function detectEngine(): Diagnostics['engine'] {
  if (isTauriRuntime()) return 'desktop';
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' ? 'local server' : 'browser';
}

export function collectDiagnostics(): Diagnostics {
  const s = store.get();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const build = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_BUILD_COMMIT;
  return {
    version: APP_VERSION,
    build: build ? build.slice(0, 12) : undefined,
    engine: detectEngine(),
    os: detectOs(ua),
    browser: detectBrowser(ua),
    scale: s.activeScale,
    suite: s.activeObject.suite,
    objectId: s.activeObject.id,
    view: `${s.layoutMode} layout, ${s.renderMode} render, ${s.uiMode} mode`,
    gpuTier: gpuTierText(),
    lastError: getLastErrorToast() ? scrubSensitive(getLastErrorToast()).slice(0, 300) : undefined,
  };
}

export function diagnosticsLines(d: Diagnostics): string[] {
  const lines = [
    `HaloSight version: ${d.version}`,
    ...(d.build ? [`Build commit: ${d.build}`] : []),
    `Engine: ${d.engine}`,
    `OS: ${d.os}`,
    `Browser: ${d.browser}`,
    `Scale: ${d.scale}`,
    `Suite: ${d.suite}`,
    `Object: ${d.objectId}`,
    `View: ${d.view}`,
    ...(d.gpuTier ? [`3D tier: ${d.gpuTier}`] : []),
    ...(d.render ?? []),
    `Last error message: ${d.lastError ?? 'none'}`,
  ];
  return lines.map((l) => scrubSensitive(l));
}

export function diagnosticsText(d: Diagnostics): string {
  return diagnosticsLines(d).join('\n');
}

/** Pre-filled issue-form URL. Field ids `version` and `diagnostics` match the .github issue forms. */
export function buildIssueUrl(kind: FeedbackKind, d: Diagnostics, repo = FEEDBACK_REPO_URL): string {
  const { template, titlePrefix } = FEEDBACK_KINDS[kind];
  const make = (diag: string) => {
    const q = new URLSearchParams({ template, title: titlePrefix, version: d.version, diagnostics: diag });
    return `${repo}/issues/new?${q.toString()}`;
  };
  const lines = diagnosticsLines(d);
  let url = make(lines.join('\n'));
  let keep = lines.length;
  while (url.length > FEEDBACK_MAX_URL_LENGTH && keep > 1) {
    keep -= 1;
    url = make([...lines.slice(0, keep), FEEDBACK_TRUNCATION_NOTE].join('\n'));
  }
  return url;
}

export async function openFeedback(kind: FeedbackKind): Promise<void> {
  const url = buildIssueUrl(kind, { ...collectDiagnostics(), render: await collectRenderLines() });
  if (isTauriRuntime()) {
    await openExternalHttpsUrl(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export type FeedbackCommand = 'report-problem' | 'send-feedback' | 'copy-diagnostics';

/** Single entry point for the Help menu and the command palette. */
export async function runFeedbackCommand(
  cmd: FeedbackCommand,
  notify: (message: string, sub?: string) => void = () => {},
  copy: (text: string) => Promise<boolean> = async (t) => {
    try {
      await navigator.clipboard.writeText(t);
      return true;
    } catch {
      return false;
    }
  },
): Promise<void> {
  if (cmd === 'copy-diagnostics') {
    const ok = await copy(diagnosticsText({ ...collectDiagnostics(), render: await collectRenderLines() }));
    notify(ok ? 'Copied diagnostics' : 'Could not copy diagnostics');
    return;
  }
  try {
    await openFeedback(cmd === 'report-problem' ? 'bug' : 'feedback');
  } catch {
    notify('Could not open the browser', 'Use Copy Diagnostics and open an issue on GitHub');
  }
}
