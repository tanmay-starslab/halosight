/**
 * Which ion model the cubes of a viz manifest hold, from what the manifest itself records.
 * Same rule as portals/shared/js/ion_cube_model.js (the UI image is built without portals/); one test runs both on the
 * record of every hosted dataset.
 */
export const ION_CUBE_NOTE =
  '3D ion views use an older ionization model. Use spectra or real-cell maps for numbers.';

const ION_KEY = /^[A-Z][a-z]?[IVX]+$/;
/** What spectra and real-cell maps compute with. */
const CURRENT = ['c23-fg20', 'c17-fg11', 'snapshot_x_HI'];
/** Suites with no effective equation of state (`sf_gas.model` "None" in data/dataset_registry.json). */
const NO_STAR_FORMING_RULE = ['FIRE-2', 'AGORA-AREPO', 'CAMELS-CROCODILE'];

const LABELS: Record<string, string> = {
  'c23-fg20': 'c23.01 FG20',
  'c17-fg11': 'c17.03 FG11',
  'trident-hm2012': 'Trident HM2012',
  snapshot_x_HI: 'snapshot x(H I)',
  'snapshot_x_HI, no star-forming rule': 'snapshot x(H I), no star-forming rule',
};

interface CubeRecord {
  ionization_model?: unknown;
  generator?: { gas?: unknown };
  galaxy?: { sim?: unknown };
  gas?: { fields?: Record<string, { ionization_model?: unknown; source?: unknown } | undefined> };
}

/** Model id of one field's cubes: '' when the field is no ion or has no cubes. */
export function ionCubeModel(manifest: unknown, field: string): string {
  const m = manifest as CubeRecord | null | undefined;
  const f = m?.gas?.fields && Object.hasOwn(m.gas.fields, field) ? m.gas.fields[field] : undefined;
  if (!f || !ION_KEY.test(field)) return '';
  const named = f.ionization_model ?? m?.ionization_model;
  if (typeof named === 'string' && named) return named;
  if (/HM2012/.test(String(f.source))) return 'trident-hm2012';
  // tngsight packs name no table, and that builder has only Trident's HM2012; its H I is the simulation's own.
  if (!/^tngsight\.volume\//.test(String(m?.generator?.gas))) return 'not recorded';
  if (field !== 'HI') return 'trident-hm2012';
  return NO_STAR_FORMING_RULE.includes(String(m?.galaxy?.sim)) ? 'snapshot_x_HI' : 'snapshot_x_HI, no star-forming rule';
}

/** The line shown beside an ion view, '' when its model is one spectra use. */
export const ionModelNote = (model: string): string => (!model || CURRENT.includes(model) ? '' : ION_CUBE_NOTE);

/** The line cut into its sentences, for narrow panels and 72-character FITS cards. */
export const noteLines = (note: string | undefined): string[] => note?.match(/[^.]+\./g)?.map((s) => s.trim()) ?? [];

/** Plain name of a model id, '' when the record names none. */
export const ionModelLabel = (model: string | undefined): string =>
  !model || model === 'not recorded' ? '' : Object.hasOwn(LABELS, model) ? LABELS[model] : model;
