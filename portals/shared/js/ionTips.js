/* what each line traces, shared by the Lines menu and the line chips (the 3D ion buttons name the drawn quantity
   instead, in viewer3d.js fieldTip; temperatures are the
   collisional-ionisation peaks; in the CGM most of these ions can also be photoionised) */
export const ION_TIPS = Object.freeze(Object.assign(Object.create(null), {
  HI: "Neutral hydrogen Lyman α, cool gas; saturates easily",
  MgII: "Low ion: cool, dense gas near 10⁴ K",
  SiII: "Low ion: cool photoionised gas near 10⁴ K",
  CII: "Low ion: cool photoionised gas near 10⁴ K",
  SiIII: "Intermediate ion: cool to warm photoionised gas",
  CIII: "Intermediate ion: cool to warm gas, very strong line",
  SiIV: "Intermediate ion: photoionised or near 10⁵ K gas",
  CIV: "High ion: photoionised or collisional gas near 10⁵ K",
  NV: "High ion: warm-hot gas, 2×10⁵ K if collisional",
  OVI: "High ion: warm-hot gas, 3×10⁵ K if collisional",
  NeVIII: "Very high ion: 6×10⁵ K if collisional, rest-frame EUV",
  OVII: "X-ray line: hot gas near 10⁶ K",
}));
