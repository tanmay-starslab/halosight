// Which ion model the cubes of a viz manifest hold, from what the manifest itself records.
// Same rule as ui/src/lib/ionCubeModel.ts; one test runs both on the record of every hosted dataset.
export const ION_CUBE_NOTE = "3D ion views use an older ionization model. Use spectra or real-cell maps for numbers.";

const ION_KEY = /^[A-Z][a-z]?[IVX]+$/;
// What spectra and real-cell maps compute with.
const CURRENT = ["c23-fg20", "c17-fg11", "snapshot_x_HI"];
// Suites with no effective equation of state (sf_gas.model "None" in data/dataset_registry.json).
const NO_STAR_FORMING_RULE = ["FIRE-2", "AGORA-AREPO", "CAMELS-CROCODILE"];

/** Model id of one field's cubes: "" when the field is no ion or has no cubes. */
export function ionCubeModel(manifest, field) {
  const fields = manifest?.gas?.fields, f = fields && Object.hasOwn(fields, field) ? fields[field] : null;
  if (!f || !ION_KEY.test(field)) return "";
  const named = f.ionization_model ?? manifest.ionization_model;
  if (typeof named === "string" && named) return named;
  if (/HM2012/.test(String(f.source))) return "trident-hm2012";
  // tngsight packs name no table, and that builder has only Trident's HM2012; its H I is the simulation's own.
  if (!/^tngsight\.volume\//.test(String(manifest.generator?.gas))) return "not recorded";
  if (field !== "HI") return "trident-hm2012";
  return NO_STAR_FORMING_RULE.includes(String(manifest.galaxy?.sim)) ? "snapshot_x_HI" : "snapshot_x_HI, no star-forming rule";
}

const NAMES = {"c23-fg20": "CLOUDY c23.01 FG20", "c17-fg11": "CLOUDY c17.03 FG11", "trident-hm2012": "Trident HM2012", "not recorded": "ion model not recorded"};
const simHI = (manifest, k) => k === "HI" && (ionCubeModel(manifest, k).startsWith("snapshot_x_HI") || /H I source snapshot_x_HI/.test(String(manifest?.gas?.fields?.HI?.source)));

/** In words, what a ray cast through these cubes was made with. The manifest says when H I is the simulation's own fraction. */
export function rayIonModel(manifest, ions) {
  const models = new Set(ions.filter(k => !simHI(manifest, k)).map(k => ionCubeModel(manifest, k)).filter(Boolean));
  const words = [...models].map(m => (Object.hasOwn(NAMES, m) ? NAMES[m] : m));
  if (ions.some(k => simHI(manifest, k))) words.push("H I from the simulation");
  return words.join(", ") || NAMES["not recorded"];
}

/** The line shown beside an ion view, "" when its model is one spectra use. */
export const ionModelNote = model => (!model || CURRENT.includes(model) ? "" : ION_CUBE_NOTE);

/** The line under the ion buttons: its room is kept for objects that need it, so picking a field moves nothing. */
export function showIonNote(el, manifest, field) {
  if (!el) return;
  const note = k => ionModelNote(ionCubeModel(manifest, k));
  el.hidden = !Object.keys(manifest?.gas?.fields ?? {}).some(note);
  el.style.visibility = note(field) ? "visible" : "hidden";
}

/** The few words beside the field name in the colour bar legend, whether or not the drawer is open. */
export function showIonTag(legend, manifest, field) {
  const el = legend?.querySelector(".mdl");
  if (el) el.hidden = !ionModelNote(ionCubeModel(manifest, field));
}

/** The line if it is showing now, for a picture of the view. */
export const shownIonNote = el => (el && !el.hidden && el.style.visibility === "visible" ? ION_CUBE_NOTE : "");
