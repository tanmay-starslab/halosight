// Rays cast through the 3D cubes before version 0.9.6 have wrong numbers (#3340, #3341) and stay in the browser's
// storage. This file decides which stored rays those are; the four pages call storedRays when they read the storage.
export const CUBE_RAY_VERSION = "0.9.6";   // stored with each new cube ray as cast_version; raise it when the casting code is repaired
export const OLD_RAY_NOTE = "Cast before version 0.9.6, cast again for correct numbers.";

/** What to do with one stored record {entry, bin, galaxy}: "remove", "unsure" (keep it, with OLD_RAY_NOTE) or "" (keep it).
    Only the cube code of 0.4.0 to 0.9.5 wrote `generated` without `ion_model`, and it wrote 0 as the systemic velocity in
    the file. Only a server or the library writes `source`; `spectra: "trident"` is on rows of both kinds. */
export function oldCubeRay(rec) {
  const e = rec?.entry, b = rec?.bin;
  if (e?.generated !== true || e.cast_version || e.ion_model) return "";
  const row = !e.source, file = b instanceof ArrayBuffer && b.byteLength >= 16 && new DataView(b).getFloat64(8, true) === 0;
  return row && file ? "remove" : row || file ? "unsure" : "";
}

/** The stored records without the old cube rays, which are deleted; an unsure one has entry._old, which pages do not store.
    No "done" flag: an old page from the browser cache can still store more. */
export async function storedRays(IDB) {
  const all = await IDB.all(), old = c => oldCubeRay(c) === "remove";
  if (!Array.isArray(all)) return {rays: [], removed: 0};
  let removed = 0;
  if (all.some(old)) {
    const ok = await IDB.rw(st => { st.openCursor().onsuccess = ev => { const c = ev.target.result; if (!c) return;
      if (old(c.value)) { c.delete(); removed++; } c.continue(); }; });
    if (!ok) removed = 0;
  }
  return {rays: all.filter(c => !old(c)).map(c => (oldCubeRay(c) ? {...c, entry: {...c.entry, _old: true}} : c)), removed};
}

/** Short: it has to fit the message line of the page. */
export const removedNote = n => (n === 1 ? "Removed 1 ray with wrong numbers, cast it again" : `Removed ${n} rays with wrong numbers, cast them again`);
