import '../styles/modal-table-scroll-margins.css';
import '../styles/ask-chat-drawer.css';
import { uisfx } from '../utils/uisfx';
import { lockGlobalCursor, setElementCursor } from '../lib/cursorState';
import { ModalFocusTrap, resolveModalOpenerElement } from '../lib/modalFocusTrap';
import { consumeEscapeEvent, hasOpenModalOverlay } from '../lib/modalOverlayGuard';
import { renderShellGlassIcon } from '../icons/shellGlassIcons';
import { formatInlineLatexHtml } from '../utils/mathFormat';
import { copyTextToClipboard } from '../lib/kinematics';
import {
  buildAdsAbstractUrl,
  buildLodestoneUrl,
  resolveCitation,
  type LiteratureEntry,
} from '../data/literatureRegistry';

export interface AskTopIon {
  name: string;
  logN: number;
}

export interface AskStudioContext {
  scale: string;
  galaxyName: string;
  suite: string;
  redshift: number;
  bKpc: number;
  activeTab: string;
  topIons: Array<{ name: string; logN: number }>;
  sightlineId?: string | null;
  azimuthDeg?: number;
  inclinationDeg?: number;
  activeField?: string;
  renderMode?: string;
  mstar?: number;
  m200c?: number;
  r200c?: number;
  sfr?: number;
  nSightlines?: number;
  rUV?: number;
  rEUV?: number;
  rXray?: number;
  snr?: number;
  velWindow?: number;
}

export interface AskNavigateAction {
  scale?: string;
  tab?: string;
  openExplainer?: boolean;
}

export type AskToolHandler = (
  name: string,
  input: Record<string, unknown>,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export interface AskChatDrawerOptions {
  getContext: () => AskStudioContext;
  onNavigate?: (action: AskNavigateAction) => void;
  onToolCall?: AskToolHandler;
  /** Taken before the first tool call of a turn so the reply can offer a one-step Undo. */
  snapshotState?: () => AskUndoSnapshot;
  onOpenWorkspace?: () => void;
  onClose?: () => void;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}

export interface AskUndoSnapshot {
  /** True when the app state differs from the snapshot. */
  changed(): boolean;
  restore(): void;
}

/** Per-turn record of tools that ran, kept even when the turn ends in an abort or an error. */
interface AskTurnRecord {
  tools: string[];
  snapshot: AskUndoSnapshot | null;
}

interface AskReplyAction {
  label: string;
  action: AskNavigateAction;
  attr?: string;
}

interface AskReplyBlock {
  heading?: string;
  notice?: string;
  toolBadges?: string[];
  paragraphs: string[];
  points?: Array<{ label: string; detail: string }>;
  citations?: string[];
  actions?: AskReplyAction[];
  note?: string;
  undo?: AskUndoSnapshot;
}

interface ChatQuotaInfo {
  clientDailyUsed: number;
  clientDailyLimit: number;
  globalDailyUsed?: number;
  globalDailyLimit?: number;
  burstRemaining?: number;
  burstLimit?: number;
  perHourLimit?: number;
}

export type RemoteContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string };

export interface RemoteMessage {
  role: 'user' | 'assistant';
  content: string | RemoteContentBlock[];
}

type RemoteQueryOutcome =
  | { kind: 'ok'; reply: AskReplyBlock; nextHistory: RemoteMessage[] }
  | { kind: 'rate_limited'; status: number; retryAfterSec: number; detail?: string }
  | { kind: 'aborted' }
  | { kind: 'error'; reason: string; markUnavailable?: boolean }
  | { kind: 'unavailable' };

interface IonKnowledgeEntry {
  key: string;
  display: string;
  wavelength: string;
  band: 'UV' | 'EUV' | 'X-ray';
  logTpeak: number;
  ipRangeEv: string;
  regime: string;
  detectLimitLogN: number;
  observatory: string;
  physics: string;
  aliases: RegExp;
}

interface HistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

const STYLE_ELEMENT_ID = 'cgs-ask-chat-drawer-styles';
const MAX_QUESTION_CHARS = 2000;
const REMOTE_TIMEOUT_MS = 28000;
const MAX_TOOL_ROUNDS = 4;
/** Byte budget for the messages of one request; the server rejects more than 49,152 (chat.rs max_bytes). */
export const REMOTE_REQUEST_BYTES = 45_000;
/** Hard cap on a single remote JSON or SSE response body so runaway payloads cannot stall the UI. */
export const MAX_REMOTE_RESPONSE_BYTES = 512 * 1024;
/** Hard cap on a single buffered SSE event frame before dropping/aborting the stream. */
export const MAX_SSE_EVENT_BYTES = 128 * 1024;
/** Hard cap on rendered assistant message characters. */
export const MAX_ASSISTANT_MESSAGE_CHARS = 32_000;
/** Hard cap on DOM message bubbles retained in the drawer log. */
export const MAX_LOG_MESSAGES = 120;
const MAX_CONTENT_BLOCKS = 64;
const MAX_TOOL_CALLS_PER_ROUND = 16;
const MAX_MARKDOWN_LINES = 500;
const MAX_TABLE_ROWS = 200;
const MAX_TABLE_COLS = 24;
const MAX_RETRY_AFTER_SEC = 3600;
const MAX_PROBE_RESPONSE_BYTES = 64 * 1024;
const TRUNCATED_TOOL_RESULT = '{"truncated":true,"note":"older tool result removed to fit the request size limit"}';
export const MAX_COMPOSER_HEIGHT_PX = 120;
export const ASK_DRAWER_MIN_WIDTH_PX = 320;
export const ASK_DRAWER_MAX_WIDTH_PX = 720;

export function clampAskDrawerWidthPx(widthPx: number, viewportWidth = 1440): number {
  const maxAllowed = Math.max(
    ASK_DRAWER_MIN_WIDTH_PX,
    Math.min(ASK_DRAWER_MAX_WIDTH_PX, Math.round(viewportWidth * 0.72)),
  );
  if (!Number.isFinite(widthPx)) return 416;
  return Math.max(ASK_DRAWER_MIN_WIDTH_PX, Math.min(maxAllowed, Math.round(widthPx)));
}

export const ASK_STARTER_PROMPTS = [
  'Explain the current O VI profile',
  'Compare cool vs hot halo gas',
  'Check detectability at R = 18000',
] as const;

export const ASK_LOADING_PHASES = [
  'Thinking…',
  'Inspecting spectra…',
  'Synthesizing response…',
] as const;

export function computeComposerHeightPx(
  scrollHeight: number,
  maxHeight = MAX_COMPOSER_HEIGHT_PX,
): number {
  if (!Number.isFinite(scrollHeight) || scrollHeight <= 0) return 22;
  return Math.min(Math.max(22, Math.ceil(scrollHeight)), maxHeight);
}

function formatIonDisplayName(raw: string): string {
  const norm = raw.replace(/[\s_-]+/g, '').toUpperCase();
  const match = ION_CORPUS.find((entry) => entry.key.toUpperCase() === norm);
  if (match) return match.display;
  return raw.trim() || 'O VI';
}

export function buildContextStarterPrompts(ctx: AskStudioContext): [string, string, string] {
  const topIons = sortedTopIons(ctx);
  const preferredIon =
    topIons.find((ion) => normIonKey(ion.name) === 'OVI') ??
    topIons[0];
  const ionLabel = preferredIon ? formatIonDisplayName(preferredIon.name) : 'O VI';

  const scale = (ctx.scale || 'CGM').toUpperCase();
  const comparePrompt =
    scale === 'ISM'
      ? 'Compare cold vs warm ISM phases'
      : scale === 'ICM'
        ? 'Compare cool core vs hot ICM gas'
        : scale === 'IGM'
          ? 'Compare filament vs WHIM absorption'
          : 'Compare cool vs hot halo gas';

  const activeR =
    scale === 'ICM' && typeof ctx.rXray === 'number' && Number.isFinite(ctx.rXray)
      ? Math.round(ctx.rXray)
      : typeof ctx.rUV === 'number' && Number.isFinite(ctx.rUV)
        ? Math.round(ctx.rUV)
        : 18000;

  return [
    `Explain the current ${ionLabel} profile`,
    comparePrompt,
    `Check detectability at R = ${activeR}`,
  ];
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const ION_CORPUS: readonly IonKnowledgeEntry[] = [
  {
    key: 'HI',
    display: 'H I',
    wavelength: '1215.67 Å (Lyα)',
    band: 'UV',
    logTpeak: 4.1,
    ipRangeEv: '0 to 13.6 eV',
    regime: 'Cool neutral and photoionized gas',
    detectLimitLogN: 12.6,
    observatory: 'HST/COS (low z) and Keck/HIRES or VLT/UVES (high z)',
    physics:
      'H I Lyα is the most sensitive baryon tracer across the ISM, CGM, and IGM. Columns log N < 16 trace the optically thin Lyα forest, 17.2 to 19.0 trace Lyman-Limit Systems (LLS), 19.0 to 20.3 trace sub-DLAs, and log N >= 20.3 produce Lorentzian damping wings (DLAs).',
    aliases: /\b(h\s*i|hi|h1|ly-?a|lyα|lyman|1216)\b/i,
  },
  {
    key: 'MgII',
    display: 'Mg II',
    wavelength: '2796.35 / 2803.53 Å',
    band: 'UV',
    logTpeak: 4.2,
    ipRangeEv: '7.6 to 15.0 eV',
    regime: 'Cool photoionized clouds (T ~ 10^4 K)',
    detectLimitLogN: 11.8,
    observatory: 'Keck/HIRES, VLT/UVES, Magellan/MIKE',
    physics:
      'Mg II traces cool, dense, metal-enriched clouds in galactic winds, recycled fountains, and accreting streams at T ~ 10^4 K. Its strong 2796/2803 Å doublet ratio (2:1 when optically thin, approaching 1:1 when saturated) tightly constrains covering fractions and small-scale cloud clumpiness.',
    aliases: /\b(mg\s*ii|mgii|mg2|2796|2803)\b/i,
  },
  {
    key: 'SiII',
    display: 'Si II',
    wavelength: '1260.42 / 1193.29 Å',
    band: 'UV',
    logTpeak: 4.25,
    ipRangeEv: '8.2 to 16.3 eV',
    regime: 'Cool photoionized gas (T ~ 10^4 K)',
    detectLimitLogN: 12.1,
    observatory: 'HST/COS, Keck/HIRES',
    physics:
      'Si II co-exists closely with H I and Mg II in cool photoionized clouds. Multiple transitions spanning more than a dex in oscillator strength make Si II valuable for breaking saturation degeneracy and measuring metallicity alongside dust depletion.',
    aliases: /\b(si\s*ii|siii|si2|1260)\b/i,
  },
  {
    key: 'CII',
    display: 'C II',
    wavelength: '1334.53 Å',
    band: 'UV',
    logTpeak: 4.35,
    ipRangeEv: '11.3 to 24.4 eV',
    regime: 'Cool photoionized gas (T ~ 10^4 to 10^4.4 K)',
    detectLimitLogN: 13.0,
    observatory: 'HST/COS, Keck/HIRES',
    physics:
      'C II bridges neutral ISM/CGM clouds and warm ionized envelopes. Because carbon is less depleted onto dust grains than silicon or iron, C II/Si II and C II/C IV ratios diagnose dust content and ionization parameter U.',
    aliases: /\b(c\s*ii|cii|c2|1335|1334)\b/i,
  },
  {
    key: 'SiIII',
    display: 'Si III',
    wavelength: '1206.50 Å',
    band: 'UV',
    logTpeak: 4.55,
    ipRangeEv: '16.3 to 33.5 eV',
    regime: 'Cool-to-warm photoionized CGM (T ~ 10^4.2 to 10^4.7 K)',
    detectLimitLogN: 12.0,
    observatory: 'HST/COS',
    physics:
      'Si III 1206 Å has a very high oscillator strength (f = 1.63), making it one of the most frequently detected metal transitions in low-redshift HST/COS CGM surveys. Comparing Si III against Si II and Si IV anchors the photoionization parameter U.',
    aliases: /\b(si\s*iii|siiii|si3|1206)\b/i,
  },
  {
    key: 'CIII',
    display: 'C III',
    wavelength: '977.02 Å',
    band: 'UV',
    logTpeak: 4.85,
    ipRangeEv: '24.4 to 47.9 eV',
    regime: 'Warm photoionized CGM (T ~ 10^4.5 to 10^5.0 K)',
    detectLimitLogN: 12.5,
    observatory: 'HST/COS, FUSE',
    physics:
      'C III 977 Å is a strong FUV transition that often saturates in dense CGM clouds. Paired with C II and C IV, it tightly constrains cloud density nH and thermal versus photoionization balance.',
    aliases: /\b(c\s*iii|ciii|c3|977)\b/i,
  },
  {
    key: 'SiIV',
    display: 'Si IV',
    wavelength: '1393.76 / 1402.77 Å',
    band: 'UV',
    logTpeak: 4.9,
    ipRangeEv: '33.5 to 45.1 eV',
    regime: 'Intermediate-ionization CGM & mixing layers',
    detectLimitLogN: 12.5,
    observatory: 'HST/COS, Keck/HIRES',
    physics:
      'Si IV probes the interface between cool photoionized clouds and warmer halo gas. Narrow components (b < 15 km/s) point to photoionization at T ~ 10^4.2 K, whereas broader profiles track turbulent mixing layers.',
    aliases: /\b(si\s*iv|siiv|si4|1394|1403)\b/i,
  },
  {
    key: 'CIV',
    display: 'C IV',
    wavelength: '1548.20 / 1550.77 Å',
    band: 'UV',
    logTpeak: 5.05,
    ipRangeEv: '47.9 to 64.5 eV',
    regime: 'Warm-intermediate CGM (T ~ 10^4.8 to 10^5.2 K or low-nH PIE)',
    detectLimitLogN: 13.0,
    observatory: 'HST/COS, Keck/HIRES, VLT/UVES',
    physics:
      'C IV is a cornerstone tracer of chemically enriched circumgalactic gas across cosmic time. It peaks near T ~ 10^5.05 K in CIE, and is also efficiently photoionized in diffuse outer-halo gas at nH ~ 10^-4 cm^-3.',
    aliases: /\b(c\s*iv|civ|c4|1548|1551)\b/i,
  },
  {
    key: 'NV',
    display: 'N V',
    wavelength: '1238.82 / 1242.80 Å',
    band: 'UV',
    logTpeak: 5.25,
    ipRangeEv: '77.5 to 97.9 eV',
    regime: 'Warm-hot transition gas (T ~ 10^5.25 K)',
    detectLimitLogN: 13.2,
    observatory: 'HST/COS',
    physics:
      'N V bridges C IV and O VI in ionization potential (77.5 eV). Because nitrogen is less abundant than carbon and oxygen, N V is weaker than O VI but provides a critical diagnostic of non-equilibrium cooling and shocks.',
    aliases: /\b(n\s*v|nv|n5|1239|1243)\b/i,
  },
  {
    key: 'OVI',
    display: 'O VI',
    wavelength: '1031.93 / 1037.62 Å',
    band: 'UV',
    logTpeak: 5.45,
    ipRangeEv: '113.9 to 138.1 eV',
    regime: 'Warm-hot CGM corona & mixing layers (T ~ 10^5.45 K or diffuse PIE)',
    detectLimitLogN: 13.3,
    observatory: 'HST/COS (G130M/G160M), FUSE',
    physics:
      'O VI (1031.93 / 1037.62 Å) is the primary FUV tracer of warm-hot circumgalactic baryons. In CIE it peaks sharply near T ~ 2.8 × 10^5 K (log T ~ 5.45), right around the virial temperature of Milky Way-mass halos and radiative turbulent mixing layers; in very diffuse outer-halo gas (nH ~ 10^-5 to 10^-4 cm^-3), hard extragalactic UVB photons can also sustain photoionized O VI.',
    aliases: /\b(o\s*vi|ovi|o6|1032|1038)\b/i,
  },
  {
    key: 'NeVIII',
    display: 'Ne VIII',
    wavelength: '770.41 / 780.32 Å',
    band: 'EUV',
    logTpeak: 5.8,
    ipRangeEv: '207.3 to 239.1 eV',
    regime: 'Hot CGM / WHIM transition (T ~ 6 × 10^5 K)',
    detectLimitLogN: 13.5,
    observatory: 'HST/COS at z >= 0.45 (rest-frame EUV)',
    physics:
      'Ne VIII 770 Å lies in the rest-frame EUV below the Lyman limit (912 Å), so it is observed at z >= 0.45 as a redshifted analogue in HST/COS surveys (CASBaH, CUBS). Its 207 eV ionization threshold makes it far less susceptible to UV photoionization than O VI, cleanly probing T ~ 10^5.7 to 10^6.1 K virialized halo gas.',
    aliases: /\b(ne\s*viii|neviii|ne8|770|780)\b/i,
  },
  {
    key: 'MgX',
    display: 'Mg X',
    wavelength: '609.79 / 624.94 Å',
    band: 'EUV',
    logTpeak: 6.05,
    ipRangeEv: '328.0 to 367.5 eV',
    regime: 'Hot virialized CGM / group gas (T ~ 10^6.05 K)',
    detectLimitLogN: 13.7,
    observatory: 'HST/COS at z >= 0.9 or future FUV/EUV missions (HWO)',
    physics:
      'Mg X probes million-degree hot halo gas at the boundary between EUV and soft X-ray regimes, complementing Ne VIII and O VII in massive L* galaxies and galaxy groups.',
    aliases: /\b(mg\s*x|mgx|mg10|610|625)\b/i,
  },
  {
    key: 'OVII',
    display: 'O VII',
    wavelength: '21.602 Å (He-α)',
    band: 'X-ray',
    logTpeak: 6.3,
    ipRangeEv: '138.1 to 739.3 eV',
    regime: 'Hot virialized CGM, WHIM, and ICM (T ~ 10^6 to 10^6.6 K)',
    detectLimitLogN: 15.3,
    observatory: 'Chandra/LETG, XMM-Newton/RGS, Athena X-IFU, LEM, Arcus',
    physics:
      'Helium-like O VII spans a wide temperature plateau (log T ~ 5.8 to 6.6) because its closed 1s^2 shell requires 739 eV to ionize further. It holds the dominant reservoir of hot oxygen in Milky Way-mass coronae and the WHIM.',
    aliases: /\b(o\s*vii|ovii|o7|21\.6)\b/i,
  },
  {
    key: 'OVIII',
    display: 'O VIII',
    wavelength: '18.969 Å (Lyα)',
    band: 'X-ray',
    logTpeak: 6.5,
    ipRangeEv: '739.3 to 871.4 eV',
    regime: 'Hot massive CGM and galaxy groups/clusters (T ~ 10^6.3 to 10^7.0 K)',
    detectLimitLogN: 15.5,
    observatory: 'Athena X-IFU, LEM, XRISM/Resolve',
    physics:
      'Hydrogen-like O VIII traces multi-million-degree hot halo coronae and cluster outskirts. The O VIII / O VII column density ratio serves as a direct CIE thermometer across T ~ 2 to 6 × 10^6 K.',
    aliases: /\b(o\s*viii|oviii|o8|18\.97|19\.0)\b/i,
  },
  {
    key: 'NeIX',
    display: 'Ne IX',
    wavelength: '13.447 Å',
    band: 'X-ray',
    logTpeak: 6.6,
    ipRangeEv: '239.1 to 1195.8 eV',
    regime: 'Hot halo / group / cluster plasma (T ~ 10^6.4 to 10^6.9 K)',
    detectLimitLogN: 15.6,
    observatory: 'Athena X-IFU, LEM',
    physics:
      'Helium-like Ne IX tracks hot virialized gas in massive galaxies and galaxy groups alongside O VIII, offering an independent check on alpha-element abundance and temperature structure.',
    aliases: /\b(ne\s*ix|neix|ne9|13\.45)\b/i,
  },
  {
    key: 'FeXVII',
    display: 'Fe XVII',
    wavelength: '15.014 Å',
    band: 'X-ray',
    logTpeak: 6.75,
    ipRangeEv: '489.3 to 1266 eV',
    regime: 'Hot group and cluster ICM (T ~ 10^6.5 to 10^7.1 K)',
    detectLimitLogN: 15.0,
    observatory: 'Athena X-IFU, LEM, XRISM',
    physics:
      'Neon-like Fe XVII has a very large oscillator strength (f = 2.31 at 15.014 Å), making it a premier soft X-ray diagnostic of iron enrichment, AGN-driven heating, and cool-core cluster thermodynamics.',
    aliases: /\b(fe\s*xvii|fexvii|fe17|15\.01)\b/i,
  },
];

const SVG_ICONS = {
  spark:
    '<path d="M8 1.75 9.65 5.9 14 7.5 9.65 9.1 8 13.25 6.35 9.1 2 7.5 6.35 5.9z"/><path d="M12.6 2.1v2.2M11.5 3.2h2.2"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  clear: '<path d="M3 8a5 5 0 1 0 1.55-3.65"/><path d="M3 2.5v3h3"/>',
  send: '<path d="M8 12.75V3.5M3.8 7.6 8 3.4l4.2 4.2"/>',
  copy: '<rect x="5.2" y="5.2" width="7.6" height="8.2" rx="1.5"/><path d="M3.2 10.6V3.9a1.4 1.4 0 0 1 1.4-1.4h5.6"/>',
  reask: '<path d="M3.2 8a4.8 4.8 0 1 0 1.45-3.45"/><path d="M3.2 2.8v2.8H6"/>',
  undo: '<path d="M5.6 3.6 2.6 6.6l3 3"/><path d="M2.6 6.6h6.9a3.4 3.4 0 0 1 0 6.8H7"/>',
  external: '<path d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5"/><path d="M9.5 2.5h4v4"/><path d="M7.5 8.5 13.5 2.5"/>',
} as const;

function createSvgIcon(name: keyof typeof SVG_ICONS, size = 14): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.65');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = SVG_ICONS[name];
  return s;
}

function normIonKey(raw: string): string {
  return raw.replace(/[\s_-]+/g, '').toUpperCase();
}

function formatImpactDistance(ctx: AskStudioContext): string {
  const b = ctx.bKpc;
  if (!Number.isFinite(b)) return 'b = —';
  const scale = (ctx.scale || 'CGM').toUpperCase();
  if (scale === 'ISM') {
    const pc = b * 1000;
    if (pc < 1) return `b = ${(pc * 206265).toFixed(0)} AU`;
    return `b = ${pc >= 100 ? pc.toFixed(0) : pc.toFixed(1)} pc`;
  }
  if (scale === 'ICM' || scale === 'IGM') {
    if (b >= 1000) return `b = ${(b / 1000).toFixed(2)} Mpc`;
    return `b = ${b >= 100 ? b.toFixed(0) : b.toFixed(1)} kpc`;
  }
  return `b = ${b >= 100 ? b.toFixed(0) : b >= 10 ? b.toFixed(1) : b.toFixed(2)} kpc`;
}

function formatLogN(val: number): string {
  if (!Number.isFinite(val)) return '—';
  return val.toFixed(2);
}

function formatRedshift(z: number): string {
  if (!Number.isFinite(z)) return '0.0';
  return z === 0 ? '0.0' : z.toFixed(2);
}

function findContextIon(ctx: AskStudioContext, ionKey: string): AskTopIon | undefined {
  const target = normIonKey(ionKey);
  return (ctx.topIons || []).find((entry) => normIonKey(entry.name) === target);
}

function sortedTopIons(ctx: AskStudioContext): AskTopIon[] {
  return [...(ctx.topIons || [])]
    .filter((i) => i && typeof i.name === 'string' && Number.isFinite(i.logN))
    .sort((a, b) => b.logN - a.logN);
}

function classifyHiSystem(logNHI: number): string {
  if (logNHI >= 20.3) return 'Damped Lyα system (DLA, Lorentzian damping wings)';
  if (logNHI >= 19.0) return 'Sub-DLA (strong neutral self-shielded cloud)';
  if (logNHI >= 17.2) return 'Lyman-Limit System (LLS, optically thick to ionizing photons)';
  if (logNHI >= 16.0) return 'Partial Lyman-Limit System (pLLS)';
  if (logNHI >= 14.0) return 'Saturated Lyα absorber';
  return 'Optically thin Lyα forest absorber';
}

function describeImpactRegime(scale: string, bKpc: number): string {
  const s = scale.toUpperCase();
  if (s === 'ISM') {
    const pc = bKpc * 1000;
    if (pc < 10) return 'dense cloud core / star-forming pocket';
    if (pc < 100) return 'inner interstellar slab and turbulent filament network';
    return 'extended disk-halo ISM environment';
  }
  if (s === 'ICM') {
    const mpc = bKpc / 1000;
    if (mpc < 0.15) return 'cool-core cluster center (high density, short t_cool, AGN cavities)';
    if (mpc < 0.8) return 'bulk virialized ICM body';
    return 'outer cluster outskirts and accretion-shock region';
  }
  if (s === 'IGM') {
    return 'intergalactic filament, sheet, and cosmic void sightline';
  }
  if (bKpc < 35) return 'inner CGM / disk-halo interface (high density, strong outflows and recycling)';
  if (bKpc < 120) return 'mid-halo CGM (multiphase cool clouds embedded in warm-hot corona)';
  if (bKpc < 240) return 'outer CGM approaching R_200c (diffuse photoionized gas plus virialized corona)';
  return 'beyond R_200c in the CGM-to-IGM transition zone';
}

function validateTrustedApiBase(raw: string, pageOrigin?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  const isSameOrigin = Boolean(pageOrigin && pageOrigin !== 'null' && parsed.origin === pageOrigin);
  if (!isLoopback && !isSameOrigin) {
    return null;
  }
  return trimmed.replace(/\/+$/, '');
}

export function resolveConfiguredApiBase(explicit?: string): string | null {
  if (explicit !== undefined) {
    return explicit.trim().replace(/\/+$/, '');
  }
  if (typeof window === 'undefined') return null;
  const win = window as unknown as Record<string, unknown>;
  if (typeof win.__CGS_CHAT_API__ === 'string' && win.__CGS_CHAT_API__.trim()) {
    return win.__CGS_CHAT_API__.trim().replace(/\/+$/, '');
  }
  const pageOrigin = typeof window.location?.origin === 'string' ? window.location.origin : undefined;
  try {
    const params = new URLSearchParams(window.location.search);
    const qp = params.get('chatApi') || params.get('api');
    if (qp) {
      const trusted = validateTrustedApiBase(qp, pageOrigin);
      if (trusted !== null) return trusted;
    }
    const stored = window.localStorage.getItem('cgs.chatApi');
    if (stored) {
      const trusted = validateTrustedApiBase(stored, pageOrigin);
      if (trusted !== null) return trusted;
    }
  } catch {
    // ignore storage or URL parsing restrictions
  }
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    return '';
  }
  return null;
}

export function safeSerializeToolResult(value: unknown, maxChars = 7800): string {
  const safeMax = Number.isFinite(maxChars) && maxChars > 0 ? Math.trunc(maxChars) : 7800;
  // Objects on the path from the root: only these make a cycle; repeated shared objects are fine.
  const ancestors: object[] = [];
  try {
    const raw = JSON.stringify(value ?? { ok: true }, function (this: unknown, _key, val: unknown) {
      if (typeof val === 'bigint') {
        return val.toString();
      }
      if (val !== null && typeof val === 'object') {
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
        if (ancestors.includes(val)) {
          return '[Circular]';
        }
        ancestors.push(val);
      }
      return val;
    });
    if (typeof raw === 'string') {
      return raw.length <= safeMax ? raw : truncateJson(JSON.parse(raw) as unknown, safeMax);
    }
  } catch {
    // Fall through to safe fallback payload.
  }
  return JSON.stringify({ ok: false, error: 'Tool result could not be serialized' });
}

/** Shorten arrays, object key counts, and strings until the JSON fits, so the model always gets valid JSON marked truncated. */
function truncateJson(value: unknown, maxChars: number): string {
  const shrink = (v: unknown, items: number, chars: number, depth: number): unknown => {
    if (typeof v === 'string') return v.length > chars ? `${v.slice(0, chars)}…` : v;
    if (Array.isArray(v)) return v.slice(0, items).map((x) => shrink(x, items, chars, depth + 1));
    if (v !== null && typeof v === 'object') {
      if (depth > 6) return '[…]';
      return Object.fromEntries(
        Object.entries(v)
          .slice(0, items)
          .map(([k, x]) => [k, shrink(x, items, chars, depth + 1)]),
      );
    }
    return v;
  };
  const isPlainObject = value !== null && typeof value === 'object' && !Array.isArray(value);
  for (let items = 1000, chars = 4000; items >= 1; items = Math.floor(items * 0.7), chars = Math.floor(chars * 0.7)) {
    const small = shrink(value, items, chars, 0);
    const out = JSON.stringify(
      isPlainObject ? { ...(small as Record<string, unknown>), truncated: true } : { truncated: true, value: small },
    );
    if (out.length <= maxChars) return out;
  }
  const ok = isPlainObject ? (value as Record<string, unknown>).ok : undefined;
  return JSON.stringify({ ...(typeof ok === 'boolean' ? { ok } : {}), truncated: true, note: 'tool result too large to return' });
}

export type ParsedChatPayloadResult =
  | { ok: true; payload: unknown }
  | { ok: false; error: 'aborted' | 'too_large' | 'invalid_json' | 'stream_error'; detail?: string };

interface SseAccumulator {
  blocks: Array<Record<string, unknown>>;
  stopReason: string | null;
  quota?: unknown;
  usage?: unknown;
  answer?: string;
  sawValidFrame: boolean;
  errorDetail?: string;
  totalBytes: number;
  maxBytes: number;
}

function createSseAccumulator(maxBytes: number): SseAccumulator {
  return {
    blocks: [],
    stopReason: null,
    sawValidFrame: false,
    totalBytes: 0,
    maxBytes,
  };
}

function applySseFrame(acc: SseAccumulator, eventName: string, dataLines: string[]): 'ok' | 'error' {
  if (dataLines.length === 0) return 'ok';
  const rawData = dataLines.join('\n').trim();
  if (!rawData || rawData === '[DONE]') return 'ok';
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return 'ok';
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return 'ok';
  }
  const obj = parsed as Record<string, unknown>;
  const effectiveEvent = eventName || (typeof obj.type === 'string' ? obj.type : '');

  if (effectiveEvent === 'error') {
    const detail =
      typeof obj.detail === 'string'
        ? obj.detail
        : typeof obj.error === 'string'
          ? obj.error
          : obj.error && typeof obj.error === 'object' && typeof (obj.error as Record<string, unknown>).message === 'string'
            ? String((obj.error as Record<string, unknown>).message)
            : 'Stream error';
    acc.errorDetail = detail.slice(0, 400);
    return 'error';
  }

  if (effectiveEvent === 'message_start') {
    acc.sawValidFrame = true;
    return 'ok';
  }

  if (effectiveEvent === 'content_block') {
    acc.sawValidFrame = true;
    const rawBlock =
      obj.block && typeof obj.block === 'object' && !Array.isArray(obj.block)
        ? (obj.block as Record<string, unknown>)
        : typeof obj.type === 'string'
          ? obj
          : null;
    if (!rawBlock) return 'ok';
    const rawIdx = typeof obj.index === 'number' && Number.isInteger(obj.index) && obj.index >= 0 ? obj.index : acc.blocks.length;
    if (rawIdx >= MAX_CONTENT_BLOCKS) return 'ok';
    acc.blocks[rawIdx] = rawBlock;
    return 'ok';
  }

  if (effectiveEvent === 'content_block_start') {
    acc.sawValidFrame = true;
    const rawBlock =
      obj.content_block && typeof obj.content_block === 'object' && !Array.isArray(obj.content_block)
        ? (obj.content_block as Record<string, unknown>)
        : null;
    const rawIdx = typeof obj.index === 'number' && Number.isInteger(obj.index) && obj.index >= 0 ? obj.index : acc.blocks.length;
    if (rawBlock && rawIdx < MAX_CONTENT_BLOCKS) {
      acc.blocks[rawIdx] = { ...rawBlock };
    }
    return 'ok';
  }

  if (effectiveEvent === 'content_block_delta') {
    acc.sawValidFrame = true;
    const delta = obj.delta && typeof obj.delta === 'object' && !Array.isArray(obj.delta)
      ? (obj.delta as Record<string, unknown>)
      : null;
    const rawIdx = typeof obj.index === 'number' && Number.isInteger(obj.index) && obj.index >= 0 ? obj.index : 0;
    if (delta && delta.type === 'text_delta' && typeof delta.text === 'string' && rawIdx < MAX_CONTENT_BLOCKS) {
      const existing = acc.blocks[rawIdx];
      const prevText = existing && existing.type === 'text' && typeof existing.text === 'string' ? existing.text : '';
      const maxBlockChars = MAX_ASSISTANT_MESSAGE_CHARS + 1024;
      if (prevText.length >= maxBlockChars) {
        if (!existing || existing.type !== 'text' || prevText.length > maxBlockChars) {
          acc.blocks[rawIdx] = { type: 'text', text: prevText.slice(0, maxBlockChars) };
        }
      } else {
        const remaining = maxBlockChars - prevText.length;
        const appended = delta.text.length > remaining ? delta.text.slice(0, remaining) : delta.text;
        acc.blocks[rawIdx] = { type: 'text', text: prevText + appended };
      }
    }
    return 'ok';
  }

  if (effectiveEvent === 'message_stop' || effectiveEvent === 'message_delta') {
    acc.sawValidFrame = true;
    const stopCandidate =
      typeof obj.stop_reason === 'string'
        ? obj.stop_reason
        : obj.delta && typeof obj.delta === 'object' && typeof (obj.delta as Record<string, unknown>).stop_reason === 'string'
          ? String((obj.delta as Record<string, unknown>).stop_reason)
          : null;
    if (stopCandidate !== null) {
      acc.stopReason = stopCandidate;
    }
    if (obj.quota && typeof obj.quota === 'object' && !Array.isArray(obj.quota)) {
      acc.quota = obj.quota;
    }
    if (obj.usage && typeof obj.usage === 'object' && !Array.isArray(obj.usage)) {
      acc.usage = obj.usage;
    }
    if (typeof obj.answer === 'string') {
      acc.answer = obj.answer;
    }
    return 'ok';
  }

  return 'ok';
}

function finalizeSseAccumulator(acc: SseAccumulator): ParsedChatPayloadResult {
  if (acc.errorDetail && acc.blocks.filter(Boolean).length === 0 && !acc.answer) {
    return { ok: false, error: 'stream_error', detail: acc.errorDetail };
  }
  const content = acc.blocks.filter((b): b is Record<string, unknown> => Boolean(b));
  if (!acc.sawValidFrame && content.length === 0 && !acc.answer) {
    return { ok: false, error: 'invalid_json' };
  }
  return {
    ok: true,
    payload: {
      content,
      stop_reason: acc.stopReason,
      ...(acc.quota !== undefined ? { quota: acc.quota } : {}),
      ...(acc.usage !== undefined ? { usage: acc.usage } : {}),
      ...(acc.answer !== undefined ? { answer: acc.answer } : {}),
    },
  };
}

function consumeSseLines(
  state: { eventName: string; dataLines: string[]; eventBytes: number },
  acc: SseAccumulator,
  lines: string[],
  flushTrailing: boolean,
): 'ok' | 'error' | 'too_large' {
  const flushEvent = (): 'ok' | 'error' | 'too_large' => {
    const status = applySseFrame(acc, state.eventName, state.dataLines);
    state.eventName = '';
    state.dataLines = [];
    state.eventBytes = 0;
    return status;
  };

  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      const status = flushEvent();
      if (status !== 'ok') return status;
      continue;
    }
    if (line.startsWith(':')) continue;
    const colonIdx = line.indexOf(':');
    const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line;
    let value = colonIdx >= 0 ? line.slice(colonIdx + 1) : '';
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') {
      state.eventName = value.trim().slice(0, 64);
    } else if (field === 'data') {
      state.eventBytes += value.length;
      if (state.eventBytes > MAX_SSE_EVENT_BYTES) {
        return 'too_large';
      }
      state.dataLines.push(value);
    }
  }

  if (flushTrailing && (state.dataLines.length > 0 || state.eventName)) {
    return flushEvent();
  }
  return 'ok';
}

/**
 * Parses an SSE text payload (matching `crates/cgs-server/src/chat.rs` events) into the
 * same normalized object shape as a JSON `/api/chat` response. Never throws on malformed frames.
 */
export function parseSseChatPayload(
  rawSse: string,
  maxBytes = MAX_REMOTE_RESPONSE_BYTES,
): ParsedChatPayloadResult {
  const encoder = new TextEncoder();
  const safeMax = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.trunc(maxBytes) : MAX_REMOTE_RESPONSE_BYTES;
  if (encoder.encode(rawSse).byteLength > safeMax) {
    return { ok: false, error: 'too_large' };
  }
  const acc = createSseAccumulator(safeMax);
  const state = { eventName: '', dataLines: [] as string[], eventBytes: 0 };
  const lines = rawSse.replace(/\r\n?/g, '\n').split('\n');
  const status = consumeSseLines(state, acc, lines, true);
  if (status === 'too_large') return { ok: false, error: 'too_large' };
  if (status === 'error') return { ok: false, error: 'stream_error', detail: acc.errorDetail };
  return finalizeSseAccumulator(acc);
}

function safeCancelReader(reader: ReadableStreamDefaultReader<Uint8Array> | null): void {
  if (!reader) return;
  try {
    void Promise.resolve(reader.cancel()).catch(() => {});
  } catch {
    // Ignore stream cancellation failures
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (signal?.aborted) {
    return Promise.resolve({ aborted: true });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve({ aborted: true });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal?.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        resolve({ aborted: false, value });
      },
      (err) => {
        signal?.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        reject(err);
      },
    );
  });
}

function parseJsonSafe(rawText: string): ParsedChatPayloadResult {
  try {
    return { ok: true, payload: JSON.parse(rawText) };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}

/**
 * Reads a `/api/chat` (or status) HTTP response as bounded JSON or SSE stream.
 * Cancels the underlying reader on abort or oversize payload and always releases locks/listeners.
 */
export async function readChatResponsePayload(
  res: Response,
  signal?: AbortSignal,
  maxBytes = MAX_REMOTE_RESPONSE_BYTES,
): Promise<ParsedChatPayloadResult> {
  if (signal?.aborted) {
    return { ok: false, error: 'aborted' };
  }
  const safeMax = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.trunc(maxBytes) : MAX_REMOTE_RESPONSE_BYTES;
  const contentLengthRaw = res.headers?.get?.('content-length');
  if (contentLengthRaw) {
    const contentLength = Number.parseInt(contentLengthRaw, 10);
    if (Number.isFinite(contentLength) && contentLength > safeMax) {
      try {
        void Promise.resolve(res.body?.cancel?.()).catch(() => {});
      } catch {
        // Ignore cancel failures
      }
      return { ok: false, error: 'too_large' };
    }
  }

  const contentType = (res.headers?.get?.('content-type') ?? '').toLowerCase();
  const isSse = contentType.includes('text/event-stream');

  if (res.body && typeof res.body.getReader === 'function') {
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const onAbort = () => safeCancelReader(reader);
    try {
      reader = res.body.getReader();
      signal?.addEventListener('abort', onAbort, { once: true });
      const decoder = new TextDecoder('utf-8', { fatal: false });
      let totalBytes = 0;

      if (isSse) {
        const acc = createSseAccumulator(safeMax);
        const state = { eventName: '', dataLines: [] as string[], eventBytes: 0 };
        let carry = '';
        while (true) {
          const step = await raceWithAbort(reader.read(), signal);
          if (step.aborted) {
            safeCancelReader(reader);
            return { ok: false, error: 'aborted' };
          }
          const { done, value } = step.value;
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > safeMax) {
              safeCancelReader(reader);
              return { ok: false, error: 'too_large' };
            }
            carry += decoder.decode(value, { stream: true });
            // Keep a trailing CR in carry so a CRLF split across chunks never creates a spurious blank line.
            const normalized = carry.replace(/\r\n/g, '\n').replace(/\r(?!$)/g, '\n');
            const parts = normalized.split('\n');
            carry = parts.pop() ?? '';
            if (carry.length > MAX_SSE_EVENT_BYTES) {
              safeCancelReader(reader);
              return { ok: false, error: 'too_large' };
            }
            const status = consumeSseLines(state, acc, parts, false);
            if (status === 'too_large') {
              safeCancelReader(reader);
              return { ok: false, error: 'too_large' };
            }
            if (status === 'error') {
              safeCancelReader(reader);
              return { ok: false, error: 'stream_error', detail: acc.errorDetail };
            }
          }
        }
        carry += decoder.decode();
        const tailLines = carry ? carry.replace(/\r\n?/g, '\n').split('\n') : [];
        const tailStatus = consumeSseLines(state, acc, tailLines, true);
        if (tailStatus === 'too_large') return { ok: false, error: 'too_large' };
        if (tailStatus === 'error') return { ok: false, error: 'stream_error', detail: acc.errorDetail };
        return finalizeSseAccumulator(acc);
      }

      const chunks: string[] = [];
      while (true) {
        const step = await raceWithAbort(reader.read(), signal);
        if (step.aborted) {
          safeCancelReader(reader);
          return { ok: false, error: 'aborted' };
        }
        const { done, value } = step.value;
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > safeMax) {
            safeCancelReader(reader);
            return { ok: false, error: 'too_large' };
          }
          chunks.push(decoder.decode(value, { stream: true }));
        }
      }
      chunks.push(decoder.decode());
      return parseJsonSafe(chunks.join(''));
    } catch {
      if (signal?.aborted) {
        safeCancelReader(reader);
        return { ok: false, error: 'aborted' };
      }
      return { ok: false, error: 'invalid_json' };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      try {
        reader?.releaseLock();
      } catch {
        // Ignore release errors after cancel/error
      }
    }
  }

  if (typeof res.text === 'function') {
    try {
      const step = await raceWithAbort(res.text(), signal);
      if (step.aborted) return { ok: false, error: 'aborted' };
      const rawText = step.value;
      if (new TextEncoder().encode(rawText).byteLength > safeMax) {
        return { ok: false, error: 'too_large' };
      }
      return isSse ? parseSseChatPayload(rawText, safeMax) : parseJsonSafe(rawText);
    } catch {
      return signal?.aborted ? { ok: false, error: 'aborted' } : { ok: false, error: 'invalid_json' };
    }
  }

  if (typeof res.json === 'function') {
    try {
      const step = await raceWithAbort(res.json(), signal);
      if (step.aborted) return { ok: false, error: 'aborted' };
      return { ok: true, payload: step.value };
    } catch {
      return signal?.aborted ? { ok: false, error: 'aborted' } : { ok: false, error: 'invalid_json' };
    }
  }

  return { ok: false, error: 'invalid_json' };
}

function utf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function isPlainUserTurn(m: RemoteMessage): boolean {
  return m.role === 'user' && !(Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'));
}

/**
 * Fit the messages of one request into `maxBytes` (UTF-8 JSON, as the server measures them): drop the
 * oldest whole turns first, then replace tool results with a stub, oldest first. Tool use and result
 * pairs and the final user message stay intact, so the server's pairing checks still pass.
 */
export function fitRemoteMessages(messages: RemoteMessage[], maxBytes = REMOTE_REQUEST_BYTES): RemoteMessage[] {
  let out = messages;
  while (utf8Bytes(out) > maxBytes) {
    const next = out.findIndex((m, i) => i > 0 && isPlainUserTurn(m));
    if (next < 0) break;
    out = out.slice(next);
  }
  if (utf8Bytes(out) <= maxBytes) return out;
  out = out.map((m) => ({ ...m, content: Array.isArray(m.content) ? m.content.map((b) => ({ ...b })) : m.content }));
  for (const m of out) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type !== 'tool_result' || b.content === TRUNCATED_TOOL_RESULT) continue;
      b.content = TRUNCATED_TOOL_RESULT;
      if (utf8Bytes(out) <= maxBytes) return out;
    }
  }
  return out;
}

/** The server's 422 for a request over its message count or byte limit (chat.rs validate_messages). */
export function isRemoteSizeError(status: number, detail: string): boolean {
  return status === 422 && /^(messages exceed \d+ bytes|at most \d+ messages)$/.test(detail.trim());
}

export function splitMarkdownBlocks(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: string[] = [];
  let buf: string[] = [];
  let inFence = false;

  const flush = () => {
    const joined = buf.join('\n').trim();
    if (joined) {
      blocks.push(joined);
    }
    buf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inFence && /^```[^`]*$/.test(trimmed)) {
      inFence = true;
      buf.push(line);
      continue;
    }
    if (inFence && /^```\s*$/.test(trimmed)) {
      inFence = false;
      buf.push(line);
      continue;
    }
    if (!inFence && trimmed === '') {
      flush();
    } else {
      buf.push(line);
    }
  }
  flush();
  return blocks;
}

function appendInlineFormatted(target: HTMLElement, text: string): void {
  // formatInlineLatexHtml escapes all HTML first (XSS-safe), preserves `code`, renders **bold**, $...$ LaTeX, and astro math.
  target.innerHTML = formatInlineLatexHtml(text);
}

const isPipeRow = (s: string): boolean => /^\|.*\|$/.test(s);
const isTableSeparator = (s: string): boolean => /^\|(\s*:?-+:?\s*\|)+$/.test(s);

function splitTableCells(row: string): string[] {
  return row
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));
}

function buildMarkdownTable(header: string[], rows: string[][]): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'ask-msg-table-wrap';
  const table = document.createElement('table');
  table.className = 'ask-msg-table';
  const addRow = (parent: HTMLElement, cells: string[], tag: 'th' | 'td') => {
    const tr = document.createElement('tr');
    for (const cell of cells.slice(0, MAX_TABLE_COLS)) {
      const el = document.createElement(tag);
      appendInlineFormatted(el, cell);
      tr.appendChild(el);
    }
    parent.appendChild(tr);
  };
  const thead = document.createElement('thead');
  addRow(thead, header, 'th');
  const tbody = document.createElement('tbody');
  for (const r of rows.slice(0, MAX_TABLE_ROWS)) addRow(tbody, r, 'td');
  table.appendChild(thead);
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

export function appendMarkdownParagraph(container: HTMLElement, block: string): void {
  const allLines = block.replace(/\r\n?/g, '\n').split('\n');
  const truncatedLines = allLines.length > MAX_MARKDOWN_LINES;
  const rawLines = truncatedLines ? allLines.slice(0, MAX_MARKDOWN_LINES) : allLines;
  if (rawLines.every((l) => l.trim() === '')) return;

  let curList: HTMLUListElement | HTMLOListElement | null = null;
  let curListKind: 'ul' | 'ol' | null = null;
  let paraBuf: string[] = [];
  let inFence = false;
  let fenceLang = '';
  let fenceLines: string[] = [];

  const flushPara = () => {
    if (paraBuf.length === 0) return;
    const p = document.createElement('p');
    p.className = 'ask-msg-p';
    appendInlineFormatted(p, paraBuf.join(' '));
    container.appendChild(p);
    paraBuf = [];
  };

  const flushList = () => {
    if (curList) {
      container.appendChild(curList);
      curList = null;
      curListKind = null;
    }
  };

  const flushFence = () => {
    const pre = document.createElement('pre');
    pre.className = 'ask-msg-pre';
    const code = document.createElement('code');
    code.className = 'ask-msg-code-block';
    if (fenceLang) {
      code.setAttribute('data-lang', fenceLang);
    }
    code.textContent = fenceLines.join('\n');
    pre.appendChild(code);
    container.appendChild(pre);
    inFence = false;
    fenceLang = '';
    fenceLines = [];
  };

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();
    if (!inFence) {
      const openFenceMatch = trimmed.match(/^```([^`]*)$/);
      if (openFenceMatch) {
        flushPara();
        flushList();
        inFence = true;
        const rawLang = (openFenceMatch[1] ?? '').trim().split(/\s+/)[0] ?? '';
        fenceLang = rawLang.replace(/[^a-zA-Z0-9_+-]/g, '');
        fenceLines = [];
        continue;
      }
    } else if (/^```\s*$/.test(trimmed)) {
      flushFence();
      continue;
    }

    if (inFence) {
      fenceLines.push(rawLine);
      continue;
    }

    if (!trimmed) {
      flushPara();
      flushList();
      continue;
    }

    // A pipe row is a table only when a |---| separator follows, so prose like |b| < 30 stays text.
    if (isPipeRow(trimmed) && isTableSeparator(rawLines[i + 1]?.trim() ?? '')) {
      flushPara();
      flushList();
      const rows: string[][] = [];
      for (i += 2; i < rawLines.length && isPipeRow(rawLines[i].trim()); i++) {
        rows.push(splitTableCells(rawLines[i].trim()));
      }
      i -= 1;
      container.appendChild(buildMarkdownTable(splitTableCells(trimmed), rows));
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+?)(?:\s+#+)?$/);
    if (headingMatch) {
      flushPara();
      flushList();
      const p = document.createElement('p');
      p.className = 'ask-msg-p ask-msg-h';
      const strong = document.createElement('strong');
      appendInlineFormatted(strong, headingMatch[1]);
      p.appendChild(strong);
      container.appendChild(p);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
    const olMatch = trimmed.match(/^(\d+)[.)]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (curListKind !== 'ul') {
        flushList();
        curList = document.createElement('ul');
        curList.className = 'ask-msg-list';
        curListKind = 'ul';
      }
      const li = document.createElement('li');
      appendInlineFormatted(li, ulMatch[1]);
      curList!.appendChild(li);
    } else if (olMatch) {
      flushPara();
      if (curListKind !== 'ol') {
        flushList();
        curList = document.createElement('ol');
        curList.className = 'ask-msg-list';
        curListKind = 'ol';
        const start = Number.parseInt(olMatch[1], 10);
        if (start !== 1) (curList as HTMLOListElement).start = start;
      }
      const li = document.createElement('li');
      appendInlineFormatted(li, olMatch[2]);
      curList!.appendChild(li);
    } else {
      flushList();
      paraBuf.push(trimmed);
    }
  }
  if (inFence) {
    flushFence();
  }
  flushPara();
  flushList();
  if (truncatedLines) {
    const note = document.createElement('p');
    note.className = 'ask-msg-note';
    note.textContent = '[Output truncated at display limit]';
    container.appendChild(note);
  }
}

function clipText(value: string, maxLen: number): string {
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

function buildContextSnapshotPrefix(ctx: AskStudioContext): string {
  const parts: string[] = [
    `scale=${clipText(ctx.scale, 24)}`,
    `g=${clipText(ctx.galaxyName, 120)}`,
    `suite=${clipText(ctx.suite, 64)}`,
    `z=${formatRedshift(ctx.redshift)}`,
    `b=${Number.isFinite(ctx.bKpc) ? ctx.bKpc.toFixed(1) : '0'}kpc`,
  ];
  if (ctx.sightlineId) {
    parts.push(`s=${clipText(String(ctx.sightlineId), 120)}`);
  }
  if (typeof ctx.azimuthDeg === 'number' && Number.isFinite(ctx.azimuthDeg)) {
    parts.push(`az=${Math.round(ctx.azimuthDeg)}deg`);
  }
  parts.push(`tab=${clipText(ctx.activeTab, 32)}`);
  if (ctx.activeField) {
    parts.push(`field=${clipText(String(ctx.activeField), 40)}`);
  }
  if (ctx.renderMode) {
    parts.push(`mode=${clipText(String(ctx.renderMode), 40)}`);
  }
  if (typeof ctx.mstar === 'number' && Number.isFinite(ctx.mstar)) {
    parts.push(`logMstar=${ctx.mstar.toFixed(2)}`);
  }
  if (typeof ctx.r200c === 'number' && Number.isFinite(ctx.r200c)) {
    parts.push(`R200c=${Math.round(ctx.r200c)}kpc`);
  }
  if (
    typeof ctx.rUV === 'number' &&
    typeof ctx.rEUV === 'number' &&
    typeof ctx.rXray === 'number'
  ) {
    parts.push(`R=${Math.round(ctx.rUV)}/${Math.round(ctx.rEUV)}/${Math.round(ctx.rXray)}`);
  }
  if (typeof ctx.snr === 'number' && Number.isFinite(ctx.snr)) {
    parts.push(`snr=${Math.round(ctx.snr)}`);
  }
  const ionsSummary = sortedTopIons(ctx)
    .slice(0, 6)
    .map((i) => `${i.name}=${formatLogN(i.logN)}`)
    .join(',');
  if (ionsSummary) {
    parts.push(`topIons=${ionsSummary}`);
  }
  return `[page ${parts.join(' ')}]`;
}

function describeToolAction(name: string, input: Record<string, unknown>): string {
  const safeName = clipText(String(name ?? ''), 60);
  switch (safeName) {
    case 'show_3d': {
      const species = typeof input.species === 'string' ? clipText(input.species, 40) : null;
      const preset = typeof input.preset === 'string' ? clipText(input.preset, 40) : null;
      const bits = ['3D View', species, preset].filter(Boolean);
      return bits.join(' ');
    }
    case 'set_view': {
      const tab = typeof input.tab === 'string' ? clipText(input.tab, 40) : 'spectra';
      return `Switched view to ${tab}`;
    }
    case 'select_galaxy': {
      return `Selected ${clipText(String(input.id ?? 'target'), 80)}`;
    }
    case 'select_sightline': {
      return `Loaded sightline ${clipText(String(input.id ?? ''), 80)}`.trim();
    }
    case 'search_sightlines': {
      const q = input.query && typeof input.query === 'object' ? (input.query as Record<string, unknown>) : undefined;
      const ion = typeof q?.ion === 'string' ? clipText(q.ion, 24) : 'sightlines';
      return `Searched ${ion} sightlines`;
    }
    case 'set_instrument':
      return 'Updated spectrograph';
    case 'list_galaxies':
      return 'Queried galaxy catalog';
    case 'request_sightline':
      return 'Updated sightline geometry';
    case 'get_page_state':
      return 'Read live studio state';
    case 'open_lab': {
      const lab = typeof input.lab === 'string' ? clipText(input.lab, 60) : '';
      const labLabels: Record<string, string> = {
        disk_ism: 'Disk & ISM HI/H2 Lab',
        multi_messenger: 'Multi-Messenger X-ray/SZ/FRB Lab',
        morph_env: 'Morphology & Cosmic Web Lab',
        ifu: '3D FITS IFU Viewer',
        shocks_cavities: 'Shocks & AGN Cavities Lab',
        radio: 'Radio / HI 21cm Observatory',
        timeseries: 'Time-Series Evolution',
        composer: 'Publication Figure Composer',
        lensing: 'Gravitational Lensing & Infall Lab',
        voigt_lab: 'Interactive Voigt Lab',
        jwst_alma: 'JWST/ALMA Nebular & SED Observatory',
        multisim_compare: 'Multi-Simulation Comparator',
        remote_compute: 'Remote SSH / HPC Compute',
        vo_interop: 'Virtual Observatory (VOTable & SAMP)',
        settings: 'Studio Settings',
        scaling_explorer: 'Catalog Scaling Explorer',
        merger_history: 'Merger History & SMBH Timeline',
      };
      const label = Object.hasOwn(labLabels, lab)
        ? labLabels[lab]
        : lab.replace(/_/g, ' ') || 'Studio Lab';
      return `Opened ${label}`;
    }
    default:
      return safeName.replace(/_/g, ' ') || 'tool';
  }
}

function trimRemoteHistory(messages: RemoteMessage[], maxEntries = 14): RemoteMessage[] {
  if (messages.length <= maxEntries) return messages;
  let start = messages.length - maxEntries;
  while (start < messages.length) {
    const m = messages[start];
    if (m.role === 'user') {
      const isToolResult =
        Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result');
      if (!isToolResult) {
        return messages.slice(start);
      }
    }
    start += 1;
  }
  return [];
}

function ensureAskDrawerStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .ask-drawer {
      position: fixed;
      top: 52px;
      right: 10px;
      bottom: 38px;
      width: min(424px, calc(100vw - 20px));
      z-index: 80;
      display: flex;
      flex-direction: column;
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      border-radius: 16px;
      box-shadow: var(--shadow-modal), var(--glass-specular);
      color: var(--text-primary);
      font-family: var(--font-sans);
      font-size: 13.5px;
      line-height: 1.5;
      overflow: hidden;
      outline: none;
      user-select: text;
    }

    .ask-drawer.open {
      animation: ask-drawer-in 210ms var(--ease-flow) both;
    }

    .ask-drawer-resize-handle {
      position: absolute;
      top: 0;
      bottom: 0;
      left: 0;
      width: 8px;
      z-index: 4;
      touch-action: none;
      user-select: none;
      background: transparent;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background-color 140ms ease;
    }

    .ask-drawer-resize-handle::after {
      content: '';
      width: 2px;
      height: 36px;
      border-radius: 999px;
      background: var(--border-strong);
      opacity: 0;
      transition: opacity 140ms ease, height 140ms ease, background-color 140ms ease;
    }

    .ask-drawer-resize-handle:hover,
    .ask-drawer-resize-handle.is-resizing {
      background: color-mix(in srgb, var(--accent-soft) 50%, transparent);
    }

    .ask-drawer-resize-handle:hover::after,
    .ask-drawer-resize-handle.is-resizing::after {
      opacity: 1;
      height: 52px;
      background: var(--accent-text);
    }

    .ask-drawer-resize-handle:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: -2px;
    }

    .ask-drawer-resize-handle:focus-visible::after {
      opacity: 1;
    }

    @keyframes ask-drawer-in {
      from {
        opacity: 0;
        transform: translateX(18px) scale(0.985);
      }
      to {
        opacity: 1;
        transform: translateX(0) scale(1);
      }
    }

    .ask-drawer-header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px 12px 10px 14px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      user-select: none;
    }

    .ask-drawer-badge-icon {
      width: 24px;
      height: 24px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .ask-drawer-title-group {
      flex: 1;
      min-width: 0;
    }

    .ask-drawer-title {
      margin: 0;
      font-size: 14.5px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      line-height: 1.25;
    }

    .ask-drawer-subtitle {
      margin: 1px 0 0;
      font-size: 11.5px;
      color: var(--text-muted);
      line-height: 1.25;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .ask-mode-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--text-muted);
      flex-shrink: 0;
    }

    .ask-mode-dot.is-remote {
      background: var(--emerald);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--emerald) 24%, transparent);
    }

    .ask-mode-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-weight: 500;
      color: var(--text-secondary);
    }

    .ask-mode-pill.is-remote {
      color: var(--text-primary);
    }

    /* Plain subtitle text, not a count badge (owner rule: no count badges). */
    .ask-quota-pill {
      color: var(--text-secondary);
      font-size: 10.5px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      line-height: 1.35;
      white-space: nowrap;
    }

    .ask-header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .ask-hdr-btn {
      height: 28px;
      min-width: 28px;
      padding: 0 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface-2) 64%, transparent);
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 500;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      cursor: pointer;
      box-shadow: var(--glass-specular);
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    .ask-hdr-btn.is-icon-only {
      padding: 0;
      width: 28px;
    }

    .ask-hdr-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      border-color: var(--border-strong);
      color: var(--text-primary);
    }

    .ask-hdr-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }

    .ask-hdr-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .ask-context-banner {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px 8px;
      padding: 7px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 58%, transparent);
      font-size: 11.5px;
      color: var(--text-secondary);
      flex-shrink: 0;
      user-select: none;
    }

    [data-theme='light'] .ask-context-banner {
      background: color-mix(in srgb, var(--bg-canvas) 68%, #ffffff);
    }

    .ask-ctx-kicker {
      font-weight: 600;
      color: var(--text-muted);
      letter-spacing: 0.01em;
    }

    .ask-ctx-scale {
      padding: 1px 6px;
      border-radius: 5px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      font-weight: 600;
      font-size: 11px;
      letter-spacing: 0.02em;
    }

    .ask-ctx-item {
      color: var(--text-primary);
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 170px;
    }

    .ask-ctx-metric {
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .ask-ctx-sep {
      width: 1px;
      height: 11px;
      background: var(--border-strong);
      flex-shrink: 0;
    }

    .ask-log {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      scroll-behavior: smooth;
    }

    .ask-log button,
    .ask-log a,
    .ask-log [tabindex] {
      scroll-margin-top: 14px;
      scroll-margin-bottom: 14px;
    }

    .ask-empty {
      margin: auto 0;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 6px 2px;
    }

    .ask-empty-lead {
      margin: 0;
      font-size: 13px;
      color: var(--text-secondary);
      line-height: 1.5;
    }

    .ask-empty-heading {
      margin: 4px 0 0;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-muted);
    }

    .ask-chips {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .ask-chip {
      width: 100%;
      text-align: left;
      padding: 9px 12px;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 64%, transparent);
      color: var(--text-primary);
      font-size: 13px;
      font-weight: 500;
      line-height: 1.35;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      cursor: pointer;
      box-shadow: var(--glass-specular);
      transition: background-color 140ms ease, border-color 140ms ease, transform 140ms var(--ease-flow);
    }

    [data-theme='light'] .ask-chip {
      background: color-mix(in srgb, var(--bg-canvas) 45%, #ffffff);
    }

    .ask-chip:hover:not(:disabled) {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      transform: translateY(-1px);
    }

    .ask-chip:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }

    .ask-chip-arrow {
      color: var(--text-muted);
      font-size: 12px;
      flex-shrink: 0;
    }

    .ask-chip:hover .ask-chip-arrow {
      color: var(--accent-text);
    }

    .ask-msg {
      max-width: 94%;
      padding: 10px 12px;
      border-radius: 13px;
      font-size: 13px;
      line-height: 1.5;
      overflow-wrap: anywhere;
    }

    .ask-msg-user {
      align-self: flex-end;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--text-primary);
      border-bottom-right-radius: 4px;
      box-shadow: var(--glass-specular);
      font-weight: 500;
      white-space: pre-wrap;
    }

    .ask-msg-bot {
      align-self: flex-start;
      width: 100%;
      max-width: 100%;
      background: color-mix(in srgb, var(--bg-surface) 72%, transparent);
      border: 1px solid var(--border-hairline);
      border-bottom-left-radius: 4px;
      box-shadow: var(--glass-specular);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    [data-theme='light'] .ask-msg-bot {
      background: color-mix(in srgb, var(--bg-canvas) 35%, #ffffff);
    }

    .ask-msg-heading {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      color: var(--accent-text);
      letter-spacing: -0.01em;
    }

    .ask-msg-p {
      margin: 0;
      color: var(--text-primary);
    }

    .ask-msg-p strong,
    .ask-msg-list strong {
      font-weight: 600;
      color: var(--text-primary);
    }

    .ask-msg-p code,
    .ask-msg-list code {
      font-family: var(--font-mono);
      font-size: 12px;
      padding: 1px 4px;
      border-radius: 4px;
      background: color-mix(in srgb, var(--bg-surface-2) 72%, transparent);
      border: 1px solid var(--border-hairline);
    }

    .ask-msg-pre {
      margin: 0;
      padding: 9px 11px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--bg-canvas) 82%, transparent);
      border: 1px solid var(--border-hairline);
      overflow-x: auto;
      max-width: 100%;
    }

    [data-theme='light'] .ask-msg-pre {
      background: color-mix(in srgb, var(--bg-canvas) 88%, #ffffff);
    }

    .ask-msg-code-block {
      display: block;
      font-family: var(--font-mono);
      font-size: 12px;
      line-height: 1.48;
      color: var(--text-primary);
      white-space: pre;
      tab-size: 2;
    }

    .ask-msg-list {
      margin: 0;
      padding-left: 16px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      color: var(--text-primary);
    }

    .ask-msg-list li {
      line-height: 1.48;
    }

    .ask-msg-table-wrap {
      max-width: 100%;
      overflow-x: auto;
      border: 1px solid var(--border-hairline);
      border-radius: 8px;
    }

    .ask-msg-table {
      border-collapse: collapse;
      width: 100%;
      font-size: 12px;
      line-height: 1.4;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }

    .ask-msg-table th,
    .ask-msg-table td {
      padding: 4px 8px;
      text-align: left;
      white-space: nowrap;
      border-bottom: 1px solid var(--border-hairline);
    }

    .ask-msg-table th {
      font-weight: 600;
      background: color-mix(in srgb, var(--bg-surface-2) 60%, transparent);
    }

    .ask-msg-table tbody tr:last-child td {
      border-bottom: 0;
    }

    .ask-msg-points {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 7px 9px;
      border-radius: 9px;
      background: color-mix(in srgb, var(--bg-canvas) 54%, transparent);
      border: 1px solid var(--border-hairline);
    }

    [data-theme='light'] .ask-msg-points {
      background: color-mix(in srgb, var(--bg-canvas) 75%, #ffffff);
    }

    .ask-msg-point {
      display: flex;
      flex-direction: column;
      gap: 1px;
      padding-left: 8px;
      border-left: 2px solid var(--accent-border);
    }

    .ask-msg-point-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }

    .ask-msg-point-detail {
      font-size: 12px;
      color: var(--text-secondary);
      line-height: 1.42;
      font-variant-numeric: tabular-nums;
    }

    .ask-msg-citations {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding-top: 3px;
    }

    .ask-cite-pill {
      display: inline-flex;
      align-items: center;
      min-height: 24px;
      padding: 0 8px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface-2) 60%, transparent);
      color: var(--text-muted);
      font-size: 11px;
      font-variant-numeric: tabular-nums;
    }

    .ask-cite-chip {
      display: inline-flex;
      align-items: stretch;
      min-height: 24px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface-2) 68%, transparent);
      overflow: hidden;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      transition: border-color 140ms ease, background-color 140ms ease;
    }

    .ask-cite-chip:hover {
      border-color: var(--accent-border);
      background: color-mix(in srgb, var(--accent-soft) 55%, var(--bg-surface-2));
    }

    .ask-cite-link {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 7px 2px 9px;
      color: var(--text-secondary);
      text-decoration: none;
      font-weight: 500;
      line-height: 1.25;
      transition: color 140ms ease;
    }

    .ask-cite-link:hover {
      color: var(--accent-text);
    }

    .ask-cite-link:focus-visible,
    .ask-cite-bib-btn:focus-visible,
    .ask-cite-ext-ref:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: -1px;
    }

    .ask-cite-bib-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      min-height: 24px;
      min-width: 24px;
      padding: 2px 8px 2px 6px;
      border: 0;
      border-left: 1px solid var(--border-hairline);
      background: transparent;
      color: var(--text-muted);
      font-family: var(--font-mono, ui-monospace, monospace);
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 0.02em;
      cursor: pointer;
      transition: color 140ms ease, background-color 140ms ease;
    }

    .ask-cite-bib-btn:hover {
      color: var(--accent-text);
      background: color-mix(in srgb, var(--accent-soft) 80%, transparent);
    }

    .ask-cite-bib-btn.is-copied {
      color: var(--accent-text);
      background: var(--accent-soft);
    }

    .ask-cite-ext-ref {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      min-height: 24px;
      padding: 0 7px;
      border-radius: 6px;
      color: var(--text-muted);
      font-size: 10.5px;
      text-decoration: none;
      transition: color 140ms ease, background-color 140ms ease;
    }

    .ask-cite-ext-ref:hover {
      color: var(--text-secondary);
      background: color-mix(in srgb, var(--bg-surface-2) 65%, transparent);
    }

    .ask-msg-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      padding-top: 2px;
    }

    .ask-action-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 24px;
      min-width: 24px;
      padding: 6px 11px;
      border-radius: 8px;
      border: 1px solid var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: var(--glass-specular);
      transition: background-color 140ms ease, border-color 140ms ease, transform 140ms var(--ease-flow);
    }

    .ask-action-btn:hover {
      background: color-mix(in srgb, var(--accent-soft) 140%, transparent);
      border-color: var(--gold);
      transform: translateY(-1px);
    }

    .ask-action-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }

    .ask-msg-note {
      margin: 0;
      font-size: 11.5px;
      color: var(--text-muted);
    }

    .ask-msg-notice {
      margin: 0;
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--gold) 42%, var(--border-hairline));
      background: color-mix(in srgb, var(--gold) 12%, transparent);
      color: var(--text-primary);
      font-size: 11.5px;
      line-height: 1.4;
    }

    [data-theme='light'] .ask-msg-notice {
      background: color-mix(in srgb, var(--gold) 14%, #ffffff);
      border-color: color-mix(in srgb, var(--gold) 52%, var(--border-strong));
      color: var(--text-primary);
    }

    .ask-tool-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }

    .ask-tool-pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
      font-size: 10.5px;
      font-weight: 600;
      line-height: 1.3;
    }

    .ask-msg-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 6px;
      margin-top: 2px;
      border-top: 1px solid var(--border-hairline);
    }

    .ask-draft-tag {
      display: inline-flex;
      align-items: center;
      padding: 1px 6px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface-2) 55%, transparent);
      color: var(--text-muted);
      font-size: 10.5px;
      font-weight: 500;
      letter-spacing: 0.01em;
      user-select: none;
    }

    .ask-msg-tools {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }

    .ask-meta-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      min-height: 24px;
      min-width: 24px;
      height: 24px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-muted);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    .ask-meta-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      border-color: var(--border-hairline);
      color: var(--text-primary);
    }

    .ask-meta-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }

    .ask-meta-btn.is-copied {
      color: var(--emerald);
      border-color: color-mix(in srgb, var(--emerald) 35%, var(--border-hairline));
    }

    .ask-skeleton-card {
      align-self: flex-start;
      width: 100%;
      padding: 11px 12px;
      border-radius: 13px;
      border-bottom-left-radius: 4px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 72%, transparent);
      display: flex;
      flex-direction: column;
      gap: 9px;
    }

    [data-theme='light'] .ask-skeleton-card {
      background: color-mix(in srgb, var(--bg-canvas) 35%, #ffffff);
    }

    .ask-skeleton-phase {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-secondary);
      letter-spacing: 0.01em;
    }

    .ask-skeleton-lines {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .ask-skeleton-line {
      height: 9px;
      border-radius: 5px;
      background: linear-gradient(
        90deg,
        color-mix(in srgb, var(--text-muted) 16%, transparent) 0%,
        color-mix(in srgb, var(--text-muted) 30%, transparent) 50%,
        color-mix(in srgb, var(--text-muted) 16%, transparent) 100%
      );
      background-size: 220% 100%;
      animation: ask-shimmer 1.4s ease-in-out infinite;
    }

    .ask-skeleton-line:nth-child(1) {
      width: 88%;
    }

    .ask-skeleton-line:nth-child(2) {
      width: 96%;
      animation-delay: 0.12s;
    }

    .ask-skeleton-line:nth-child(3) {
      width: 62%;
      animation-delay: 0.24s;
    }

    @keyframes ask-shimmer {
      0% {
        background-position: 200% 0;
      }
      100% {
        background-position: -200% 0;
      }
    }

    .ask-composer-wrap {
      padding: 10px 12px 11px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 62%, transparent);
      flex-shrink: 0;
    }

    [data-theme='light'] .ask-composer-wrap {
      background: color-mix(in srgb, var(--bg-canvas) 66%, #ffffff);
    }

    .ask-form {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      padding: 6px 6px 6px 11px;
      border-radius: 12px;
      border: 1px solid var(--border-strong);
      background: color-mix(in srgb, var(--bg-canvas) 76%, transparent);
      transition: border-color 140ms ease, box-shadow 140ms ease;
    }

    [data-theme='light'] .ask-form {
      background: #ffffff;
    }

    .ask-form:focus-within {
      border-color: var(--gold);
      box-shadow: 0 0 0 3px var(--focus-ring-soft);
    }

    .ask-input {
      flex: 1;
      min-width: 0;
      min-height: 22px;
      max-height: 120px;
      overflow-y: hidden;
      padding: 4px 0;
      border: 0;
      outline: none;
      resize: none;
      background: transparent;
      color: var(--text-primary);
      font-family: var(--font-sans);
      font-size: 13px;
      line-height: 1.45;
    }

    .ask-input::placeholder {
      color: var(--text-muted);
    }

    .ask-send-btn {
      width: 32px;
      height: 32px;
      border-radius: 9px;
      border: 1px solid var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
      display: grid;
      place-items: center;
      flex-shrink: 0;
      cursor: pointer;
      box-shadow: var(--glass-specular);
      transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
    }

    .ask-send-btn:hover:not(:disabled) {
      border-color: var(--gold);
      background: color-mix(in srgb, var(--accent-soft) 145%, transparent);
    }

    .ask-send-btn:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 1px;
    }

    .ask-send-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .ask-footer-hint {
      margin: 6px 2px 0;
      font-size: 11px;
      color: var(--text-muted);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      user-select: none;
    }

    .ask-sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    @media (max-width: 720px) {
      .ask-drawer {
        top: auto;
        left: 8px;
        right: 8px;
        bottom: 8px;
        width: auto;
        height: min(78vh, 660px);
        border-radius: 16px;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .ask-drawer.open,
      .ask-skeleton-line {
        animation: none;
      }
      .ask-chip,
      .ask-action-btn,
      .ask-hdr-btn,
      .ask-meta-btn {
        transition: none;
      }
    }

    [data-reduced-motion='true'] .ask-drawer.open,
    [data-reduced-motion='true'] .ask-skeleton-line {
      animation: none;
    }

    [data-reduced-motion='true'] .ask-chip,
    [data-reduced-motion='true'] .ask-action-btn,
    [data-reduced-motion='true'] .ask-hdr-btn,
    [data-reduced-motion='true'] .ask-meta-btn {
      transition: none;
    }

    @media (prefers-reduced-transparency: reduce) {
      .ask-drawer {
        background: var(--bg-surface-solid);
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
      }
    }

    @media (prefers-contrast: more) {
      .ask-drawer {
        background: var(--bg-surface-solid);
        border-color: var(--text-muted);
      }
    }
  `;
  document.head.appendChild(style);
}

/**
 * Local astrophysics knowledge engine grounded in HaloSight's 4 portals
 * (ISM, CGM, ICM, IGM), CLOUDY c17.03, SALSA/THOR/Trident synthetic spectra,
 * Voigt profiles, detectability, and live sightline context.
 */
function answerLocally(question: string, ctx: AskStudioContext): AskReplyBlock {
  const q = question.trim();
  const ql = q.toLowerCase();
  const scale = (ctx.scale || 'CGM').toUpperCase();
  const topIons = sortedTopIons(ctx);
  const bStr = formatImpactDistance(ctx);
  const zStr = formatRedshift(ctx.redshift);

  const matchedIons = ION_CORPUS.filter((ion) => ion.aliases.test(q));

  // 1. How synthetic spectra are made / SALSA / THOR / Trident ray-tracing pipeline
  if (
    /\b(how (are|is).*(spectr|sightline|mock)|synthetic spectr|make.*spectr|made|salsa|voronoi|ray-?trac|thor\b|trident\b|pipeline|explainer|forward model)\b/i.test(
      q,
    )
  ) {
    const ionListText =
      topIons.length > 0
        ? `On your active ${scale} sightline through ${ctx.galaxyName} (${bStr}), the strongest columns are ${topIons
            .slice(0, 4)
            .map((i) => `${i.name} (log N = ${formatLogN(i.logN)})`)
            .join(', ')}.`
        : `Your active ${scale} target is ${ctx.galaxyName} (${ctx.suite}) at ${bStr}.`;

    return {
      heading: 'How Synthetic Absorption Spectra Are Made',
      paragraphs: [
        'HaloSight forward-models mock quasar absorption spectra directly from 3D cosmological hydrodynamical simulations in four physical stages. ' +
          ionListText,
      ],
      points: [
        {
          label: '1. 3D Voronoi / Particle Ray-Tracing (SALSA, THOR, Trident)',
          detail:
            'A straight ray at impact parameter b traverses the AREPO Voronoi mesh (TNG50, TNG-Cluster, Auriga via SALSA Voronoi stepping or Rust KD-Tree Voronoi stepping) or SPH / MFM kernels (FIRE-2, SIMBA, EAGLE via Trident), sampling path length dl, density nH, temperature T, metallicity Z, and line-of-sight velocity v_los.',
        },
        {
          label: '2. CLOUDY Ionization Balance',
          detail:
            'Each gas cell is mapped to ion number densities n_ion = nH * (Z/Z_sun) * A_elem * f_ion(nH, T, z) using CLOUDY equilibrium tables (c23.01 / FG20 by default) combining collisional ionization and UV background photoionization.',
        },
        {
          label: '3. Velocity-Space Voigt Optical Depth',
          detail:
            'Each cell deposits a thermally and turbulently broadened Voigt profile H(a, u) centered at its line-of-sight velocity v_los. Summing cells gives tau(v) and intrinsic transmission F(v) = exp(-tau(v)).',
        },
        {
          label: '4. Spectrograph LSF Convolution & Noise',
          detail:
            'The intrinsic spectrum is convolved with a Gaussian Line Spread Function at resolving power R = lambda / delta_lambda (e.g., HST/COS, Keck/HIRES, Athena X-IFU), corrupted by S/N noise per resolution element, and decomposed with multi-component Voigt fitting.',
        },
      ],
      citations: [
        'Nelson et al. (2026) SALSA',
        'Byrohl & Nelson (2026) THOR',
        'Hummels et al. (2017) Trident',
        'Ferland et al. (2017) CLOUDY c17.03',
      ],
      actions: [
        {
          label: 'Open Interactive Explainer →',
          action: { openExplainer: true },
          attr: 'open-explainer',
        },
      ],
    };
  }

  // 2. CIE vs PIE ionization comparison
  if (
    /\b(cie\b|pie\b|collisional|photoion|ioniz|ionis|uvb\b|uv background|haardt|faucher)\b/i.test(
      q,
    )
  ) {
    const oviCtx = findContextIon(ctx, 'OVI');
    const hiCtx = findContextIon(ctx, 'HI');
    const contextHint =
      oviCtx || hiCtx
        ? `For ${ctx.galaxyName} at ${bStr} (z = ${zStr}), ${[
            hiCtx ? `log N(H I) = ${formatLogN(hiCtx.logN)}` : null,
            oviCtx ? `log N(O VI) = ${formatLogN(oviCtx.logN)}` : null,
          ]
            .filter(Boolean)
            .join(' and ')}; inspecting the T–nH phase diagram shows whether high-ion parcels sit along the T ~ 10^5.4 K CIE ridge or the low-nH photoionized tail.`
        : `Switch to the Analysis tab to inspect where gas parcels along ${ctx.galaxyName} (${bStr}) sit in the T–nH phase plane.`;

    return {
      heading: 'Collisional (CIE) vs Photoionization (PIE) Equilibrium',
      paragraphs: [
        'In HaloSight, ion fractions are evaluated from CLOUDY equilibrium grids (c23.01 / FG20 by default) where collisional and radiative ionization act simultaneously across density nH, temperature T, and redshift z.',
        contextHint,
      ],
      points: [
        {
          label: 'CIE (Collisional Ionization Equilibrium)',
          detail:
            'Thermal electron impacts balance radiative and dielectronic recombination. Ion fractions depend only on temperature T (independent of nH). Dominates hot virialized halos, ICM plasma, shocks, and turbulent cooling layers (O VI peaks at log T ~ 5.45, Ne VIII at 5.8, O VII at 6.3).',
        },
        {
          label: 'PIE (Photoionization Equilibrium)',
          detail:
            'High-energy UV/X-ray photons from the extragalactic UVB or local stars/AGN ionize cool T ~ 10^4 to 10^4.5 K gas. Controlled by the ionization parameter U = n_gamma / nH: lower density shifts gas to higher ions (C IV, and at nH < 10^-4.5 cm^-3 even O VI) without heating.',
        },
        {
          label: 'Breaking the Degeneracy Observationally',
          detail:
            'Voigt Doppler widths b separate cool narrow photoionized clouds (b_th ~ 3 to 10 km/s) from broad hot CIE layers (b_th ~ 20 to 40 km/s for O VI), while multi-ion ratios (C IV/O VI, Si III/Si IV, O VIII/O VII) pin down T and U.',
        },
      ],
      citations: [
        'Ferland et al. (2017) CLOUDY c17.03',
        'Haardt & Madau (2012)',
        'Faucher-Giguère et al. (2011)',
      ],
      actions: [
        {
          label: 'Inspect T–nH Phase Diagram →',
          action: { tab: 'analysis' },
          attr: 'open-analysis',
        },
      ],
    };
  }

  // 3. Explain this sightline / current halo / active context
  if (
    /\b(explain this sightline|this sightline|current sightline|active sightline|what am i looking at|summarize|summary|this halo|this galaxy|what is detected)\b/i.test(
      q,
    )
  ) {
    const regimeDesc = describeImpactRegime(scale, ctx.bKpc);
    const hiIon = findContextIon(ctx, 'HI');
    const oviIon = findContextIon(ctx, 'OVI');
    const mgiiIon = findContextIon(ctx, 'MgII');
    const oviiIon = findContextIon(ctx, 'OVII');

    const ionPoints: Array<{ label: string; detail: string }> = [
      {
        label: 'Geometry & Environment',
        detail: `${scale} target ${ctx.galaxyName} (${ctx.suite}, z = ${zStr}) pierced at ${bStr}, probing the ${regimeDesc}.`,
      },
    ];

    if (topIons.length > 0) {
      ionPoints.push({
        label: 'Strongest Measured Columns (log N in cm^-2)',
        detail: topIons
          .slice(0, 6)
          .map((i) => `${i.name}: ${formatLogN(i.logN)}`)
          .join(', '),
      });
    }

    const phaseNotes: string[] = [];
    if (hiIon) {
      phaseNotes.push(`H I at log N = ${formatLogN(hiIon.logN)} (${classifyHiSystem(hiIon.logN)}).`);
    }
    if (mgiiIon) {
      phaseNotes.push(
        mgiiIon.logN >= 12.0
          ? `Cool enriched clouds are present with log N(Mg II) = ${formatLogN(mgiiIon.logN)} (detectable at Keck/HIRES).`
          : `Weak cool-cloud column log N(Mg II) = ${formatLogN(mgiiIon.logN)}, indicating sparse T ~ 10^4 K clumps along this ray.`,
      );
    }
    if (oviIon) {
      phaseNotes.push(
        oviIon.logN >= 13.3
          ? `Warm-hot transition gas is prominent with log N(O VI) = ${formatLogN(oviIon.logN)} (above typical HST/COS limits ~ 13.3).`
          : `Modest warm-hot column log N(O VI) = ${formatLogN(oviIon.logN)}, near or below nominal HST/COS sensitivity.`,
      );
    }
    if (oviiIon) {
      phaseNotes.push(
        oviiIon.logN >= 15.3
          ? `Hot virialized corona detected in X-rays with log N(O VII) = ${formatLogN(oviiIon.logN)} (within reach of Athena X-IFU / LEM).`
          : `Hot corona column log N(O VII) = ${formatLogN(oviiIon.logN)} (requires deep X-ray microcalorimeter stacking or brighter continuum).`,
      );
    }
    if (phaseNotes.length > 0) {
      ionPoints.push({
        label: 'Multiphase Physical Diagnosis',
        detail: phaseNotes.join(' '),
      });
    }

    return {
      heading: `Sightline Diagnosis (${ctx.galaxyName} at ${bStr})`,
      paragraphs: [
        `You are viewing the ${scale} sightline through ${ctx.galaxyName} from the ${ctx.suite} suite (z = ${zStr}, active view: ${ctx.activeTab}).`,
      ],
      points: ionPoints,
      actions: [
        {
          label: 'Open Phase & Radial Analysis →',
          action: { tab: 'analysis' },
          attr: 'open-analysis',
        },
        {
          label: 'Check Instrument Detectability →',
          action: { tab: 'detectability' },
          attr: 'open-detectability',
        },
      ],
    };
  }

  // 4. Specific ion question (e.g., "Why is O VI detected here?", "Tell me about Mg II", etc.)
  if (matchedIons.length > 0 && !/\b(voigt|curve of growth|cog\b|covering fraction|roi|bundle|dust|lupton)\b/i.test(q)) {
    const primary = matchedIons[0];
    const liveIon = findContextIon(ctx, primary.key);
    const regimeDesc = describeImpactRegime(scale, ctx.bKpc);
    const statusLine = liveIon
      ? liveIon.logN >= primary.detectLimitLogN
        ? `On your active ${scale} sightline through ${ctx.galaxyName} (${bStr}), ${primary.display} has log N = ${formatLogN(liveIon.logN)} cm^-2, which exceeds the nominal detection threshold (~ ${primary.detectLimitLogN.toFixed(1)}) for ${primary.observatory}.`
        : `On your active ${scale} sightline through ${ctx.galaxyName} (${bStr}), ${primary.display} has log N = ${formatLogN(liveIon.logN)} cm^-2, which sits below the nominal single-sightline threshold (~ ${primary.detectLimitLogN.toFixed(1)}) for ${primary.observatory}.`
      : `On your active ${scale} sightline through ${ctx.galaxyName} (${bStr}), ${primary.display} is not among the top listed columns, so it is either weaker than the leading transitions or outside the dominant temperature phase at this impact parameter.`;

    const points: Array<{ label: string; detail: string }> = [
      {
        label: `${primary.display} Transition & Phase`,
        detail: `${primary.wavelength} (${primary.band} band), ionization potential ${primary.ipRangeEv}, peak CIE temperature log T ~ ${primary.logTpeak.toFixed(2)} (${primary.regime}).`,
      },
      {
        label: `Physical Origin at ${bStr}`,
        detail:
          primary.key === 'OVI'
            ? `This ray pierces the ${regimeDesc}. In TNG50 and FIRE-2 halos, O VI arises from both collisionally ionized T ~ 2–3 × 10^5 K cooling/mixing layers and, at larger b where nH drops below ~ 10^-4 cm^-3, UVB-photoionized outer-halo gas.`
            : `${primary.physics} Here the ray probes the ${regimeDesc}.`,
      },
      {
        label: 'Observability',
        detail: `Nominal single-sightline threshold log N >= ${primary.detectLimitLogN.toFixed(1)} with ${primary.observatory}.`,
      },
    ];

    if (matchedIons.length > 1) {
      const otherText = matchedIons
        .slice(1, 3)
        .map((m) => {
          const live = findContextIon(ctx, m.key);
          return `${m.display} (${m.wavelength}, log T_peak ~ ${m.logTpeak.toFixed(2)}${live ? `, live log N = ${formatLogN(live.logN)}` : ''})`;
        })
        .join('; ');
      points.push({
        label: 'Companion Ion Context',
        detail: otherText,
      });
    }

    return {
      heading: `Why ${primary.display} Appears on This Sightline`,
      paragraphs: [statusLine, primary.key === 'OVI' ? primary.physics : ''],
      points,
      citations: ['Ferland et al. (2017) CLOUDY c17.03', 'Nelson et al. (2018, 2019)', 'Tumlinson et al. (2011, 2017)'],
      actions: [
        {
          label: 'Inspect Detectability Matrix →',
          action: { tab: 'detectability' },
          attr: 'open-detectability',
        },
        {
          label: 'Open T–nH Phase Diagram →',
          action: { tab: 'analysis' },
          attr: 'open-analysis',
        },
      ],
    };
  }

  // 5. Voigt profiles & Curve of Growth
  if (/\b(voigt|curve of growth|cog\b|damping wing|doppler|saturation|saturated|lower limit|aod)\b/i.test(q)) {
    return {
      heading: 'Voigt Profiles & the Curve of Growth',
      paragraphs: [
        'Absorption lines in HaloSight are modeled with Voigt profiles H(a, u), which convolve a Gaussian Doppler core (thermal motion plus non-thermal turbulence, b = sqrt(2 k_B T / m + b_turb^2)) with Lorentzian natural damping wings.',
      ],
      points: [
        {
          label: 'Linear Regime (Optically Thin, tau_0 << 1)',
          detail:
            'Equivalent width scales linearly with column density (W_lambda ~ N * f * lambda^2). Column density N is recovered cleanly and independently of Doppler width b.',
        },
        {
          label: 'Flat / Saturated Regime (tau_0 ~ 1 to 10^3)',
          detail:
            'Line cores reach zero flux so W_lambda grows slowly (~ b * sqrt(ln tau_0)). Saturated or degenerate components are flagged as lower limits (log N > log N_lower) via Apparent Optical Depth (AOD) rather than quoted as exact measurements.',
        },
        {
          label: 'Square-Root / Damped Regime (tau_0 >> 10^3)',
          detail:
            'Lorentzian wings dominate (e.g., H I DLAs at log N >= 20.3), giving W_lambda ~ sqrt(N * gamma) so column density is again tightly constrained independent of b.',
        },
      ],
      citations: ['Savage & Sembach (1991) AOD', 'Draine (2011) Physics of the ISM and IGM'],
      actions: [
        {
          label: 'Open Interactive Explainer →',
          action: { openExplainer: true },
          attr: 'open-explainer',
        },
      ],
    };
  }

  // 6. Covering fraction
  if (/\b(covering fraction|f_?c\b|radial profile|azimuth)\b/i.test(q)) {
    return {
      heading: 'Covering Fraction (f_c) & Radial Profiles',
      paragraphs: [
        `The covering fraction f_c(b, > N_thresh) is the fraction of sightlines at impact parameter b (or normalized radius b / R_200c) whose column density exceeds a detection threshold N_thresh. For ${ctx.galaxyName} (${scale}), your current ray is at ${bStr}.`,
      ],
      points: [
        {
          label: 'Radial Falloff & Phase Contrast',
          detail:
            'Cool low ions (H I, Mg II) are clumpy with high f_c in the inner halo that drops steeply beyond ~ 0.5 R_200c, whereas volume-filling warm-hot ions (O VI, Ne VIII, O VII) maintain higher covering fractions out to and beyond R_200c.',
        },
        {
          label: 'Measuring f_c in HaloSight',
          detail:
            'Use the Analysis tab (f_c & Ion Profiles) to inspect radial and azimuthal covering statistics across the full sightline catalog, or drag a 3D ROI box (B or Alt+Drag) to compute local f_c over an n × n ray bundle.',
        },
      ],
      actions: [
        {
          label: 'Open f_c & Ion Profiles →',
          action: { tab: 'analysis' },
          attr: 'open-analysis',
        },
      ],
    };
  }

  // 7. Detectability & Observatories (HST COS, Keck HIRES, Athena X-IFU, LEM)
  if (
    /\b(detectab|hst|cos\b|keck|hires|uves|athena|x-?ifu|lem\b|xrism|hwo|luvoir|resolving power|s\/n|snr|spectrograph|telescope|instrument)\b/i.test(
      q,
    )
  ) {
    return {
      heading: 'Detectability, Resolving Power R & Observatories',
      paragraphs: [
        'Line detectability depends on column density N, oscillator strength f, Doppler width b, resolving power R = lambda / delta_lambda (velocity resolution delta_v = c / R), and S/N per resolution element.',
      ],
      points: [
        {
          label: 'HST/COS (FUV, R ~ 18,000, delta_v ~ 17 km/s)',
          detail:
            'Primary facility for low-z H I, Si II/III/IV, C II/IV, N V, and O VI (threshold log N(O VI) ~ 13.3 at S/N ~ 15). Resolves warm-hot components (b >= 20 km/s) while narrow cool clouds remain partially unresolved.',
        },
        {
          label: 'Keck/HIRES & VLT/UVES (Optical/NUV, R ~ 45,000 to 60,000)',
          detail:
            'Velocity resolution ~ 5 to 7 km/s resolves multi-cloud cool Mg II and high-z C IV / Si IV kinematics down to log N(Mg II) ~ 11.8.',
        },
        {
          label: 'Athena X-IFU & LEM (Soft X-ray Microcalorimeters)',
          detail:
            'High spectral resolution (delta_E ~ 1 to 2.5 eV, R ~ 250 to 600) targeting hot virialized CGM, WHIM, and ICM absorption/emission in O VII 21.6 Å, O VIII 18.97 Å, Ne IX 13.45 Å, and Fe XVII 15.01 Å.',
        },
      ],
      actions: [
        {
          label: 'Open Detectability Matrix →',
          action: { tab: 'detectability' },
          attr: 'open-detectability',
        },
      ],
    };
  }

  // 8. ROI n x n Bundles
  if (/\b(roi\b|bundle|n\s*[x×]\s*n|grid of rays|box probe|alt\+drag)\b/i.test(q)) {
    return {
      heading: '3D ROI Probe & n × n Sightline Bundles',
      paragraphs: [
        'The 3D ROI Probe (shortcut B or Alt+Drag in the 3D viewport) links volumetric gas structure directly to synthetic spectroscopy across a chosen physical sub-box.',
      ],
      points: [
        {
          label: '2D Pixel & 3D Cell Distributions',
          detail:
            'Inspects projected 2D scalar distributions alongside 3D cell histograms of log nH, log T, and log Z with median, 16th/84th percentile, IQR, and sigma-clipped statistics.',
        },
        {
          label: 'n × n Parallel Ray Bundles (3×3, 5×5, 8×8)',
          detail:
            'Casts an evenly spaced grid of parallel sightlines across the ROI face to measure local covering fraction f_c, median plus 16th–84th percentile flux/optical-depth envelopes, and small-scale cloud coherence.',
        },
      ],
    };
  }

  // 9. T-nH Phase Diagram, Multiphase Cool vs Hot Gas & TEMET Thermodynamics
  if (
    /\b(phase diagram|t[-–]nh|temperature[- ]density|temet|entropy|pressure|cooling time|tcool|mach|emission measure|cool\s+(vs\.?|versus|and)\s+hot|cold\s+(vs\.?|versus)\s+warm|filament\s+(vs\.?|versus)\s+whim|multiphase|halo gas)\b/i.test(
      q,
    )
  ) {
    const hiIon = findContextIon(ctx, 'HI');
    const mgiiIon = findContextIon(ctx, 'MgII');
    const oviIon = findContextIon(ctx, 'OVI');
    const oviiIon = findContextIon(ctx, 'OVII');
    const livePhaseSummary = [
      hiIon ? `H I (${formatLogN(hiIon.logN)})` : null,
      mgiiIon ? `Mg II (${formatLogN(mgiiIon.logN)})` : null,
      oviIon ? `O VI (${formatLogN(oviIon.logN)})` : null,
      oviiIon ? `O VII (${formatLogN(oviiIon.logN)})` : null,
    ]
      .filter(Boolean)
      .join(', ');
    return {
      heading: 'Cool vs Hot Multiphase Gas & T–nH Phase Structure',
      paragraphs: [
        livePhaseSummary
          ? `Along ${ctx.galaxyName} (${bStr}, ${scale}), active columns span ${livePhaseSummary}. The Analysis tab maps each gas parcel in log T versus log nH space.`
          : 'The Analysis tab plots gas parcels along your active sightline in log T versus log nH space, separating cool photoionized clouds from warm-hot transition and hot virialized plasma.',
      ],
      points: [
        {
          label: 'Cool Phase (T ~ 10^4 K, H I / Mg II / Si II)',
          detail:
            'Dense, photoionized clouds with narrow thermal widths (b ~ 5 to 15 km/s) and high inner-halo covering fractions in outflows, streams, and recycled fountains.',
        },
        {
          label: 'Warm-Hot Transition (T ~ 10^5 to 10^6 K, C IV / O VI / Ne VIII)',
          detail:
            'Radiative cooling and turbulent mixing layers bridging cool clouds and the diffuse corona, with broader Doppler widths (b ~ 20 to 45 km/s).',
        },
        {
          label: 'Hot Virialized Corona / ICM (T > 10^6 K, O VII / O VIII / Fe XVII)',
          detail:
            'Volume-filling, diffuse X-ray plasma dominating the thermal pressure and baryon budget at large impact parameter and in massive halos/clusters.',
        },
      ],
      actions: [
        {
          label: 'Open Phase Diagram →',
          action: { tab: 'analysis' },
          attr: 'open-analysis',
        },
      ],
    };
  }

  // 10. Dust Laws & Lupton Stars / 3D Rendering
  if (/\b(dust|lupton|star|skirt|themis|calzetti|cardelli|ccm89|pei|raymarch|transfer function|nelson16|emission line|cloudy emission)\b/i.test(q)) {
    return {
      heading: '3D Dust Attenuation, Lupton Stars & CLOUDY Emission',
      paragraphs: [
        'The 3D viewport raymarches up to 5 nested 256^3 cubes (spanning from full halo/box scales down to 12 pc inner voxels in CGM) compositing gas, Lupton asinh RGB stars, and 3D dust lanes.',
      ],
      points: [
        {
          label: 'Lupton et al. (2004) Asinh Starlight',
          detail:
            'Blends stellar g/r/i mock light using an asinh surface-brightness stretch controlled by Star Mix and mu_0 (17 to 26 mag/arcsec^2), preserving bright bulge cores while revealing faint outer tidal streams.',
        },
        {
          label: 'Five Dust Radiative-Transfer Laws',
          detail:
            'Supports SKIRT (THEMIS + Henyey-Greenstein forward scattering), Temet MW (Cardelli+89), Calzetti+00 starburst, Milky Way (CCM89), and FIRE Studio (Pei+92) extinction vectors.',
        },
        {
          label: 'CLOUDY c17.03 3D Surface Brightness Emission',
          detail:
            'In Emission mode, integrates physical emissivities across 12 lines from Optical (Hα 6563, [O II], [O III], [N II]) and UV (Lyα, Mg II, C III, C IV, O VI) to X-ray (O VII, O VIII, Fe XXV).',
        },
      ],
      citations: ['Lupton et al. (2004)', 'Cardelli et al. (1989)', 'Calzetti et al. (2000)', 'Ferland et al. (2017)'],
    };
  }

  // 11. Cosmic scales (ISM, CGM, ICM, IGM)
  if (/\b(ism|cgm|icm|igm|interstellar|circumgalactic|intracluster|intergalactic|scales?|catalog|945|simulations?|suites?|tng50|tng-?cluster|fire-?2|simba|eagle|auriga|tigress|starforge|camels|agora)\b/i.test(q)) {
    const scaleTarget = /\b(ism|interstellar|tigress|starforge)\b/i.test(ql)
      ? 'ISM'
      : /\b(icm|intracluster|tng-?cluster|cluster)\b/i.test(ql)
        ? 'ICM'
        : /\b(igm|intergalactic|cosmic web|whim)\b/i.test(ql)
          ? 'IGM'
          : /\b(cgm|circumgalactic|tng50|fire-?2|auriga)\b/i.test(ql)
            ? 'CGM'
            : undefined;

    const scaleActions: AskReplyAction[] = scaleTarget
      ? [
          {
            label: `Switch Scale to ${scaleTarget} →`,
            action: { scale: scaleTarget },
            attr: `switch-scale-${scaleTarget.toLowerCase()}`,
          },
        ]
      : [];

    return {
      heading: 'Four Cosmic Gas Scales (945 Objects Across 16 Simulation Projects)',
      paragraphs: [
        `HaloSight unifies four astrophysical portals spanning 11 orders of magnitude in physical length (1760 AU to 303 Mpc). You are currently in ${scale} viewing ${ctx.galaxyName} (${ctx.suite}).`,
      ],
      points: [
        {
          label: 'ISM (0.009 pc to 40 kpc, 38 real simulation volumes)',
          detail:
            'Real simulation outputs: The Well supernova and self-gravitating turbulence boxes (Hirashima et al. 2023), Wibking & Krumholz (2023) Milky Way solar-circle patches, a CosmicGrain II Milky Way analogue, Dhandha, Faes & Smith (2024) molecular clouds, TIGRESS R8 solar-neighbourhood boxes, STARFORGE star-forming clouds, SILCC stratified discs and FIRE-2 disc patches. Each object shows its own licence.',
        },
        {
          label: 'CGM (12 pc to 400 kpc, 519 galaxies, 17 suites)',
          detail:
            'TNG50-1 Milky Way/M31 analogues (THOR spectra), FIRE-2 Latte/Elvis/Core zoom-ins (Trident HM2012), SIMBA, EAGLE, Auriga, CAMELS, AGORA multiphase halos, and DREAMS CDM and WDM Milky Way-mass zoom-ins (library spectra and one 256³ gas cube).',
        },
        {
          label: 'ICM (15 kpc to 4 Mpc, 382 clusters)',
          detail:
            'TNG-Cluster, TNG300, and SIMBA-C galaxy clusters probing hot 10^7 to 10^8 K X-ray plasma, cool-core entropy floors, shocks, and AGN feedback bubbles.',
        },
        {
          label: 'IGM (25 kpc to 303 Mpc, 6 whole-box volumes)',
          detail:
            'Large-scale cosmic web volumes (TNG300, TNG100, TNG50, SIMBA, CAMELS) tracing the Lyα forest, cosmic filaments, voids, and the Warm-Hot Intergalactic Medium (WHIM).',
        },
      ],
      citations: [
        'Nelson et al. (2019, 2024)',
        'Wetzel et al. (2023) FIRE-2',
      ],
      actions: scaleActions.length > 0 ? scaleActions : undefined,
    };
  }

  // 12. Grounded general fallback referencing active context
  const topSummary =
    topIons.length > 0
      ? `Leading ions here: ${topIons
          .slice(0, 4)
          .map((i) => `${i.name} (log N = ${formatLogN(i.logN)})`)
          .join(', ')}.`
      : 'Cast or select a sightline to inspect live ion column densities.';

  return {
    heading: `HaloSight Assistant (${scale} Context)`,
    paragraphs: [
      `Currently viewing ${ctx.galaxyName} (${ctx.suite}, z = ${zStr}) at ${bStr} on the ${ctx.activeTab} tab. ${topSummary}`,
      'I can explain your active sightline, any of the 16 UV/EUV/X-ray ions (H I through Fe XVII), CIE vs PIE ionization in CLOUDY, SALSA/THOR/Trident synthetic spectra, Voigt profiles and the Curve of Growth, covering fractions, HST/COS or Athena X-IFU detectability, ROI n × n bundles, T–nH phase diagrams, and 3D dust laws.',
    ],
    actions: [
      {
        label: 'Open Interactive Explainer →',
        action: { openExplainer: true },
        attr: 'open-explainer',
      },
      {
        label: 'Open Analysis Tab →',
        action: { tab: 'analysis' },
        attr: 'open-analysis',
      },
    ],
  };
}

export class AskChatDrawer {
  readonly el: HTMLElement;

  private readonly getContext: () => AskStudioContext;
  private readonly onNavigate?: (action: AskNavigateAction) => void;
  private readonly onToolCall?: AskToolHandler;
  private readonly snapshotState?: () => AskUndoSnapshot;
  /** Only the latest turn's Undo stays live; older ones are removed. */
  private undoBtnEl: HTMLButtonElement | null = null;
  private readonly onOpenWorkspace?: () => void;
  private readonly onClose?: () => void;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string | null;

  private resizeHandleEl!: HTMLElement;
  private currentWidthPx = 416;
  private activeResizeCleanup: (() => void) | null = null;
  private contextBannerEl!: HTMLElement;
  private modePillEl!: HTMLElement;
  private modeDotEl!: HTMLElement;
  private modeLabelEl!: HTMLElement;
  private quotaBadgeEl!: HTMLElement;
  private logEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private chipListEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private sendBtnEl!: HTMLButtonElement;
  private clearBtnEl!: HTMLButtonElement;
  private closeBtnEl!: HTMLButtonElement;
  private formEl!: HTMLFormElement;
  private skeletonEl!: HTMLElement;
  private skeletonPhaseEl!: HTMLElement;
  private chipButtons: HTMLButtonElement[] = [];
  private phaseTimers: number[] = [];
  private feedbackTimers = new Set<number>();
  private btnFeedbackTimers = new WeakMap<HTMLElement, number>();
  private openRafId: number | null = null;
  private probeController: AbortController | null = null;
  private probeTimer: number | null = null;
  private destroyed = false;

  private opened = false;
  private busy = false;
  private remoteAvailable = false;
  private remoteChecked = false;
  private localConfigHintShown = false;
  private activeTurnController: AbortController | null = null;
  private quota: ChatQuotaInfo | null = null;
  private openerEl: HTMLElement | null = null;
  private history: HistoryEntry[] = [];
  private remoteHistory: RemoteMessage[] = [];

  constructor(options: AskChatDrawerOptions);
  constructor(
    getContext: () => AskStudioContext,
    onNavigate?: (action: AskNavigateAction) => void,
  );
  constructor(
    optionsOrGetContext: AskChatDrawerOptions | (() => AskStudioContext),
    onNavigate?: (action: AskNavigateAction) => void,
  ) {
    ensureAskDrawerStyles();

    if (typeof optionsOrGetContext === 'function') {
      this.getContext = optionsOrGetContext;
      this.onNavigate = onNavigate;
      this.apiBase = resolveConfiguredApiBase();
      this.fetchImpl = (...args) => fetch(...args);
    } else {
      this.getContext = optionsOrGetContext.getContext;
      this.onNavigate = optionsOrGetContext.onNavigate;
      this.onToolCall = optionsOrGetContext.onToolCall;
      this.snapshotState = optionsOrGetContext.snapshotState;
      this.onOpenWorkspace = optionsOrGetContext.onOpenWorkspace;
      this.onClose = optionsOrGetContext.onClose;
      this.apiBase = resolveConfiguredApiBase(optionsOrGetContext.apiBase);
      this.fetchImpl = optionsOrGetContext.fetchImpl ?? ((...args) => fetch(...args));
    }

    this.el = document.createElement('aside');
    this.el.id = 'ask-chat-drawer';
    this.el.className = 'ask-drawer';
    this.el.setAttribute('data-ask-drawer', '');
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Ask HaloSight');
    this.el.setAttribute('aria-modal', 'false');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.tabIndex = -1;
    this.el.hidden = true;

    this.buildDom();
    this.refreshContextBanner();
    this.syncModeIndicator();
  }

  private safeGetContext(): AskStudioContext {
    try {
      const ctx = this.getContext();
      if (ctx && typeof ctx === 'object') {
        return {
          ...ctx,
          scale: typeof ctx.scale === 'string' && ctx.scale.trim() ? ctx.scale : 'CGM',
          galaxyName: typeof ctx.galaxyName === 'string' && ctx.galaxyName.trim() ? ctx.galaxyName : 'Active Target',
          suite: typeof ctx.suite === 'string' && ctx.suite.trim() ? ctx.suite : 'TNG50-1',
          redshift: Number.isFinite(ctx.redshift) ? ctx.redshift : 0,
          bKpc: Number.isFinite(ctx.bKpc) ? ctx.bKpc : 0,
          activeTab: typeof ctx.activeTab === 'string' && ctx.activeTab.trim() ? ctx.activeTab : 'spectra',
          topIons: Array.isArray(ctx.topIons) ? ctx.topIons : [],
        };
      }
    } catch {
      // fall through to safe defaults
    }
    return {
      scale: 'CGM',
      galaxyName: 'Subhalo 488530',
      suite: 'TNG50-1',
      redshift: 0,
      bKpc: 100,
      activeTab: 'spectra',
      topIons: [],
    };
  }

  private buildDom(): void {
    // Left-edge width resize handle
    this.resizeHandleEl = document.createElement('div');
    this.resizeHandleEl.className = 'ask-drawer-resize-handle';
    this.resizeHandleEl.setAttribute('role', 'separator');
    this.resizeHandleEl.setAttribute('aria-orientation', 'vertical');
    this.resizeHandleEl.setAttribute('aria-label', 'Resize Ask HaloSight drawer width');
    this.resizeHandleEl.setAttribute('aria-valuemin', String(ASK_DRAWER_MIN_WIDTH_PX));
    this.resizeHandleEl.setAttribute('aria-valuemax', String(ASK_DRAWER_MAX_WIDTH_PX));
    this.resizeHandleEl.setAttribute('aria-valuenow', String(this.currentWidthPx));
    this.resizeHandleEl.dataset.resizeHandle = 'ask-width';
    this.resizeHandleEl.tabIndex = 0;
    setElementCursor(this.resizeHandleEl, 'col-resize');

    // Header
    const header = document.createElement('div');
    header.className = 'ask-drawer-header';

    const badge = document.createElement('div');
    badge.className = 'ask-drawer-badge-icon';
    badge.setAttribute('aria-hidden', 'true');
    badge.innerHTML = renderShellGlassIcon('ask-ai', 22);

    const titleGroup = document.createElement('div');
    titleGroup.className = 'ask-drawer-title-group';

    const title = document.createElement('h2');
    title.className = 'ask-drawer-title';
    title.textContent = 'Ask HaloSight';

    const subtitle = document.createElement('p');
    subtitle.className = 'ask-drawer-subtitle';
    this.modePillEl = document.createElement('span');
    this.modePillEl.className = 'ask-mode-pill';
    this.modePillEl.setAttribute('data-ask-mode', 'local');
    this.modeDotEl = document.createElement('span');
    this.modeDotEl.className = 'ask-mode-dot';
    this.modeDotEl.setAttribute('aria-hidden', 'true');
    this.modeLabelEl = document.createElement('span');
    this.modeLabelEl.textContent = 'Local Physics';
    this.modePillEl.append(this.modeDotEl, this.modeLabelEl);

    this.quotaBadgeEl = document.createElement('span');
    this.quotaBadgeEl.className = 'ask-quota-pill';
    this.quotaBadgeEl.setAttribute('data-ask-quota', '');
    this.quotaBadgeEl.hidden = true;

    subtitle.append(this.modePillEl, this.quotaBadgeEl);

    titleGroup.append(title, subtitle);

    const actions = document.createElement('div');
    actions.className = 'ask-header-actions';

    if (this.onOpenWorkspace) {
      const workspaceBtn = document.createElement('button');
      workspaceBtn.type = 'button';
      workspaceBtn.className = 'ask-hdr-btn';
      workspaceBtn.setAttribute('data-ask-workspace', '');
      workspaceBtn.setAttribute('aria-label', 'Open AI Science Workspace');
      workspaceBtn.dataset.tooltip = 'Open Agent Dashboard (Tasks, Artifacts, Skills, Automations, BYO-AI)';
      workspaceBtn.textContent = 'Workspace';
      setElementCursor(workspaceBtn, 'pointer');
      workspaceBtn.addEventListener('click', () => {
        this.onOpenWorkspace?.();
      });
      actions.append(workspaceBtn);
    }

    this.clearBtnEl = document.createElement('button');
    this.clearBtnEl.type = 'button';
    this.clearBtnEl.className = 'ask-hdr-btn';
    this.clearBtnEl.setAttribute('data-ask-clear', '');
    this.clearBtnEl.setAttribute('aria-label', 'Clear conversation');
    this.clearBtnEl.dataset.tooltip = 'Clear conversation history';
    setElementCursor(this.clearBtnEl, 'pointer');
    const clearLabel = document.createElement('span');
    clearLabel.textContent = 'Clear';
    this.clearBtnEl.append(createSvgIcon('clear', 13), clearLabel);

    this.closeBtnEl = document.createElement('button');
    this.closeBtnEl.type = 'button';
    this.closeBtnEl.className = 'ask-hdr-btn is-icon-only';
    this.closeBtnEl.setAttribute('data-ask-close', '');
    this.closeBtnEl.setAttribute('aria-label', 'Close Ask drawer');
    this.closeBtnEl.dataset.tooltip = 'Close (Esc)';
    setElementCursor(this.closeBtnEl, 'pointer');
    this.closeBtnEl.appendChild(createSvgIcon('close', 14));

    actions.append(this.clearBtnEl, this.closeBtnEl);
    header.append(badge, titleGroup, actions);

    // Live context banner
    this.contextBannerEl = document.createElement('div');
    this.contextBannerEl.className = 'ask-context-banner';
    this.contextBannerEl.setAttribute('data-ask-context', '');
    this.contextBannerEl.setAttribute('aria-live', 'polite');

    // Conversation log & starter chips
    this.logEl = document.createElement('div');
    this.logEl.className = 'ask-log';
    this.logEl.setAttribute('data-ask-log', '');
    this.logEl.setAttribute('role', 'log');
    this.logEl.setAttribute('aria-live', 'polite');
    this.logEl.setAttribute('aria-relevant', 'additions');

    this.emptyEl = document.createElement('div');
    this.emptyEl.className = 'ask-empty';

    const lead = document.createElement('p');
    lead.className = 'ask-empty-lead';
    lead.textContent = 'Ask about the active sightline, ions, or detectability.';

    const chipHeading = document.createElement('h3');
    chipHeading.className = 'ask-empty-heading';
    chipHeading.textContent = 'Suggested';

    this.chipListEl = document.createElement('div');
    this.chipListEl.className = 'ask-chips';

    this.emptyEl.append(lead, chipHeading, this.chipListEl);
    this.logEl.appendChild(this.emptyEl);

    // Animated skeleton loader with phase progress
    this.skeletonEl = document.createElement('div');
    this.skeletonEl.className = 'ask-skeleton-card';
    this.skeletonEl.setAttribute('data-ask-skeleton', '');
    this.skeletonEl.setAttribute('role', 'status');
    this.skeletonEl.setAttribute('aria-live', 'polite');

    this.skeletonPhaseEl = document.createElement('div');
    this.skeletonPhaseEl.className = 'ask-skeleton-phase';
    this.skeletonPhaseEl.setAttribute('data-ask-phase', '');
    this.skeletonPhaseEl.textContent = ASK_LOADING_PHASES[0];

    const skLines = document.createElement('div');
    skLines.className = 'ask-skeleton-lines';
    skLines.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i++) {
      const line = document.createElement('div');
      line.className = 'ask-skeleton-line';
      skLines.appendChild(line);
    }
    this.skeletonEl.append(this.skeletonPhaseEl, skLines);

    // Composer form
    const composerWrap = document.createElement('div');
    composerWrap.className = 'ask-composer-wrap';

    this.formEl = document.createElement('form');
    this.formEl.className = 'ask-form';

    const inputLabel = document.createElement('label');
    inputLabel.className = 'ask-sr-only';
    inputLabel.htmlFor = 'ask-chat-input';
    inputLabel.textContent = 'Ask an astrophysics question';

    this.inputEl = document.createElement('textarea');
    this.inputEl.id = 'ask-chat-input';
    this.inputEl.className = 'ask-input';
    this.inputEl.rows = 1;
    this.inputEl.setAttribute('data-ask-input', '');
    this.inputEl.placeholder = 'Ask about sightlines, ions, or detectability…';

    this.sendBtnEl = document.createElement('button');
    this.sendBtnEl.type = 'submit';
    this.sendBtnEl.className = 'ask-send-btn';
    this.sendBtnEl.setAttribute('data-ask-send', '');
    this.sendBtnEl.setAttribute('aria-label', 'Send question');
    this.sendBtnEl.dataset.tooltip = 'Send question (Enter)';
    setElementCursor(this.sendBtnEl, 'pointer');
    this.sendBtnEl.appendChild(createSvgIcon('send', 14));

    this.formEl.append(inputLabel, this.inputEl, this.sendBtnEl);

    const footerHint = document.createElement('div');
    footerHint.className = 'ask-footer-hint';
    const leftHint = document.createElement('span');
    leftHint.textContent = 'Shift+Enter for newline';
    const rightHint = document.createElement('span');
    rightHint.textContent = 'Esc to close';
    footerHint.append(leftHint, rightHint);

    composerWrap.append(this.formEl, footerHint);

    this.el.append(this.resizeHandleEl, header, this.contextBannerEl, this.logEl, composerWrap);
    this.bindEvents();
  }

  private refreshStarterPrompts(ctx: AskStudioContext): void {
    const prompts = buildContextStarterPrompts(ctx);
    this.chipListEl.replaceChildren();
    this.chipButtons = prompts.map((promptText) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ask-chip';
      btn.setAttribute('data-ask-chip', '');
      btn.disabled = this.busy;
      setElementCursor(btn, this.busy ? 'not-allowed' : 'pointer');
      const labelSpan = document.createElement('span');
      labelSpan.textContent = promptText;
      const arrowSpan = document.createElement('span');
      arrowSpan.className = 'ask-chip-arrow';
      arrowSpan.setAttribute('aria-hidden', 'true');
      arrowSpan.textContent = '→';
      btn.append(labelSpan, arrowSpan);
      btn.addEventListener('click', () => {
        uisfx.play('select');
        void this.askQuestion(promptText);
      });
      this.chipListEl.appendChild(btn);
      return btn;
    });
  }

  private applyDrawerWidthPx(widthPx: number): void {
    const vpWidth = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1440;
    const clamped = clampAskDrawerWidthPx(widthPx, vpWidth);
    this.currentWidthPx = clamped;
    this.el.style.width = `${clamped}px`;
    this.el.dataset.askWidthPx = String(clamped);
    this.resizeHandleEl?.setAttribute('aria-valuenow', String(clamped));
  }

  private bindEvents(): void {
    this.resizeHandleEl?.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      this.activeResizeCleanup?.();
      const startX = e.clientX;
      const rectWidth =
        typeof this.el.getBoundingClientRect === 'function' ? this.el.getBoundingClientRect().width : 0;
      const startWidth = rectWidth > 0 ? rectWidth : this.currentWidthPx;

      this.resizeHandleEl.classList.add('is-resizing');
      lockGlobalCursor('col-resize');
      try {
        this.resizeHandleEl.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore in headless/mock DOM
      }

      const onMove = (moveEv: PointerEvent) => {
        const delta = startX - moveEv.clientX;
        this.applyDrawerWidthPx(startWidth + delta);
      };

      const finish = () => {
        if (!this.activeResizeCleanup) return;
        this.activeResizeCleanup = null;
        this.resizeHandleEl.classList.remove('is-resizing');
        lockGlobalCursor(null);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        window.removeEventListener('blur', finish);
      };

      this.activeResizeCleanup = finish;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
    });

    this.resizeHandleEl?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const step = e.shiftKey ? 48 : 24;
        const delta = e.key === 'ArrowLeft' ? step : -step;
        this.applyDrawerWidthPx(this.currentWidthPx + delta);
      }
    });

    const autoGrow = () => {
      this.inputEl.style.height = 'auto';
      const nextH = computeComposerHeightPx(this.inputEl.scrollHeight, MAX_COMPOSER_HEIGHT_PX);
      this.inputEl.style.height = `${nextH}px`;
      this.inputEl.style.overflowY =
        this.inputEl.scrollHeight > MAX_COMPOSER_HEIGHT_PX ? 'auto' : 'hidden';
    };

    this.inputEl.addEventListener('input', autoGrow);
    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.formEl.requestSubmit();
      }
    });

    this.formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.inputEl.value.trim();
      if (!text || this.busy) return;
      this.inputEl.value = '';
      autoGrow();
      void this.askQuestion(text);
    });

    this.clearBtnEl.addEventListener('click', () => {
      if (this.busy) return;
      uisfx.play('click');
      this.clearConversation();
    });

    this.closeBtnEl.addEventListener('click', () => {
      this.close();
    });

    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        // Escape that cancels an IME composition belongs to the input method, not the drawer.
        // stopPropagation keeps the global Escape handler (modalManager) from closing the drawer instead.
        if (e.isComposing || e.keyCode === 229) {
          e.stopPropagation();
          return;
        }
        consumeEscapeEvent(e);
        this.close();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = Array.from(this.el.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (node) => !node.hasAttribute('disabled') && node.offsetParent !== null,
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });
  }

  private refreshContextBanner(): AskStudioContext {
    const ctx = this.safeGetContext();
    this.contextBannerEl.replaceChildren();

    const kicker = document.createElement('span');
    kicker.className = 'ask-ctx-kicker';
    kicker.textContent = 'Context:';

    const scaleBadge = document.createElement('span');
    scaleBadge.className = 'ask-ctx-scale';
    scaleBadge.textContent = ctx.scale.toUpperCase();

    const sep1 = document.createElement('span');
    sep1.className = 'ask-ctx-sep';
    sep1.setAttribute('aria-hidden', 'true');

    const galaxySpan = document.createElement('span');
    galaxySpan.className = 'ask-ctx-item';
    galaxySpan.textContent = ctx.galaxyName;
    galaxySpan.dataset.tooltip = `${ctx.galaxyName} (${ctx.suite}, z = ${formatRedshift(ctx.redshift)})`;

    const sep2 = document.createElement('span');
    sep2.className = 'ask-ctx-sep';
    sep2.setAttribute('aria-hidden', 'true');

    const bSpan = document.createElement('span');
    bSpan.className = 'ask-ctx-metric mono';
    bSpan.textContent = formatImpactDistance(ctx);

    this.contextBannerEl.append(
      kicker,
      document.createTextNode(' '),
      scaleBadge,
      document.createTextNode('  '),
      sep1,
      document.createTextNode('  '),
      galaxySpan,
      document.createTextNode('  '),
      sep2,
      document.createTextNode('  '),
      bSpan,
    );

    if (ctx.redshift > 0) {
      const sep3 = document.createElement('span');
      sep3.className = 'ask-ctx-sep';
      sep3.setAttribute('aria-hidden', 'true');
      const zSpan = document.createElement('span');
      zSpan.className = 'ask-ctx-metric mono';
      zSpan.textContent = `z = ${formatRedshift(ctx.redshift)}`;
      this.contextBannerEl.append(
        document.createTextNode('  '),
        sep3,
        document.createTextNode('  '),
        zSpan,
      );
    }

    if (this.history.length === 0) {
      this.refreshStarterPrompts(ctx);
    }

    return ctx;
  }

  private syncModeIndicator(): void {
    if (this.remoteAvailable && this.apiBase !== null) {
      this.modeDotEl.classList.add('is-remote');
      this.modePillEl.classList.add('is-remote');
      this.modePillEl.setAttribute('data-ask-mode', 'claude');
      this.modePillEl.dataset.tooltip = 'Connected to Claude AI backend';
      this.modeLabelEl.textContent = 'Claude AI';
      if (this.quota && this.quota.clientDailyLimit > 0) {
        const remaining = Math.max(0, this.quota.clientDailyLimit - this.quota.clientDailyUsed);
        this.quotaBadgeEl.textContent = `${remaining}/${this.quota.clientDailyLimit} today`;
        const burstText =
          typeof this.quota.burstRemaining === 'number' && typeof this.quota.burstLimit === 'number'
            ? `, burst ${this.quota.burstRemaining}/${this.quota.burstLimit}`
            : '';
        this.quotaBadgeEl.dataset.tooltip = `Remaining daily Claude AI requests (${this.quota.clientDailyUsed} of ${this.quota.clientDailyLimit} used today${burstText})`;
        this.quotaBadgeEl.hidden = false;
      } else {
        this.quotaBadgeEl.hidden = true;
      }
    } else {
      this.modeDotEl.classList.remove('is-remote');
      this.modePillEl.classList.remove('is-remote');
      this.modePillEl.setAttribute('data-ask-mode', 'local');
      this.modePillEl.dataset.tooltip =
        'Local Physics mode. Set ANTHROPIC_API_KEY on the server or configure a BYO-AI provider in Agent Workspace to enable Claude AI.';
      this.modeLabelEl.textContent = 'Local Physics';
      this.quotaBadgeEl.hidden = true;
    }
  }

  private setLoadingPhase(label: string): void {
    this.skeletonPhaseEl.textContent = label;
  }

  private scheduleTimer(fn: () => void, ms: number): number | null {
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      return window.setTimeout(fn, ms);
    }
    if (typeof setTimeout === 'function') {
      return Number(setTimeout(fn, ms));
    }
    return null;
  }

  private cancelTimer(id: number): void {
    if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(id);
    } else if (typeof clearTimeout === 'function') {
      clearTimeout(id);
    }
  }

  private scheduleButtonFeedback(btn: HTMLElement, onReset: () => void, ms = 1500): void {
    const prev = this.btnFeedbackTimers?.get(btn);
    if (prev !== undefined) {
      this.cancelTimer(prev);
      this.feedbackTimers?.delete(prev);
    }
    let timerId: number | null = null;
    timerId = this.scheduleTimer(() => {
      if (timerId !== null) {
        this.feedbackTimers?.delete(timerId);
        if (this.btnFeedbackTimers?.get(btn) === timerId) {
          this.btnFeedbackTimers.delete(btn);
        }
      }
      if (!this.destroyed) {
        onReset();
      }
    }, ms);
    if (timerId !== null) {
      this.feedbackTimers?.add(timerId);
      this.btnFeedbackTimers?.set(btn, timerId);
    }
  }

  private clearFeedbackTimers(): void {
    if (!this.feedbackTimers) return;
    for (const id of this.feedbackTimers) {
      this.cancelTimer(id);
    }
    this.feedbackTimers.clear();
  }

  private clearPhaseTimers(): void {
    if (!this.phaseTimers) return;
    for (const id of this.phaseTimers) {
      this.cancelTimer(id);
    }
    this.phaseTimers = [];
  }

  private cancelOpenRaf(): void {
    if (this.openRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.openRafId);
      }
      this.openRafId = null;
    }
  }

  private abortProbe(): void {
    if (this.probeTimer !== null) {
      this.cancelTimer(this.probeTimer);
      this.probeTimer = null;
    }
    const ctrl = this.probeController;
    this.probeController = null;
    ctrl?.abort();
  }

  private startLoadingPhases(): void {
    this.clearPhaseTimers();
    this.setLoadingPhase(ASK_LOADING_PHASES[0]);
    const t1 = this.scheduleTimer(() => {
      if (this.busy && !this.destroyed) this.setLoadingPhase(ASK_LOADING_PHASES[1]);
    }, 900);
    const t2 = this.scheduleTimer(() => {
      if (this.busy && !this.destroyed) this.setLoadingPhase(ASK_LOADING_PHASES[2]);
    }, 2200);
    if (t1 !== null) this.phaseTimers.push(t1);
    if (t2 !== null) this.phaseTimers.push(t2);
  }

  private setBusy(next: boolean): void {
    this.busy = next;
    this.inputEl.disabled = next;
    this.sendBtnEl.disabled = next;
    this.clearBtnEl.disabled = next;
    setElementCursor(this.sendBtnEl, next ? 'not-allowed' : 'pointer');
    setElementCursor(this.clearBtnEl, next ? 'not-allowed' : 'pointer');
    for (const chip of this.chipButtons) {
      chip.disabled = next;
      setElementCursor(chip, next ? 'not-allowed' : 'pointer');
    }
    this.sendBtnEl.setAttribute('aria-busy', String(next));
    if (next) {
      this.startLoadingPhases();
      if (!this.skeletonEl.isConnected) {
        this.logEl.appendChild(this.skeletonEl);
      }
      this.logEl.scrollTop = this.logEl.scrollHeight;
    } else {
      this.clearPhaseTimers();
      this.skeletonEl.remove();
    }
  }

  private pruneLogMessages(): void {
    if (typeof this.logEl.querySelectorAll !== 'function') return;
    const nodes = Array.from(this.logEl.querySelectorAll('.ask-msg'));
    const overflow = nodes.length - MAX_LOG_MESSAGES;
    for (let i = 0; i < overflow; i++) {
      nodes[i]?.remove();
    }
  }

  private appendUserMessage(text: string): void {
    this.emptyEl.remove();
    const bubble = document.createElement('div');
    bubble.className = 'ask-msg ask-msg-user';
    bubble.setAttribute('data-ask-msg', 'user');
    bubble.textContent = text;
    this.logEl.insertBefore(bubble, this.skeletonEl.isConnected ? this.skeletonEl : null);
    this.pruneLogMessages();
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  private formatReplyPlainText(reply: AskReplyBlock): string {
    const sections: string[] = [];
    if (reply.heading) sections.push(reply.heading);
    for (const p of reply.paragraphs) {
      if (p.trim()) sections.push(p.trim());
    }
    if (reply.points && reply.points.length > 0) {
      sections.push(reply.points.map((pt) => `${pt.label}: ${pt.detail}`).join('\n'));
    }
    if (reply.note) sections.push(reply.note);
    // A notice-only bubble (a stopped turn) copies its notice rather than nothing.
    if (sections.length === 0 && reply.notice) sections.push(reply.notice);
    return sections.join('\n\n');
  }

  private appendBotMessage(reply: AskReplyBlock, sourceQuestion?: string): void {
    this.emptyEl.remove();
    const bubble = document.createElement('div');
    bubble.className = 'ask-msg ask-msg-bot';
    bubble.setAttribute('data-ask-msg', 'assistant');

    if (reply.notice) {
      const noticeEl = document.createElement('p');
      noticeEl.className = 'ask-msg-notice';
      noticeEl.setAttribute('data-ask-notice', '');
      noticeEl.textContent = reply.notice;
      bubble.appendChild(noticeEl);
    }

    if (reply.toolBadges && reply.toolBadges.length > 0) {
      const badges = document.createElement('div');
      badges.className = 'ask-tool-badges';
      for (const badgeText of reply.toolBadges) {
        const pill = document.createElement('span');
        pill.className = 'ask-tool-pill';
        pill.textContent = badgeText;
        badges.appendChild(pill);
      }
      bubble.appendChild(badges);
    }

    if (reply.heading) {
      const h = document.createElement('h3');
      h.className = 'ask-msg-heading';
      h.innerHTML = formatInlineLatexHtml(reply.heading);
      bubble.appendChild(h);
    }

    for (const para of reply.paragraphs) {
      if (!para.trim()) continue;
      appendMarkdownParagraph(bubble, para);
    }

    if (reply.points && reply.points.length > 0) {
      const list = document.createElement('div');
      list.className = 'ask-msg-points';
      for (const item of reply.points) {
        const row = document.createElement('div');
        row.className = 'ask-msg-point';
        const lbl = document.createElement('span');
        lbl.className = 'ask-msg-point-label';
        lbl.innerHTML = formatInlineLatexHtml(item.label);
        const det = document.createElement('span');
        det.className = 'ask-msg-point-detail';
        det.innerHTML = formatInlineLatexHtml(item.detail);
        row.append(lbl, det);
        list.appendChild(row);
      }
      bubble.appendChild(list);
    }

    if (reply.citations && reply.citations.length > 0) {
      const cites = document.createElement('div');
      cites.className = 'ask-msg-citations';
      cites.setAttribute('aria-label', 'Primary literature citations');
      const seenEntryIds = new Set<string>();
      let externalBackground: LiteratureEntry['lodestoneRef'] | undefined;

      for (const cite of reply.citations) {
        const resolved = resolveCitation(cite);
        if (resolved.length === 0) {
          const pill = document.createElement('span');
          pill.className = 'ask-cite-pill';
          pill.textContent = cite;
          cites.appendChild(pill);
          continue;
        }

        for (const entry of resolved) {
          if (seenEntryIds.has(entry.id)) continue;
          seenEntryIds.add(entry.id);
          if (!externalBackground && entry.lodestoneRef) {
            externalBackground = entry.lodestoneRef;
          }

          const chip = document.createElement('span');
          chip.className = 'ask-cite-chip';
          chip.setAttribute('data-ask-cite-id', entry.id);

          const link = document.createElement('a');
          link.className = 'ask-cite-link';
          link.href = buildAdsAbstractUrl(entry.bibcode);
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.setAttribute('data-ask-cite-ads', entry.bibcode);
          link.dataset.tooltip = `Open ${entry.shortLabel} (${entry.bibcode}) on NASA ADS`;
          const linkText = document.createElement('span');
          linkText.textContent = entry.shortLabel;
          link.append(linkText, createSvgIcon('external', 10));

          const bibBtn = document.createElement('button');
          bibBtn.type = 'button';
          bibBtn.className = 'ask-cite-bib-btn';
          setElementCursor(bibBtn, 'pointer');
          bibBtn.setAttribute('data-ask-cite-bibtex', entry.bibtexKey);
          bibBtn.setAttribute('aria-label', `Copy BibTeX for ${entry.shortLabel}`);
          bibBtn.dataset.tooltip = `Copy NASA ADS BibTeX (${entry.bibtexKey})`;
          bibBtn.textContent = 'BibTeX';
          bibBtn.addEventListener('click', () => {
            uisfx.play('click');
            void copyTextToClipboard(entry.bibtex).then((ok) => {
              if (!ok || this.destroyed) return;
              bibBtn.classList.add('is-copied');
              bibBtn.textContent = 'Copied';
              this.scheduleButtonFeedback(bibBtn, () => {
                bibBtn.classList.remove('is-copied');
                bibBtn.textContent = 'BibTeX';
              });
            });
          });

          chip.append(link, bibBtn);
          cites.appendChild(chip);
        }
      }

      if (externalBackground) {
        const extLink = document.createElement('a');
        extLink.className = 'ask-cite-ext-ref';
        extLink.href = buildLodestoneUrl(externalBackground.slug);
        extLink.target = '_blank';
        extLink.rel = 'noopener noreferrer';
        extLink.setAttribute('data-ask-cite-lodestone', externalBackground.slug);
        extLink.dataset.tooltip = 'External third-party alpha background reading on lodestone.wiki';
        const extText = document.createElement('span');
        extText.textContent = 'External: Lodestone (alpha)';
        extLink.append(extText, createSvgIcon('external', 10));
        cites.appendChild(extLink);
      }

      bubble.appendChild(cites);
    }

    if (reply.actions && reply.actions.length > 0) {
      const row = document.createElement('div');
      row.className = 'ask-msg-actions';
      for (const act of reply.actions) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ask-action-btn';
        setElementCursor(btn, 'pointer');
        if (act.attr) {
          btn.setAttribute('data-ask-action', act.attr);
        }
        btn.textContent = act.label;
        btn.addEventListener('click', () => {
          uisfx.play('select');
          this.onNavigate?.(act.action);
        });
        row.appendChild(btn);
      }
      bubble.appendChild(row);
    }

    if (reply.note) {
      const noteEl = document.createElement('p');
      noteEl.className = 'ask-msg-note';
      noteEl.innerHTML = formatInlineLatexHtml(reply.note);
      bubble.appendChild(noteEl);
    }

    const metaRow = document.createElement('div');
    metaRow.className = 'ask-msg-meta';

    const draftTag = document.createElement('span');
    draftTag.className = 'ask-draft-tag';
    draftTag.setAttribute('data-ask-draft', '');
    draftTag.textContent = 'AI draft';

    const tools = document.createElement('div');
    tools.className = 'ask-msg-tools';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'ask-meta-btn';
    setElementCursor(copyBtn, 'pointer');
    copyBtn.setAttribute('data-ask-copy', '');
    copyBtn.setAttribute('aria-label', 'Copy response');
    const copyLabel = document.createElement('span');
    copyLabel.textContent = 'Copy';
    copyBtn.append(createSvgIcon('copy', 12), copyLabel);
    copyBtn.addEventListener('click', () => {
      const plain = this.formatReplyPlainText(reply);
      uisfx.play('click');
      // Clipboard API is missing on plain-http LAN origins; report what really happened.
      void copyTextToClipboard(plain).then((ok) => {
        if (this.destroyed) return;
        copyBtn.classList.toggle('is-copied', ok);
        copyLabel.textContent = ok ? 'Copied' : 'Copy failed';
        this.scheduleButtonFeedback(copyBtn, () => {
          copyBtn.classList.remove('is-copied');
          copyLabel.textContent = 'Copy';
        });
      });
    });
    tools.appendChild(copyBtn);

    if (sourceQuestion && sourceQuestion.trim()) {
      const reaskBtn = document.createElement('button');
      reaskBtn.type = 'button';
      reaskBtn.className = 'ask-meta-btn';
      setElementCursor(reaskBtn, 'pointer');
      reaskBtn.setAttribute('data-ask-reask', '');
      reaskBtn.setAttribute('aria-label', 'Re-ask question');
      const reaskLabel = document.createElement('span');
      reaskLabel.textContent = 'Re-ask';
      reaskBtn.append(createSvgIcon('reask', 12), reaskLabel);
      reaskBtn.addEventListener('click', () => {
        if (this.busy) return;
        uisfx.play('select');
        void this.askQuestion(sourceQuestion);
      });
      tools.appendChild(reaskBtn);
    }

    const undo = reply.undo;
    if (undo) {
      this.undoBtnEl?.remove();
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'ask-meta-btn';
      setElementCursor(undoBtn, 'pointer');
      undoBtn.setAttribute('data-ask-undo', '');
      undoBtn.setAttribute('aria-label', 'Undo assistant changes');
      undoBtn.dataset.tooltip = 'Restore the object, sightline, instrument and view from before this answer';
      const undoLabel = document.createElement('span');
      undoLabel.textContent = 'Undo';
      undoBtn.append(createSvgIcon('undo', 12), undoLabel);
      undoBtn.addEventListener('click', () => {
        if (this.undoBtnEl !== undoBtn) return;
        undo.restore();
        uisfx.play('click');
        undoBtn.disabled = true;
        undoLabel.textContent = 'Undone';
        this.undoBtnEl = null;
      });
      tools.appendChild(undoBtn);
      this.undoBtnEl = undoBtn;
    }

    metaRow.append(draftTag, tools);
    bubble.appendChild(metaRow);

    this.logEl.insertBefore(bubble, this.skeletonEl.isConnected ? this.skeletonEl : null);
    this.pruneLogMessages();
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  private clearConversation(): void {
    this.clearFeedbackTimers();
    this.history = [];
    this.remoteHistory = [];
    this.undoBtnEl = null;
    this.logEl.replaceChildren(this.emptyEl);
    this.refreshContextBanner();
    this.inputEl.focus();
  }

  private applyQuotaPayload(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const q = raw as Record<string, unknown>;
    const used = q.client_daily_used;
    const limit = q.client_daily_limit;
    if (typeof used !== 'number' || !Number.isFinite(used)) return;
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return;
    const optNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    this.quota = {
      clientDailyUsed: Math.max(0, Math.trunc(used)),
      clientDailyLimit: Math.max(1, Math.trunc(limit)),
      globalDailyUsed: optNum(q.global_daily_used),
      globalDailyLimit: optNum(q.global_daily_limit),
      burstRemaining: optNum(q.burst_remaining),
      burstLimit: optNum(q.burst_limit),
      perHourLimit: optNum(q.per_hour_limit),
    };
  }

  private async probeRemoteEndpoint(force = false, turnSignal?: AbortSignal): Promise<boolean> {
    if (this.destroyed || turnSignal?.aborted) {
      return false;
    }
    if (this.apiBase === null) {
      this.remoteAvailable = false;
      this.remoteChecked = true;
      this.syncModeIndicator();
      return false;
    }
    if (this.remoteChecked && !force) return this.remoteAvailable;
    this.abortProbe();
    this.remoteChecked = true;
    const controller = new AbortController();
    this.probeController = controller;
    const timer = this.scheduleTimer(() => controller.abort(), 3000);
    this.probeTimer = timer;
    const onTurnAbort = () => {
      if (this.probeTimer === timer && timer !== null) {
        this.probeTimer = null;
      }
      if (timer !== null) this.cancelTimer(timer);
      controller.abort();
    };
    if (turnSignal) {
      if (turnSignal.aborted) {
        onTurnAbort();
      } else {
        turnSignal.addEventListener('abort', onTurnAbort, { once: true });
      }
    }
    try {
      const statusRes = await this.fetchImpl(`${this.apiBase}/api/chat/status`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (controller.signal.aborted || this.destroyed) return false;
      if (statusRes.ok) {
        const parsed = await readChatResponsePayload(statusRes, controller.signal, MAX_PROBE_RESPONSE_BYTES);
        if (controller.signal.aborted || this.destroyed || this.probeController !== controller) return false;
        const data = parsed.ok && parsed.payload && typeof parsed.payload === 'object' && !Array.isArray(parsed.payload)
          ? (parsed.payload as Record<string, unknown>)
          : {};
        this.remoteAvailable = Boolean(data.enabled);
        this.applyQuotaPayload(data);
        return this.remoteAvailable;
      }

      const healthRes = await this.fetchImpl(`${this.apiBase}/api/health`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (controller.signal.aborted || this.destroyed) return false;
      if (healthRes.ok) {
        const parsed = await readChatResponsePayload(healthRes, controller.signal, MAX_PROBE_RESPONSE_BYTES);
        if (controller.signal.aborted || this.destroyed || this.probeController !== controller) return false;
        const data = parsed.ok && parsed.payload && typeof parsed.payload === 'object' && !Array.isArray(parsed.payload)
          ? (parsed.payload as { chat?: { claude?: boolean } })
          : {};
        this.remoteAvailable = Boolean(data?.chat?.claude);
      } else {
        this.remoteAvailable = false;
      }
    } catch {
      if (this.probeController === controller && !this.destroyed) {
        this.remoteAvailable = false;
      }
    } finally {
      if (timer !== null) this.cancelTimer(timer);
      if (this.probeTimer === timer) this.probeTimer = null;
      turnSignal?.removeEventListener('abort', onTurnAbort);
      if (this.probeController === controller) {
        this.probeController = null;
        if (!this.destroyed) {
          this.syncModeIndicator();
        }
      }
    }
    return this.remoteAvailable;
  }

  private async postChatTurn(
    messages: RemoteMessage[],
    turnSignal: AbortSignal,
  ): Promise<{
    res: Response;
    payload: unknown;
    readError?: 'aborted' | 'too_large' | 'invalid_json' | 'stream_error';
    readDetail?: string;
  }> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = this.scheduleTimer(() => {
      timedOut = true;
      controller.abort();
    }, REMOTE_TIMEOUT_MS);
    const onTurnAbort = () => {
      if (timer !== null) this.cancelTimer(timer);
      controller.abort();
    };
    if (turnSignal.aborted) {
      onTurnAbort();
    } else {
      turnSignal.addEventListener('abort', onTurnAbort, { once: true });
    }
    try {
      const res = await this.fetchImpl(`${this.apiBase}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages }),
        signal: controller.signal,
      });
      // Read the body while the timer and turn abort are still armed; a stalled body must not hang the turn.
      const parsed = await readChatResponsePayload(res, controller.signal, MAX_REMOTE_RESPONSE_BYTES);
      if (timedOut && !turnSignal.aborted) {
        throw Object.assign(new Error('Request timed out'), { isTimeout: true });
      }
      if (parsed.ok) {
        return { res, payload: parsed.payload };
      }
      return { res, payload: null, readError: parsed.error, readDetail: parsed.detail };
    } catch (err) {
      if (timedOut && !turnSignal.aborted) {
        throw Object.assign(new Error('Request timed out'), { isTimeout: true });
      }
      throw err;
    } finally {
      if (timer !== null) this.cancelTimer(timer);
      turnSignal.removeEventListener('abort', onTurnAbort);
    }
  }

  private async queryRemoteEndpoint(
    question: string,
    ctx: AskStudioContext,
    turnSignal: AbortSignal,
    turn: AskTurnRecord = { tools: [], snapshot: null },
  ): Promise<RemoteQueryOutcome> {
    if (turnSignal.aborted) {
      return { kind: 'aborted' };
    }
    if (this.apiBase === null || !this.remoteAvailable) {
      return { kind: 'unavailable' };
    }

    const prefix = buildContextSnapshotPrefix(ctx);
    const working: RemoteMessage[] = [
      ...trimRemoteHistory(this.remoteHistory, 12),
      { role: 'user', content: `${prefix}\n${question}` },
    ];
    const executedTools = turn.tools;
    let droppedHistory = false;

    try {
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        if (turnSignal.aborted) return { kind: 'aborted' };
        working.splice(0, working.length, ...fitRemoteMessages(working));
        const { res, payload: body, readError, readDetail } = await this.postChatTurn(working, turnSignal);
        if (turnSignal.aborted || readError === 'aborted') return { kind: 'aborted' };
        if (res.status === 429 || res.status === 503) {
          const retryHeader = res.headers?.get?.('retry-after');
          const parsedRetry = retryHeader ? Number.parseInt(retryHeader, 10) : NaN;
          const retryAfterSec =
            Number.isFinite(parsedRetry) && parsedRetry > 0
              ? Math.min(MAX_RETRY_AFTER_SEC, parsedRetry)
              : res.status === 429
                ? 30
                : 5;
          const errJson = body && typeof body === 'object' && !Array.isArray(body) ? (body as { detail?: string }) : null;
          return {
            kind: 'rate_limited',
            status: res.status,
            retryAfterSec,
            detail: typeof errJson?.detail === 'string' ? errJson.detail : undefined,
          };
        }
        if (!res.ok) {
          const errJson = body && typeof body === 'object' && !Array.isArray(body)
            ? (body as { detail?: string; error?: string })
            : null;
          const detail =
            typeof errJson?.detail === 'string'
              ? errJson.detail
              : typeof errJson?.error === 'string'
                ? errJson.error
                : '';
          const turnStart = working.findIndex(isPlainUserTurn);
          const revIdx = [...working].reverse().findIndex(isPlainUserTurn);
          const lastQuestion = revIdx >= 0 ? working.length - 1 - revIdx : -1;
          if (!droppedHistory && isRemoteSizeError(res.status, detail) && turnStart >= 0 && lastQuestion > turnStart) {
            // Too much history: forget earlier turns and resend this one; tools that ran are not re-run.
            droppedHistory = true;
            this.remoteHistory = [];
            working.splice(0, lastQuestion);
            round -= 1;
            continue;
          }
          return {
            kind: 'error',
            reason: `Claude AI request failed (HTTP ${res.status}${detail ? `: ${detail.slice(0, 240)}` : ''}).`,
            markUnavailable: res.status === 401 || res.status === 403 || res.status >= 500,
          };
        }

        if (readError === 'too_large') {
          return {
            kind: 'error',
            reason: 'Claude AI response exceeded the size limit.',
          };
        }
        if (readError === 'stream_error') {
          return {
            kind: 'error',
            reason: readDetail ? `Claude AI stream failed: ${readDetail.slice(0, 240)}.` : 'Claude AI stream failed.',
          };
        }

        const payload = body && typeof body === 'object' && !Array.isArray(body)
          ? (body as {
              content?: Array<Record<string, unknown>>;
              stop_reason?: string | null;
              answer?: string;
              quota?: Record<string, unknown>;
            })
          : null;
        if (turnSignal.aborted) return { kind: 'aborted' };
        if (!payload) {
          return {
            kind: 'error',
            reason: 'Claude AI returned an invalid JSON response.',
          };
        }

        if (payload.quota) {
          this.applyQuotaPayload(payload.quota);
          this.syncModeIndicator();
        }

        const blocks: RemoteContentBlock[] = [];
        let toolUseCount = 0;
        if (Array.isArray(payload.content)) {
          for (const rawBlock of payload.content.slice(0, MAX_CONTENT_BLOCKS)) {
            if (!rawBlock || typeof rawBlock !== 'object' || Array.isArray(rawBlock)) continue;
            const bType = rawBlock.type;
            if (bType === 'text' && typeof rawBlock.text === 'string') {
              blocks.push({ type: 'text', text: rawBlock.text });
            } else if (
              bType === 'tool_use' &&
              toolUseCount < MAX_TOOL_CALLS_PER_ROUND &&
              typeof rawBlock.id === 'string' &&
              rawBlock.id.trim().length > 0 &&
              rawBlock.id.length <= 256 &&
              typeof rawBlock.name === 'string' &&
              rawBlock.name.trim().length > 0 &&
              rawBlock.name.length <= 128 &&
              rawBlock.input &&
              typeof rawBlock.input === 'object' &&
              !Array.isArray(rawBlock.input)
            ) {
              toolUseCount += 1;
              blocks.push({
                type: 'tool_use',
                id: rawBlock.id,
                name: rawBlock.name,
                input: rawBlock.input as Record<string, unknown>,
              });
            } else if (
              bType === 'thinking' &&
              typeof rawBlock.thinking === 'string' &&
              typeof rawBlock.signature === 'string'
            ) {
              blocks.push({
                type: 'thinking',
                thinking: rawBlock.thinking,
                signature: rawBlock.signature,
              });
            } else if (bType === 'redacted_thinking' && typeof rawBlock.data === 'string') {
              blocks.push({ type: 'redacted_thinking', data: rawBlock.data });
            }
          }
        }

        const toolUseBlocks = blocks.filter(
          (b): b is Extract<RemoteContentBlock, { type: 'tool_use' }> => b.type === 'tool_use',
        );

        if (payload.stop_reason === 'tool_use' && toolUseBlocks.length > 0 && round < MAX_TOOL_ROUNDS) {
          if (turnSignal.aborted) return { kind: 'aborted' };
          this.setLoadingPhase('Inspecting spectra…');
          working.push({ role: 'assistant', content: blocks });
          const toolResults: RemoteContentBlock[] = [];
          for (const tu of toolUseBlocks) {
            if (turnSignal.aborted) return { kind: 'aborted' };
            turn.snapshot ??= this.snapshotState?.() ?? null;
            executedTools.push(describeToolAction(tu.name, tu.input));
            let resultObj: Record<string, unknown>;
            let isError = false;
            if (this.onToolCall) {
              try {
                resultObj = await this.onToolCall(tu.name, tu.input);
              } catch (err) {
                isError = true;
                resultObj = {
                  ok: false,
                  error: err instanceof Error ? err.message : 'Tool execution failed',
                };
              }
            } else {
              isError = true;
              resultObj = { ok: false, error: `Tool ${tu.name} is not wired in this view` };
            }
            if (turnSignal.aborted) return { kind: 'aborted' };
            const serialized = safeSerializeToolResult(resultObj ?? { ok: true }, 7800);
            toolResults.push({
              type: 'tool_result',
              tool_use_id: tu.id,
              content: serialized,
              ...(isError ? { is_error: true } : {}),
            });
          }
          working.push({ role: 'user', content: toolResults });
          this.refreshContextBanner();
          continue;
        }

        let text = blocks
          .filter((b): b is Extract<RemoteContentBlock, { type: 'text' }> => b.type === 'text')
          .map((b) => b.text)
          .join('\n\n')
          .trim();
        if (!text && typeof payload.answer === 'string') {
          text = payload.answer.trim();
        }
        if (!text) {
          return {
            kind: 'error',
            reason: 'Claude AI returned an empty response.',
          };
        }

        const wasTextTruncated = text.length > MAX_ASSISTANT_MESSAGE_CHARS;
        if (wasTextTruncated) {
          text = `${text.slice(0, MAX_ASSISTANT_MESSAGE_CHARS).trimEnd()}\n\n[Response truncated at size limit]`;
        }

        const finalAssistantContent: string | RemoteContentBlock[] =
          !wasTextTruncated && blocks.length > 0 && toolUseBlocks.length === 0 ? blocks : text;
        working.push({ role: 'assistant', content: finalAssistantContent });

        const wantsExplainerAction =
          /\b(how (are|is).*(spectr|sightline|mock)|synthetic spectr|make.*spectr|salsa|voronoi|ray-?trac|voigt|explainer)\b/i.test(
            question,
          );
        return {
          kind: 'ok',
          reply: {
            toolBadges: executedTools.length > 0 ? executedTools : undefined,
            paragraphs: splitMarkdownBlocks(text),
            actions: wantsExplainerAction
              ? [
                  {
                    label: 'Open Interactive Explainer →',
                    action: { openExplainer: true },
                    attr: 'open-explainer',
                  },
                ]
              : undefined,
          },
          nextHistory: trimRemoteHistory(working, 16),
        };
      }
      return {
        kind: 'error',
        reason: 'Claude AI reached the maximum tool-use rounds without a final answer.',
      };
    } catch (err) {
      if (turnSignal.aborted) {
        return { kind: 'aborted' };
      }
      if (err && typeof err === 'object' && 'isTimeout' in err && (err as { isTimeout?: boolean }).isTimeout) {
        return {
          kind: 'error',
          reason: 'Claude AI request timed out.',
        };
      }
      return {
        kind: 'error',
        reason: 'Could not reach the Claude AI endpoint.',
        markUnavailable: true,
      };
    }
  }

  private focusTrap: ModalFocusTrap | null = null;

  /**
   * Document-level Escape fallback while the drawer is open (e.g. if focus has not yet entered
   * the drawer). Checks IME composition BEFORE consuming the event so cancelling an IME
   * composition never gets swallowed by preventDefault().
   */
  private readonly onDocumentKeyDown = (e: KeyboardEvent): void => {
    if (!this.opened || e.defaultPrevented || e.key !== 'Escape') return;
    if (e.isComposing || e.keyCode === 229) return;
    if (hasOpenModalOverlay(this.el)) return;
    consumeEscapeEvent(e);
    this.close();
  };

  open(): void {
    if (this.destroyed) return;
    if (this.opened) {
      this.refreshContextBanner();
      this.inputEl.focus();
      return;
    }
    this.openerEl = resolveModalOpenerElement(
      document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );
    this.opened = true;
    this.refreshContextBanner();
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
    document.addEventListener('keydown', this.onDocumentKeyDown);
    uisfx.play('popover-open');
    if (this.apiBase !== null) {
      void this.probeRemoteEndpoint(true);
    }
    this.cancelOpenRaf();
    if (typeof requestAnimationFrame === 'function') {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null;
        if (this.opened && !this.destroyed) {
          this.inputEl.focus({ preventScroll: true });
        }
      });
    }
  }

  close(): void {
    this.activeResizeCleanup?.();
    this.cancelOpenRaf();
    this.abortProbe();
    if (!this.opened) return;
    document.removeEventListener('keydown', this.onDocumentKeyDown);
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.opened = false;
    this.activeTurnController?.abort();
    this.activeTurnController = null;
    if (this.busy) {
      this.setBusy(false);
    } else {
      this.clearPhaseTimers();
    }
    this.el.classList.remove('open');
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    uisfx.play('popover-close');
    this.onClose?.();
    if (this.openerEl && this.openerEl.isConnected) {
      this.openerEl.focus({ preventScroll: true });
    }
    this.openerEl = null;
  }

  toggle(): void {
    if (this.opened) {
      this.close();
    } else {
      this.open();
    }
  }

  isOpen(): boolean {
    return this.opened;
  }

  destroy(): void {
    this.destroyed = true;
    this.activeResizeCleanup?.();
    this.cancelOpenRaf();
    this.abortProbe();
    this.clearFeedbackTimers();
    document.removeEventListener('keydown', this.onDocumentKeyDown);
    this.close();
    this.activeTurnController?.abort();
    this.activeTurnController = null;
    if (this.busy) {
      this.setBusy(false);
    } else {
      this.clearPhaseTimers();
    }
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.el.remove();
  }

  async askQuestion(q: string): Promise<void> {
    const clean = String(q ?? '').trim();
    if (!clean || this.busy || this.destroyed) return;
    if (!this.opened) {
      this.open();
    }

    const ctx = this.refreshContextBanner();

    if (clean.length > MAX_QUESTION_CHARS) {
      this.appendUserMessage(`${clean.slice(0, 120)}…`);
      this.appendBotMessage({
        heading: 'Question Too Long',
        paragraphs: [
          `Please keep questions under ${MAX_QUESTION_CHARS} characters so the context stays crisp.`,
        ],
      });
      return;
    }

    this.appendUserMessage(clean);
    this.undoBtnEl?.remove();
    this.undoBtnEl = null;
    const turn: AskTurnRecord = { tools: [], snapshot: null };
    const turnController = new AbortController();
    this.activeTurnController = turnController;
    this.setBusy(true);

    let reply: AskReplyBlock | null = null;
    let aborted = false;
    try {
      if (this.apiBase !== null) {
        await this.probeRemoteEndpoint(false, turnController.signal);
        if (turnController.signal.aborted || this.destroyed) {
          aborted = true;
        } else if (this.remoteAvailable) {
          const outcome = await this.queryRemoteEndpoint(clean, ctx, turnController.signal, turn);
          if (outcome.kind === 'aborted' || turnController.signal.aborted || this.destroyed) {
            aborted = true;
          } else if (outcome.kind === 'ok') {
            reply = outcome.reply;
            this.remoteHistory = outcome.nextHistory;
          } else if (outcome.kind === 'rate_limited') {
            const localReply = answerLocally(clean, ctx);
            const prefix =
              outcome.status === 429
                ? `Rate limit reached — retry in ${outcome.retryAfterSec}s.`
                : `Assistant is busy — retry in ${outcome.retryAfterSec}s.`;
            reply = {
              ...localReply,
              notice: `${prefix} Answered with Local Physics below.`,
            };
          } else if (outcome.kind === 'error') {
            if (outcome.markUnavailable) {
              this.remoteAvailable = false;
              this.syncModeIndicator();
            }
            const localReply = answerLocally(clean, ctx);
            reply = {
              ...localReply,
              notice: `${outcome.reason} Answered with Local Physics below.`,
            };
          }
        }
      }
      if (!aborted && !reply && !this.destroyed) {
        const localReply = answerLocally(clean, ctx);
        if (!this.localConfigHintShown && !localReply.notice) {
          this.localConfigHintShown = true;
          reply = {
            ...localReply,
            notice:
              'Local Physics mode active (no server ANTHROPIC_API_KEY detected). Set ANTHROPIC_API_KEY on the server or configure a BYO-AI provider in Agent Workspace for Claude AI.',
          };
        } else {
          reply = localReply;
        }
      }
    } finally {
      if (this.activeTurnController === turnController) {
        this.activeTurnController = null;
        this.setBusy(false);
      }
    }

    if (this.destroyed) {
      return;
    }

    let undo: AskUndoSnapshot | undefined;
    try {
      undo = turn.snapshot?.changed() ? turn.snapshot : undefined;
    } catch {
      undo = undefined;
    }
    if (aborted || turnController.signal.aborted || !reply) {
      // Tools may already have changed the app before the stop; say so instead of leaving no trace.
      if (turn.tools.length > 0) {
        this.appendBotMessage({ notice: `Stopped. Already ran: ${turn.tools.join(', ')}.`, paragraphs: [], undo });
      }
      return;
    }
    if (turn.tools.length > 0) {
      reply.toolBadges ??= turn.tools;
      reply.undo = undo;
    }

    this.history.push(
      { role: 'user', content: clean },
      {
        role: 'assistant',
        content: [reply.heading, ...reply.paragraphs].filter(Boolean).join('\n').slice(0, MAX_ASSISTANT_MESSAGE_CHARS),
      },
    );
    if (this.history.length > 24) {
      this.history.splice(0, this.history.length - 24);
    }

    this.appendBotMessage(reply, clean);
    uisfx.play('select');
    if (this.opened && !this.destroyed) {
      this.inputEl.focus({ preventScroll: true });
    }
  }
}
