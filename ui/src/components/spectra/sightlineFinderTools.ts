import '../../styles/sightline-finder-popover.css';
import { foldAzimuthDeg, type HostedSightlineEntry } from '../../api/coreClient';
import { escapeHtml } from '../../utils/mathFormat';

export type SightlineFinderIon =
  | 'HI'
  | 'MgII'
  | 'SiII'
  | 'CII'
  | 'SiIII'
  | 'CIII'
  | 'SiIV'
  | 'CIV'
  | 'NV'
  | 'OVI'
  | 'NeVIII'
  | 'OVII';

export type SightlineFinderPreset =
  | 'all'
  | 'strong-ovi'
  | 'lls-dla'
  | 'multiphase'
  | 'outflow'
  | 'disk'
  | 'custom';

export type SightlineFinderSort = 'logN-desc' | 'b-asc' | 'phi-desc' | 'ray-id';

export interface SightlineFinderRow {
  id: string;
  catalogIndex: number;
  bKpc: number;
  azDeg: number;
  phiDeg: number;
  incDeg: number;
  orientation: string;
  logN: number | null;
  entry: HostedSightlineEntry;
}

export interface SightlineFinderQuery {
  ion: SightlineFinderIon;
  minLogN: number | null;
  maxBKpc: number | null;
  phiMin: number | null;
  phiMax: number | null;
  requireMgII: number | null;
  sort: SightlineFinderSort;
}

export function getEntryIonLogN(
  entry: HostedSightlineEntry,
  ion: SightlineFinderIon,
): number | null {
  const direct = entry.logN?.[ion];
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const aod = entry.logN_aod?.[ion];
  if (typeof aod === 'number' && Number.isFinite(aod)) return aod;
  return null;
}

export function formatFinderImpactB(bKpc: number): string {
  if (!Number.isFinite(bKpc)) return '0.0';
  if (bKpc >= 1000) return `${(bKpc / 1000).toFixed(2)}M`;
  if (bKpc >= 100) return bKpc.toFixed(0);
  if (bKpc >= 10) return bKpc.toFixed(1);
  return bKpc.toFixed(2);
}

export function formatFinderLogN(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (val <= 0) return '< 10.0';
  return val.toFixed(2);
}

export function formatCompactRayId(id: string): string {
  if (id.length <= 22) return id;
  return `${id.slice(0, 14)}…${id.slice(-6)}`;
}

export function buildFinderSummaryTag(
  query: SightlineFinderQuery,
  ionLabel: string,
): string {
  const parts: string[] = [];
  if (query.requireMgII !== null) {
    parts.push(`Mg II ≥ ${query.requireMgII.toFixed(1)}`);
  }
  if (query.minLogN !== null) {
    parts.push(`${ionLabel} ≥ ${query.minLogN.toFixed(1)}`);
  }
  if (query.phiMin !== null) {
    parts.push(`Φ ≥ ${query.phiMin}°`);
  }
  if (query.phiMax !== null) {
    parts.push(`Φ ≤ ${query.phiMax}°`);
  }
  if (query.maxBKpc !== null) {
    parts.push(`b ≤ ${query.maxBKpc} kpc`);
  }
  return parts.length > 0 ? parts.join(' & ') : '↑↓ Enter to jump';
}

export function computeSightlineFinderRows(
  entries: readonly HostedSightlineEntry[],
  query: SightlineFinderQuery,
  deriveAzimuthDeg: (entry: HostedSightlineEntry) => number,
  deriveInclinationDeg: (entry: HostedSightlineEntry) => number,
): SightlineFinderRow[] {
  const rows: SightlineFinderRow[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const bKpc = Number.isFinite(entry.b_kpc) ? entry.b_kpc : 0;
    const azDeg = deriveAzimuthDeg(entry);
    const phiDeg = foldAzimuthDeg(azDeg);
    const logN = getEntryIonLogN(entry, query.ion);

    if (query.requireMgII !== null) {
      const mgLogN = getEntryIonLogN(entry, 'MgII');
      if (mgLogN === null || mgLogN < query.requireMgII) continue;
    }
    if (query.minLogN !== null) {
      if (logN === null || logN < query.minLogN) continue;
    }
    if (query.maxBKpc !== null && bKpc > query.maxBKpc) {
      continue;
    }
    if (query.phiMin !== null && phiDeg < query.phiMin) {
      continue;
    }
    if (query.phiMax !== null && phiDeg > query.phiMax) {
      continue;
    }

    rows.push({
      id: entry.id,
      catalogIndex: i,
      bKpc,
      azDeg,
      phiDeg,
      incDeg: deriveInclinationDeg(entry),
      orientation: entry.orientation || 'random',
      logN,
      entry,
    });
  }

  if (query.sort === 'logN-desc') {
    rows.sort((a, b) => {
      const av = a.logN ?? -Infinity;
      const bv = b.logN ?? -Infinity;
      if (bv !== av) return bv - av;
      return a.bKpc - b.bKpc;
    });
  } else if (query.sort === 'b-asc') {
    rows.sort((a, b) =>
      a.bKpc !== b.bKpc ? a.bKpc - b.bKpc : a.catalogIndex - b.catalogIndex,
    );
  } else if (query.sort === 'phi-desc') {
    rows.sort((a, b) =>
      b.phiDeg !== a.phiDeg
        ? b.phiDeg - a.phiDeg
        : (b.logN ?? -Infinity) - (a.logN ?? -Infinity),
    );
  } else {
    rows.sort((a, b) => a.catalogIndex - b.catalogIndex);
  }

  return rows;
}

export function renderSightlineFinderRowsDom(
  listEl: HTMLElement,
  opts: {
    catalogCount: number;
    hasHostedBaseUrl: boolean;
    matches: readonly SightlineFinderRow[];
    activeSid: string | null;
    cursorIndex: number;
    finderIon: SightlineFinderIon;
  },
): void {
  listEl.innerHTML = '';

  if (opts.catalogCount === 0) {
    const empty = document.createElement('div');
    empty.className = 'sf-empty';
    empty.textContent = !opts.hasHostedBaseUrl
      ? 'Click Survey in the toolbar to cast 36–100 local SALSA rays.'
      : 'Loading sightline catalog…';
    listEl.appendChild(empty);
    return;
  }

  if (opts.matches.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'sf-empty';
    empty.innerHTML = `<span>No sightlines match the current criteria.</span>`;
    listEl.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (let i = 0; i < opts.matches.length; i++) {
    const row = opts.matches[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sf-row mono';
    btn.setAttribute('role', 'option');
    btn.dataset.sfSid = row.id;
    btn.dataset.sfRowIdx = String(i);
    const isActive = opts.activeSid !== null && row.id === opts.activeSid;
    const isCursor = i === opts.cursorIndex;
    if (isActive) btn.classList.add('is-active');
    if (isCursor) btn.classList.add('is-cursor');
    btn.setAttribute('aria-selected', String(isActive));
    btn.setAttribute('data-tip-title', `${row.id} (Ray #${row.catalogIndex + 1})`);
    btn.setAttribute(
      'data-tip',
      `b = ${row.bKpc.toFixed(1)} kpc, Φ = ${Math.round(row.phiDeg)}°, log N = ${formatFinderLogN(row.logN)}`,
    );

    const strongClass =
      row.logN !== null &&
      ((opts.finderIon === 'HI' && row.logN >= 17.2) ||
        (opts.finderIon === 'OVI' && row.logN >= 14.5) ||
        (opts.finderIon !== 'HI' && opts.finderIon !== 'OVI' && row.logN >= 14.0))
        ? ' is-strong'
        : '';

    btn.innerHTML = `
      <span class="sf-cell-id"><span class="sf-active-bar" aria-hidden="true"></span><span class="sf-id-text">${escapeHtml(formatCompactRayId(row.id))}</span></span>
      <span class="sf-col-num">${formatFinderImpactB(row.bKpc)}</span>
      <span class="sf-col-num">${Math.round(row.phiDeg)}°</span>
      <span class="sf-col-num sf-cell-logn${strongClass}">${formatFinderLogN(row.logN)}</span>
    `;
    frag.appendChild(btn);
  }
  listEl.appendChild(frag);
}
